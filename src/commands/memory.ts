import { maskApiKey } from '../config.ts'
import { consolidateMemories, ScopeLockedError } from '../memory/consolidate.ts'
import {
  clearEmbeddingConfig,
  embedTexts,
  getEmbeddingConfig,
  saveEmbeddingConfig,
} from '../memory/embedding.ts'
import { getConsolidationLogPath, readRecentConsolidationLogs } from '../memory/log.ts'
import { maybeScheduleBackgroundConsolidation } from '../memory/scheduler.ts'
import {
  deleteMemoryRecord,
  listMemories,
  readMemory,
  searchMemories,
} from '../memory/store.ts'
import {
  MEMORY_BUCKETS,
  MEMORY_SCOPES,
  type ConsolidationScopeResult,
  type MemoryBucket,
  type MemoryRecordSummary,
  type MemoryScope,
} from '../memory/types.ts'
import type { CommandContext, CommandUI, DetailItemInput, SlashCommand } from './types.ts'

function createMemoryDetailItem(
  item: MemoryRecordSummary,
  meta?: string,
): DetailItemInput {
  const refPath = `${item.scope}/${item.bucket}/${item.file}`
  return {
    kind: 'memory',
    title: `[${item.type}] ${item.title}`,
    subtitle: refPath,
    meta: [item.description, meta].filter(Boolean).join(' · ') || undefined,
    loadContent: async () => {
      const record = await readMemory({
        scope: item.scope,
        bucket: item.bucket,
        file: item.file,
      })
      if (!record) {
        return `未找到记忆文件：${refPath}`
      }
      return record.raw
    },
  }
}

function formatBucketLines(label: string, items: MemoryRecordSummary[]): string[] {
  if (items.length === 0) {
    return [`  ${label}：无`]
  }
  return [
    `  ${label}（${items.length} 条）：`,
    ...items.map((item) => {
      const desc = item.description ? ` — ${item.description}` : ''
      const heat = item.readCount ? `, 读过 ${item.readCount} 次` : ''
      return `    - [${item.type}] ${item.title}${desc} (${item.file}${heat})`
    }),
  ]
}

function renderConsolidationReport(result: ConsolidationScopeResult, ui: CommandUI): void {
  const scopeLabel = result.scope === 'global' ? '全局记忆 (global)' : '项目记忆 (project)'
  if (result.skipped) {
    ui.info(`[${scopeLabel}] inbox 为空，跳过`)
    return
  }

  const modeTag = result.dryRun ? '（dry-run 演练，未改动磁盘）' : ''
  const lines: string[] = [
    `=== 整理结果：${scopeLabel}${modeTag} ===`,
    `总结：${result.summary}`,
    `参与整理的 inbox（${result.consumedInboxFiles.length} 条）：${result.consumedInboxFiles.join(', ')}`,
  ]

  if (result.appliedActions.length === 0) {
    lines.push('文件变更：无（inbox 内容已判定为噪音或重复，entries 保持不变）')
  } else {
    lines.push(`文件变更（${result.appliedActions.length} 项）：`)
    for (const act of result.appliedActions) {
      const verb = act.action.toUpperCase()
      const meta = act.action === 'delete'
        ? ''
        : ` [${act.type}] ${act.title}${act.description ? ` — ${act.description}` : ''}`
      lines.push(`  - ${verb} entries/${act.file}${meta}`)
      lines.push(`    原因：${act.reason}`)
    }
  }

  if (!result.dryRun) {
    lines.push(`已归档至 archive/（${result.archivedInboxFiles.length} 条）：${result.archivedInboxFiles.join(', ') || '无'}`)
  }

  if (result.usage) {
    const cached = result.usage.input_tokens_details?.cached_tokens ?? 0
    lines.push(
      `本次整理 usage：input_tokens=${result.usage.input_tokens}，cached_tokens=${cached}，output_tokens=${result.usage.output_tokens}，total_tokens=${result.usage.total_tokens}`,
    )
  }

  ui.success(lines.join('\n'))
}

async function handleConsolidate(args: string[], ctx: CommandContext): Promise<void> {
  const { ui } = ctx
  const runtime = ctx.getRuntime()
  if (!runtime) {
    ui.warn('尚未配置默认模型，无法执行记忆整理')
    return
  }

  let dryRun = false
  let background = false
  let targetScope: MemoryScope | undefined
  for (const arg of args) {
    if (arg === '--dry-run') {
      dryRun = true
    } else if (arg === '--bg') {
      background = true
    } else if ((MEMORY_SCOPES as readonly string[]).includes(arg)) {
      if (targetScope) {
        ui.warn('用法：/memory consolidate [global|project] [--dry-run | --bg]')
        return
      }
      targetScope = arg as MemoryScope
    } else {
      ui.warn(`未知参数：${arg}。用法：/memory consolidate [global|project] [--dry-run | --bg]`)
      return
    }
  }

  if (dryRun && background) {
    ui.warn('--dry-run 与 --bg 不能同时使用')
    return
  }

  const scopes: MemoryScope[] = targetScope ? [targetScope] : [...MEMORY_SCOPES]

  // 后台非阻塞模式：复用当前 runtime client 在同进程内异步启动后立即返回
  if (background) {
    const scheduled = await maybeScheduleBackgroundConsolidation({
      scopes,
      trigger: 'manual_bg',
      client: runtime.client,
      model: runtime.config.modelId,
    })
    if (!scheduled.started) {
      ui.info(`未触发后台整理：${scheduled.reason ?? 'inbox 为空'}`)
      return
    }
    ui.success(
      `已在后台异步启动整理（作用域：${scheduled.scopes.join('、')}），可继续对话，稍后用 /memory log 查看结果。`,
    )
    return
  }

  ui.info(`开始整理长期记忆（作用域：${scopes.join('、')}${dryRun ? '，dry-run 模式' : ''}）...`)

  try {
    const results = await consolidateMemories({
      client: runtime.client,
      model: runtime.config.modelId,
      scopes,
      dryRun,
    })

    for (const res of results) {
      renderConsolidationReport(res, ui)
    }

    const hadActualWrite = !dryRun && results.some((r) => !r.skipped)
    if (hadActualWrite) {
      if (!ctx.getSessionId()) {
        // 还没开始任何会话时，没有 Prompt Cache 前缀可破坏，顺手刷新 runtime 让新索引立刻生效
        await ctx.reloadRuntime()
        ui.info('已刷新系统提示中的长期记忆索引。')
      } else {
        // 已有活跃会话时保持当前 instructions 冻结，保护本会话 Prompt Cache 不失效
        ui.info(
          '整理已落盘。为保护当前会话的 Prompt Cache，本会话系统提示保持不变，下次启动（或切模型）后新索引自动生效。',
        )
      }
    }
  } catch (error) {
    if (error instanceof ScopeLockedError) {
      ui.warn(`${error.message}，可稍后用 /memory log 查看后台整理进度。`)
    } else {
      ui.error(`记忆整理失败（inbox 原文已完整保留，未丢失）：${(error as Error).message}`)
    }
  }
}

async function handleSearch(args: string[], ui: CommandUI): Promise<void> {
  const query = args.join(' ').trim()
  if (!query) {
    ui.warn('用法：/memory search <查询词或自然语言问题>')
    return
  }

  ui.setStatus?.(`正在检索长期记忆 "${query}"...`)
  let result
  try {
    result = await searchMemories({ query, limit: 10 })
  } finally {
    ui.setStatus?.(null)
  }

  const metaParts: string[] = []
  if (result.mode === 'hybrid') {
    metaParts.push(`hybrid · ${result.model ?? 'embedding'}`)
    if (result.sync) {
      metaParts.push(
        `缓存 ${result.sync.cached} / 新增 ${result.sync.embedded} / 清理 ${result.sync.deleted}`,
      )
    }
    if (result.queryLatencyMs !== undefined) {
      metaParts.push(`query ${result.queryLatencyMs} ms`)
    }
  } else {
    metaParts.push(
      result.fallbackReason
        ? `keyword（向量降级：${result.fallbackReason}）`
        : 'keyword',
    )
  }

  if (result.matches.length === 0) {
    ui.info(`未找到匹配 "${query}" 的长期记忆（${metaParts.join(' · ')}）。`)
    return
  }

  const detailItems: DetailItemInput[] = []
  const lines = [
    `搜索 "${query}" 命中 ${result.matches.length} 条（${metaParts.join(' · ')}）：`,
    ...result.matches.map((item, idx) => {
      const desc = item.description ? ` — ${item.description}` : ''
      const heat = item.readCount ? `（读过 ${item.readCount} 次）` : ''
      const scoreParts: string[] = []
      if (item.vectorScore !== undefined) scoreParts.push(`vec=${item.vectorScore.toFixed(3)}`)
      if (item.keywordScore !== undefined) scoreParts.push(`bm25=${item.keywordScore.toFixed(2)}`)
      if (result.mode === 'hybrid') scoreParts.push(`rrf=${item.score.toFixed(4)}`)
      const scoreTag = scoreParts.length > 0 ? ` [${scoreParts.join(' ')}]` : ''
      const snippet = item.snippet ? `\n    片段：${item.snippet}` : ''

      detailItems.push(
        createMemoryDetailItem(
          item,
          [`search "${query}"`, ...scoreParts].join(' · '),
        ),
      )

      return `  ${idx + 1}. [${item.type}] ${item.title}${desc}${heat}${scoreTag} → ${item.scope}/${item.bucket}/${item.file}${snippet}`
    }),
    '提示：按 Ctrl+O 打开详情视图展开全文（或用 /memory show <scope> <bucket> <file>）。',
  ]
  ui.registerDetails?.(detailItems)
  ui.info(lines.join('\n'))
}

async function handleRemove(args: string[], ctx: CommandContext): Promise<void> {
  const { ui } = ctx
  const [scopeArg, bucketArg, fileArg] = args
  if (
    !scopeArg
    || !bucketArg
    || !fileArg
    || !(MEMORY_SCOPES as readonly string[]).includes(scopeArg)
    || !(MEMORY_BUCKETS as readonly string[]).includes(bucketArg)
  ) {
    ui.warn('用法：/memory rm <global|project> <entries|inbox> <文件名.md>')
    return
  }

  try {
    const deleted = await deleteMemoryRecord({
      scope: scopeArg as MemoryScope,
      bucket: bucketArg as MemoryBucket,
      file: fileArg,
    })
    if (!deleted) {
      ui.warn(`未找到记忆文件：${scopeArg}/${bucketArg}/${fileArg}`)
      return
    }
    ui.success(`已删除记忆：${scopeArg}/${bucketArg}/${fileArg}`)
    if (!ctx.getSessionId()) {
      await ctx.reloadRuntime()
    } else {
      ui.info('为保护当前会话 Prompt Cache，本会话系统提示保持不变，下次启动后生效。')
    }
  } catch (error) {
    ui.error(`删除记忆失败：${(error as Error).message}`)
  }
}

async function handleLog(args: string[], ui: CommandUI): Promise<void> {
  const limitArg = args[0]
  const limit = limitArg ? Number.parseInt(limitArg, 10) : 20
  if (limitArg && (!Number.isFinite(limit) || limit <= 0)) {
    ui.warn('用法：/memory log [显示条数，默认 20]')
    return
  }

  const logPath = getConsolidationLogPath()
  const lines = await readRecentConsolidationLogs(limit)
  if (lines.length === 0) {
    ui.info(`暂无后台整理日志（日志文件：${logPath}）`)
    return
  }

  ui.info(`后台整理日志（最近 ${lines.length} 条，路径：${logPath}）：`)
  ui.plain(lines.join('\n'))
}

function validateHttpUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return 'Base URL 必须以 http:// 或 https:// 开头'
    }
    return null
  } catch {
    return '请输入合法的 URL（如 https://api.siliconflow.cn/v1）'
  }
}

async function promptEmbeddingConfig(ui: CommandUI): Promise<void> {
  const existing = getEmbeddingConfig()

  const baseUrl = await ui.prompt({
    label: 'Embedding Base URL',
    defaultValue: existing?.baseUrl,
    placeholder: 'https://api.siliconflow.cn/v1',
    required: true,
    validate: validateHttpUrl,
  })
  if (baseUrl === null) {
    ui.info('已取消配置。')
    return
  }

  const modelId = await ui.prompt({
    label: 'Embedding Model ID',
    defaultValue: existing?.modelId,
    placeholder: 'BAAI/bge-m3',
    required: true,
  })
  if (modelId === null) {
    ui.info('已取消配置。')
    return
  }

  const apiKey = await ui.prompt({
    label: 'API Key（本机 Ollama 等免 Key 接口可留空直接回车）',
    defaultValue: existing?.apiKey,
    placeholder: 'sk-...',
    mask: true,
  })
  if (apiKey === null) {
    ui.info('已取消配置。')
    return
  }

  const draft = {
    baseUrl: baseUrl.trim(),
    modelId: modelId.trim(),
    apiKey: apiKey.trim(),
  }

  ui.setStatus?.(`正在测试 Embedding 连通性 (${draft.modelId})...`)
  try {
    const res = await embedTexts(['测试长期记忆向量化连通性'], draft)
    ui.setStatus?.(null)
    saveEmbeddingConfig(draft)
    ui.success(
      `Embedding 配置已保存（模型：${res.model}，维度：${res.dimension}，耗时：${res.latencyMs} ms）`,
    )
  } catch (error) {
    ui.setStatus?.(null)
    ui.error(`Embedding 连通性测试失败，未保存：${(error as Error).message}`)
  }
}

async function handleEmbedding(args: string[], ui: CommandUI): Promise<void> {
  const action = args[0]

  if (action === 'set') {
    await promptEmbeddingConfig(ui)
    return
  }

  if (action === 'clear') {
    if (!clearEmbeddingConfig()) {
      ui.info('当前未配置 Embedding 模型。')
      return
    }
    ui.success('已清除 Embedding 配置，L3 将退回关键词检索。')
    return
  }

  if (action) {
    ui.warn('用法：/memory embedding [set | clear]')
    return
  }

  const cfg = getEmbeddingConfig()
  if (!cfg) {
    ui.info('当前尚未配置 Embedding 模型，请填写以下 3 项完成配置：')
    await promptEmbeddingConfig(ui)
    return
  }

  ui.info([
    '当前 Embedding 配置：',
    `  Base URL：${cfg.baseUrl}`,
    `  Model ID：${cfg.modelId}`,
    `  API Key：${cfg.apiKey ? maskApiKey(cfg.apiKey) : '（空）'}`,
    '提示：可用 /memory embedding set 修改，或 /memory embedding clear 清除。',
  ].join('\n'))
}

export const memoryCommand: SlashCommand = {
  name: '/memory',
  description: '查看、搜索、删除、整理长期记忆及 Embedding 配置（/memory [list|show|search|rm|consolidate|embedding|log]）',
  execute: async ({ args }, ctx) => {
    const { ui } = ctx
    const sub = args[0] ?? 'list'

    if (sub === 'list') {
      const listing = await listMemories()
      const listedDetails = [
        ...listing.project.entries,
        ...listing.project.inbox,
        ...listing.global.entries,
        ...listing.global.inbox,
      ].map((item) => createMemoryDetailItem(item, item.readCount ? `读过 ${item.readCount} 次` : undefined))
      ui.registerDetails?.(listedDetails)

      const lines = [
        `当前项目边界（projectRoot）：${listing.projectRoot}`,
        `全局记忆目录：${listing.globalDir}`,
        ...formatBucketLines('正式记忆 entries', listing.global.entries),
        ...formatBucketLines('待整理收件箱 inbox', listing.global.inbox),
        ...(listing.global.archivedCount > 0 ? [`  已归档 archive：${listing.global.archivedCount} 条`] : []),
        `项目记忆目录：${listing.projectDir}`,
        ...formatBucketLines('正式记忆 entries', listing.project.entries),
        ...formatBucketLines('待整理收件箱 inbox', listing.project.inbox),
        ...(listing.project.archivedCount > 0 ? [`  已归档 archive：${listing.project.archivedCount} 条`] : []),
        '提示：按 Ctrl+O 打开详情视图展开全文，或用 /memory show|search|rm|consolidate [--dry-run|--bg]|embedding|log 管理长期记忆。',
      ]
      ui.info(lines.join('\n'))
      return
    }

    if (sub === 'show') {
      const [, scopeArg, bucketArg, fileArg] = args
      if (
        !scopeArg
        || !bucketArg
        || !fileArg
        || !(MEMORY_SCOPES as readonly string[]).includes(scopeArg)
        || !(MEMORY_BUCKETS as readonly string[]).includes(bucketArg)
      ) {
        ui.warn('用法：/memory show <global|project> <entries|inbox> <文件名.md>')
        return
      }

      try {
        const record = await readMemory({
          scope: scopeArg as MemoryScope,
          bucket: bucketArg as MemoryBucket,
          file: fileArg,
        })
        if (!record) {
          ui.warn(`未找到记忆文件：${scopeArg}/${bucketArg}/${fileArg}`)
          return
        }
        ui.info(`路径：${record.path}`)
        ui.plain(record.raw)
      } catch (error) {
        ui.error(`读取记忆失败：${(error as Error).message}`)
      }
      return
    }

    if (sub === 'search') {
      await handleSearch(args.slice(1), ui)
      return
    }

    if (sub === 'rm') {
      await handleRemove(args.slice(1), ctx)
      return
    }

    if (sub === 'consolidate') {
      await handleConsolidate(args.slice(1), ctx)
      return
    }

    if (sub === 'embedding') {
      await handleEmbedding(args.slice(1), ui)
      return
    }

    if (sub === 'log') {
      await handleLog(args.slice(1), ui)
      return
    }

    ui.warn(
      '用法：/memory [list | show <scope> <bucket> <file> | search <关键词> | rm <scope> <bucket> <file> | consolidate [global|project] [--dry-run|--bg] | embedding [set|clear] | log [条数]]',
    )
  },
}
