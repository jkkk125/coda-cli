import { styleText } from 'node:util'
import { consolidateMemories, ScopeLockedError } from '../memory/consolidate.ts'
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
import type { CommandContext, SlashCommand } from './types.ts'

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

function renderConsolidationReport(result: ConsolidationScopeResult): void {
  const scopeLabel = result.scope === 'global' ? '全局记忆 (global)' : '项目记忆 (project)'
  if (result.skipped) {
    process.stdout.write(styleText('blueBright', `[${scopeLabel}] inbox 为空，跳过\n`))
    return
  }

  const modeTag = result.dryRun ? '（dry-run 演练，未改动磁盘）' : ''
  const lines: string[] = [
    `\n=== 整理结果：${scopeLabel}${modeTag} ===`,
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

  process.stdout.write(styleText('greenBright', `${lines.join('\n')}\n`))
}

async function handleConsolidate(args: string[], ctx: CommandContext): Promise<void> {
  const runtime = ctx.getRuntime()
  if (!runtime) {
    process.stdout.write(styleText('yellowBright', '尚未配置默认模型，无法执行记忆整理\n'))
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
        process.stdout.write(styleText('yellowBright', '用法：/memory consolidate [global|project] [--dry-run | --bg]\n'))
        return
      }
      targetScope = arg as MemoryScope
    } else {
      process.stdout.write(styleText('yellowBright', `未知参数：${arg}。用法：/memory consolidate [global|project] [--dry-run | --bg]\n`))
      return
    }
  }

  if (dryRun && background) {
    process.stdout.write(styleText('yellowBright', '--dry-run 与 --bg 不能同时使用\n'))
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
      process.stdout.write(styleText('blueBright', `未触发后台整理：${scheduled.reason ?? 'inbox 为空'}\n`))
      return
    }
    process.stdout.write(styleText(
      'greenBright',
      `已在后台异步启动整理（作用域：${scheduled.scopes.join('、')}），可继续对话，稍后用 /memory log 查看结果。\n`,
    ))
    return
  }

  process.stdout.write(styleText(
    'blueBright',
    `开始整理长期记忆（作用域：${scopes.join('、')}${dryRun ? '，dry-run 模式' : ''}）...\n`,
  ))

  try {
    const results = await consolidateMemories({
      client: runtime.client,
      model: runtime.config.modelId,
      scopes,
      dryRun,
    })

    for (const res of results) {
      renderConsolidationReport(res)
    }

    const hadActualWrite = !dryRun && results.some((r) => !r.skipped)
    if (hadActualWrite) {
      if (!ctx.getSessionId()) {
        // 还没开始任何会话时，没有 Prompt Cache 前缀可破坏，顺手刷新 runtime 让新索引立刻生效
        await ctx.reloadRuntime()
        process.stdout.write(styleText('blueBright', '已刷新系统提示中的长期记忆索引。\n'))
      } else {
        // 已有活跃会话时保持当前 instructions 冻结，保护本会话 Prompt Cache 不失效
        process.stdout.write(styleText(
          'blueBright',
          '整理已落盘。为保护当前会话的 Prompt Cache，本会话系统提示保持不变，下次启动（或切模型）后新索引自动生效。\n',
        ))
      }
    }
  } catch (error) {
    if (error instanceof ScopeLockedError) {
      process.stdout.write(styleText('yellowBright', `${error.message}，可稍后用 /memory log 查看后台整理进度。\n`))
    } else {
      process.stdout.write(styleText('redBright', `记忆整理失败（inbox 原文已完整保留，未丢失）：${(error as Error).message}\n`))
    }
  }
}

async function handleSearch(args: string[]): Promise<void> {
  const query = args.join(' ').trim()
  if (!query) {
    process.stdout.write(styleText('yellowBright', '用法：/memory search <关键词>\n'))
    return
  }

  const matches = await searchMemories({ query, limit: 10 })
  if (matches.length === 0) {
    process.stdout.write(styleText('blueBright', `未找到匹配 "${query}" 的长期记忆。\n`))
    return
  }

  const lines = [
    `搜索 "${query}" 命中 ${matches.length} 条：`,
    ...matches.map((item, idx) => {
      const desc = item.description ? ` — ${item.description}` : ''
      const heat = item.readCount ? `（读过 ${item.readCount} 次）` : ''
      const snippet = item.snippet ? `\n    片段：${item.snippet}` : ''
      return `  ${idx + 1}. [${item.type}] ${item.title}${desc}${heat} → ${item.scope}/${item.bucket}/${item.file}${snippet}`
    }),
  ]
  process.stdout.write(styleText('blueBright', `${lines.join('\n')}\n`))
}

async function handleRemove(args: string[], ctx: CommandContext): Promise<void> {
  const [scopeArg, bucketArg, fileArg] = args
  if (
    !scopeArg
    || !bucketArg
    || !fileArg
    || !(MEMORY_SCOPES as readonly string[]).includes(scopeArg)
    || !(MEMORY_BUCKETS as readonly string[]).includes(bucketArg)
  ) {
    process.stdout.write(styleText('yellowBright', '用法：/memory rm <global|project> <entries|inbox> <文件名.md>\n'))
    return
  }

  try {
    const deleted = await deleteMemoryRecord({
      scope: scopeArg as MemoryScope,
      bucket: bucketArg as MemoryBucket,
      file: fileArg,
    })
    if (!deleted) {
      process.stdout.write(styleText('yellowBright', `未找到记忆文件：${scopeArg}/${bucketArg}/${fileArg}\n`))
      return
    }
    process.stdout.write(styleText('greenBright', `已删除记忆：${scopeArg}/${bucketArg}/${fileArg}\n`))
    if (!ctx.getSessionId()) {
      await ctx.reloadRuntime()
    } else {
      process.stdout.write(styleText('blueBright', '为保护当前会话 Prompt Cache，本会话系统提示保持不变，下次启动后生效。\n'))
    }
  } catch (error) {
    process.stdout.write(styleText('redBright', `删除记忆失败：${(error as Error).message}\n`))
  }
}

async function handleLog(args: string[]): Promise<void> {
  const limitArg = args[0]
  const limit = limitArg ? Number.parseInt(limitArg, 10) : 20
  if (limitArg && (!Number.isFinite(limit) || limit <= 0)) {
    process.stdout.write(styleText('yellowBright', '用法：/memory log [显示条数，默认 20]\n'))
    return
  }

  const logPath = getConsolidationLogPath()
  const lines = await readRecentConsolidationLogs(limit)
  if (lines.length === 0) {
    process.stdout.write(styleText('blueBright', `暂无后台整理日志（日志文件：${logPath}）\n`))
    return
  }

  process.stdout.write(styleText('blueBright', `后台整理日志（最近 ${lines.length} 条，路径：${logPath}）：\n`))
  process.stdout.write(`${lines.join('\n')}\n`)
}

export const memoryCommand: SlashCommand = {
  name: '/memory',
  description: '查看、搜索、删除、整理长期记忆及后台日志（/memory [list|show|search|rm|consolidate|log]）',
  execute: async ({ args }, ctx) => {
    const sub = args[0] ?? 'list'

    if (sub === 'list') {
      const listing = await listMemories()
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
        '提示：可用 /memory show|search|rm|consolidate [--dry-run|--bg]|log 管理长期记忆。',
      ]
      process.stdout.write(styleText('blueBright', `${lines.join('\n')}\n`))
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
        process.stdout.write(styleText('yellowBright', '用法：/memory show <global|project> <entries|inbox> <文件名.md>\n'))
        return
      }

      try {
        const record = await readMemory({
          scope: scopeArg as MemoryScope,
          bucket: bucketArg as MemoryBucket,
          file: fileArg,
        })
        if (!record) {
          process.stdout.write(styleText('yellowBright', `未找到记忆文件：${scopeArg}/${bucketArg}/${fileArg}\n`))
          return
        }
        process.stdout.write(styleText('blueBright', `路径：${record.path}\n`))
        process.stdout.write(`${record.raw}\n`)
      } catch (error) {
        process.stdout.write(styleText('redBright', `读取记忆失败：${(error as Error).message}\n`))
      }
      return
    }

    if (sub === 'search') {
      await handleSearch(args.slice(1))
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

    if (sub === 'log') {
      await handleLog(args.slice(1))
      return
    }

    process.stdout.write(styleText(
      'yellowBright',
      '用法：/memory [list | show <scope> <bucket> <file> | search <关键词> | rm <scope> <bucket> <file> | consolidate [global|project] [--dry-run|--bg] | log [条数]]\n',
    ))
  },
}
