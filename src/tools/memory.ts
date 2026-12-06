import { z } from 'zod'
import { maybeScheduleBackgroundConsolidation } from '../memory/scheduler.ts'
import { recordEntryRead } from '../memory/stats.ts'
import { appendInboxNote, readArchivedNote, readMemory, searchMemories } from '../memory/store.ts'
import {
  MEMORY_BUCKETS,
  MEMORY_SCOPES,
  MEMORY_TYPES,
  type MemoryBucket,
  type MemoryScope,
  type MemoryType,
} from '../memory/types.ts'
import { defineFunctionTool } from './types.ts'

/**
 * 在线写入工具：往对应作用域的 inbox/ 追加一条明文 Markdown 碎片笔记。
 * 只追加不覆盖，也不刷新当前会话的 instructions（保护 Prompt Cache 前缀不失效），
 * 达到门槛后由后台异步整理器完成去重、合并冲突并写入正式 entries/。
 */
export const memoryNoteTool = defineFunctionTool({
  name: 'memory_note',
  description: [
    '把一条值得跨会话保留的信息记入长期记忆收件箱（inbox，明文 Markdown），供后续整理并跨会话复用。',
    '适用类型（type）：',
    '- user：用户画像、沟通风格、长期工具偏好（通常 scope=global）',
    '- feedback：用户对你的纠偏、行为红线与原因（scope 视是否跨项目选 global 或 project）',
    '- project：代码里看不出来的项目背景、设计取舍、踩坑实测（仅 scope=project）',
    '- reference：外部文档、服务地址或数据入口指针',
    '绝对不要记录（反面清单）：',
    '- 能直接从当前代码、package.json 或 git log 读出的事实（容易过时腐烂）',
    '- 一次性的临时调试过程或报错流水',
    '- 已经在 AGENTS.md 里写死的静态规范',
  ].join('\n'),
  parameters: z.object({
    scope: z.enum(MEMORY_SCOPES).describe('作用域：global（跨项目通用）或 project（仅当前项目）'),
    type: z.enum(MEMORY_TYPES).describe('记忆分类：user / feedback / project / reference'),
    title: z.string().describe('简短单行标题，便于在索引里一眼识别主题'),
    content: z.string().describe('完整正文：尽量写清结论 + 原因（Why）或适用场景，不要只写一句无上下文的口号'),
  }),
  execute: async (args) => {
    const scope = args?.scope as MemoryScope | undefined
    const type = args?.type as MemoryType | undefined
    const title = args?.title?.trim() ?? ''
    const content = args?.content?.trim() ?? ''

    if (!scope || !(MEMORY_SCOPES as readonly string[]).includes(scope)) {
      return `scope 参数非法，可选值：${MEMORY_SCOPES.join(' / ')}`
    }
    if (!type || !(MEMORY_TYPES as readonly string[]).includes(type)) {
      return `type 参数非法，可选值：${MEMORY_TYPES.join(' / ')}`
    }
    if (!title) {
      return 'title 不能为空'
    }
    if (!content) {
      return 'content 不能为空'
    }

    try {
      const saved = await appendInboxNote({ scope, type, title, content })
      // 落盘后非阻塞检查是否达到后台整理门槛（inbox >= 3 或最早一条满 10 分钟），同进程异步执行不拖慢主对话
      const bg = await maybeScheduleBackgroundConsolidation({
        scopes: [saved.scope],
        trigger: 'note_saved',
      }).catch(() => ({ started: false, scopes: [] }))

      return [
        '已记入长期记忆收件箱（inbox，待后续整理）：',
        `- scope: ${saved.scope}`,
        `- type: ${saved.type}`,
        `- title: ${saved.title}`,
        `- file: ${saved.file}`,
        `- path: ${saved.path}`,
        ...(bg.started
          ? [`- background: 已在后台异步触发整理（作用域：${bg.scopes.join('、')}，可用 /memory log 查看结果）`]
          : []),
      ].join('\n')
    } catch (error) {
      return `memory_note 写入失败：${(error as Error).message}`
    }
  },
})

/**
 * L2 按需读取工具：根据热层索引或 memory_search 返回的 <scope>/<bucket>/<file> 读取完整正文。
 * 读取 entries 正式记忆时会把访问热度写入侧车 .stats.json，驱动下次启动的 C 策略（LRU 热层留存）。
 */
export const memoryReadTool = defineFunctionTool({
  name: 'memory_read',
  description: '读取一条长期记忆的完整正文。请传入索引或 memory_search 中给出的 scope、bucket 和 file。',
  concurrencySafe: true,
  parameters: z.object({
    scope: z.enum(MEMORY_SCOPES).describe('作用域：global 或 project'),
    bucket: z.enum(MEMORY_BUCKETS).describe('来源桶：entries（已整理）或 inbox（待整理）'),
    file: z.string().describe('纯文件名，例如 prefer-pnpm.md 或 20261128-215012-345-a1b2-prefer-pnpm.md'),
  }),
  execute: async (args) => {
    const scope = args?.scope as MemoryScope | undefined
    const bucket = args?.bucket as MemoryBucket | undefined
    const file = args?.file?.trim() ?? ''

    if (!scope || !(MEMORY_SCOPES as readonly string[]).includes(scope)) {
      return `scope 参数非法，可选值：${MEMORY_SCOPES.join(' / ')}`
    }
    if (!bucket || !(MEMORY_BUCKETS as readonly string[]).includes(bucket)) {
      return `bucket 参数非法，可选值：${MEMORY_BUCKETS.join(' / ')}`
    }
    if (!file) {
      return '请提供要读取的 file 文件名'
    }

    try {
      const record = await readMemory({ scope, bucket, file })
      if (!record) {
        // 冻结的 instructions 可能仍指向已被后台整理归档的 inbox 文件，回退读 archive/ 避免 404
        if (bucket === 'inbox') {
          const archivedRaw = await readArchivedNote({ scope, file })
          if (archivedRaw !== null) {
            return [
              '注：该收件箱笔记已被后台整理归档，以下为归档原文；如需确认合并后的最新正式记忆，请调用 memory_search。',
              '',
              archivedRaw,
            ].join('\n')
          }
        }
        return `未找到记忆文件：scope=${scope}, bucket=${bucket}, file=${file}`
      }
      // 仅统计正式 entries 的读取热度，写进独立 .stats.json，不改动 .md 原文
      if (bucket === 'entries') {
        await recordEntryRead(scope, record.file).catch(() => {})
      }
      return record.raw
    } catch (error) {
      return `memory_read 读取失败：${(error as Error).message}`
    }
  },
})

/**
 * L3 冷层全量检索工具：
 * 系统提示里的热层索引受预算封顶，超出上限的较冷记忆不会出现在 instructions 中；
 * 模型可随时调用本工具按关键词搜索磁盘全部 entries 与 inbox，再按需 memory_read 读全文。
 */
export const memorySearchTool = defineFunctionTool({
  name: 'memory_search',
  description: [
    '搜索全量长期记忆（包含未列在系统提示热层索引里的较冷记忆），已配置 Embedding 时走语义向量 + 关键词混合检索（RRF），否则走关键词检索。',
    '适用场景：系统提示末尾提示“另有较冷记忆未列出”，或你想确认之前是否记录过某个主题/决策/偏好。',
    '命中后再调用 memory_read 读取需要的完整正文。',
  ].join('\n'),
  concurrencySafe: true,
  parameters: z.object({
    query: z.string().describe('搜索查询，支持自然语言语义描述或关键词，例如 "数据库表结构怎么升级" 或 "prompt cache"'),
    scope: z.enum(MEMORY_SCOPES).nullable().describe('可选作用域过滤：global、project，传 null 表示同时搜索两者'),
    type: z.enum(MEMORY_TYPES).nullable().describe('可选分类过滤：user / feedback / project / reference，传 null 表示不限'),
    limit: z.number().nullable().describe('最多返回条数，默认 8，最大 20；传 null 使用默认值'),
  }),
  execute: async (args) => {
    const query = args?.query?.trim() ?? ''
    if (!query) {
      return '请提供非空的搜索关键词 query'
    }

    const scope = args.scope ?? undefined
    const type = args.type ?? undefined
    const limit = args.limit ?? undefined

    if (scope && !(MEMORY_SCOPES as readonly string[]).includes(scope)) {
      return `scope 参数非法，可选值：${MEMORY_SCOPES.join(' / ')}`
    }
    if (type && !(MEMORY_TYPES as readonly string[]).includes(type)) {
      return `type 参数非法，可选值：${MEMORY_TYPES.join(' / ')}`
    }

    try {
      const result = await searchMemories({ query, scope, type, limit })
      if (result.matches.length === 0) {
        return `未找到匹配 "${query}" 的长期记忆（模式：${result.mode}）。`
      }

      const modeHint = result.mode === 'hybrid'
        ? `hybrid: ${result.model ?? 'embedding'}`
        : 'keyword'
      const lines = [
        `找到 ${result.matches.length} 条匹配 "${query}" 的长期记忆（${modeHint}，按需调用 memory_read 读取正文）：`,
        ...result.matches.map((item, idx) => {
          const desc = item.description ? ` — ${item.description}` : ''
          const snippet = item.snippet ? `\n   片段：${item.snippet}` : ''
          return `${idx + 1}. [${item.type}] ${item.title}${desc} → ${item.scope}/${item.bucket}/${item.file}${snippet}`
        }),
      ]
      return lines.join('\n')
    } catch (error) {
      return `memory_search 搜索失败：${(error as Error).message}`
    }
  },
})
