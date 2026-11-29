import { OpenAI } from 'openai'
import { getActiveModelConfig } from '../config.ts'
import { resolveProjectRoot } from '../paths.ts'
import { consolidateScope, readLastConsolidatedAt, ScopeLockedError } from './consolidate.ts'
import { appendConsolidationLog } from './log.ts'
import { listBucketRecords } from './store.ts'
import { MEMORY_SCOPES, type MemoryScope } from './types.ts'

/** 盘中（note_saved）触发门槛：同一作用域 inbox 攒够至少 3 条笔记时自动触发后台整理 */
export const AUTO_CONSOLIDATE_MIN_NOTES = 3
/** 盘中冷却时间兜底：若距上次整理已超过 10 分钟且 inbox 非空，也会触发后台整理 */
export const AUTO_CONSOLIDATE_COOLDOWN_MS = 10 * 60_000

export type ConsolidationTrigger = 'startup' | 'note_saved' | 'manual_bg'

export type ScheduleResult = {
  started: boolean
  scopes: MemoryScope[]
  reason?: string
}

/**
 * 进程内运行态追踪：
 * - inFlightScopes：避免同一进程内重复拉起同一作用域的整理（跨终端并发仍由 lock.ts 的文件锁兜底）
 * - activeJobs：记录尚未结束的异步整理 Promise，供退出时感知是否需要短暂等待收尾
 */
const inFlightScopes = new Set<string>()
const activeJobs = new Set<Promise<void>>()

function scopeJobKey(scope: MemoryScope, projectRoot: string): string {
  return scope === 'global' ? 'global' : `project:${projectRoot}`
}

/** 当前进程内是否还有正在执行的后台整理任务 */
export function hasRunningBackgroundConsolidation(): boolean {
  return activeJobs.size > 0
}

/** 等待当前进程内已经启动的后台整理任务收尾（不会启动新任务） */
export async function waitForBackgroundConsolidation(): Promise<void> {
  if (activeJobs.size === 0) return
  await Promise.allSettled([...activeJobs])
}

/**
 * 判断指定作用域在当前触发时机下是否值得启动后台整理：
 * - inbox 为空 → 绝不触发（0 成本）
 * - startup / manual_bg → 只要 inbox >= 1 就触发（启动时顺手清理上次残留，或人工显式请求）
 * - note_saved → 达到条数门槛（>=3）或距上次整理超过冷却时长，避免每记一条就调一次模型
 */
export async function shouldAutoConsolidateScope(
  scope: MemoryScope,
  trigger: ConsolidationTrigger,
  projectRoot: string = resolveProjectRoot(),
  options: { minNotes?: number; cooldownMs?: number } = {},
): Promise<boolean> {
  const inbox = await listBucketRecords(scope, 'inbox', projectRoot)
  if (inbox.length === 0) return false

  if (trigger === 'startup' || trigger === 'manual_bg') {
    return true
  }

  const minNotes = options.minNotes ?? AUTO_CONSOLIDATE_MIN_NOTES
  if (inbox.length >= minNotes) {
    return true
  }

  const cooldownMs = options.cooldownMs ?? AUTO_CONSOLIDATE_COOLDOWN_MS
  const lastAt = await readLastConsolidatedAt(scope, projectRoot)
  if (lastAt !== null && Date.now() - lastAt >= cooldownMs) {
    return true
  }

  return false
}

/**
 * 同进程内非阻塞启动后台整理（fire-and-forget Promise）：
 * - 整理以网络 I/O 为主，不阻塞 Node.js 事件循环和前台对话；
 * - 复用现有 OpenAI client（或按需从当前激活配置创建），省去子进程启动开销；
 * - 所有过程与错误均写入 ~/.coda/memory/consolidate.log，不冲花前台终端。
 */
export function startBackgroundConsolidation(options: {
  scopes: MemoryScope[]
  trigger: ConsolidationTrigger
  client: OpenAI
  model: string
  projectRoot?: string
}): ScheduleResult {
  const projectRoot = options.projectRoot ?? resolveProjectRoot()
  const scopesToRun: MemoryScope[] = []

  for (const scope of options.scopes) {
    const key = scopeJobKey(scope, projectRoot)
    if (inFlightScopes.has(key)) continue
    inFlightScopes.add(key)
    scopesToRun.push(scope)
  }

  if (scopesToRun.length === 0) {
    return { started: false, scopes: [], reason: '目标作用域已在后台整理中' }
  }

  const job = (async () => {
    try {
      await appendConsolidationLog(
        `START trigger=${options.trigger} model=${options.model} scopes=${scopesToRun.join(',')} projectRoot=${projectRoot}`,
      )

      for (const scope of scopesToRun) {
        try {
          const res = await consolidateScope({
            client: options.client,
            model: options.model,
            scope,
            projectRoot,
            dryRun: false,
          })

          if (res.skipped) {
            await appendConsolidationLog(`SKIP scope=${scope} reason=inbox为空`)
            continue
          }

          const actionsText = res.appliedActions.length > 0
            ? res.appliedActions.map((a) => `${a.action.toUpperCase()}:${a.file}`).join(', ')
            : 'NONE'
          const usageText = res.usage
            ? `in=${res.usage.input_tokens}/out=${res.usage.output_tokens}/total=${res.usage.total_tokens}`
            : 'usage=null'

          await appendConsolidationLog(
            `DONE scope=${scope} inbox=${res.consumedInboxFiles.length} archived=${res.archivedInboxFiles.length} actions=[${actionsText}] ${usageText} summary=${res.summary}`,
          )
        } catch (error) {
          if (error instanceof ScopeLockedError) {
            await appendConsolidationLog(`LOCKED scope=${scope} ${error.message}`)
          } else {
            await appendConsolidationLog(`ERROR scope=${scope} ${(error as Error).message}`)
          }
        }
      }
    } catch (error) {
      await appendConsolidationLog(`FATAL ${(error as Error).message}`).catch(() => {})
    } finally {
      for (const scope of scopesToRun) {
        inFlightScopes.delete(scopeJobKey(scope, projectRoot))
      }
    }
  })()

  activeJobs.add(job)
  void job.finally(() => {
    activeJobs.delete(job)
  })

  return {
    started: true,
    scopes: scopesToRun,
  }
}

/** 检查模型配置与门槛后，在同进程内按需非阻塞启动后台整理 */
export async function maybeScheduleBackgroundConsolidation(options: {
  scopes?: MemoryScope[]
  trigger: ConsolidationTrigger
  /** 可选复用主进程已有的 OpenAI client 与模型名；省略时从 SQLite 当前激活模型创建 */
  client?: OpenAI
  model?: string
  projectRoot?: string
  minNotes?: number
  cooldownMs?: number
}): Promise<ScheduleResult> {
  let client = options.client
  let model = options.model

  if (!client || !model) {
    const active = getActiveModelConfig()
    if (!active) {
      return { started: false, scopes: [], reason: '尚未配置默认模型' }
    }
    client = new OpenAI({
      apiKey: active.apiKey,
      baseURL: active.baseUrl,
    })
    model = active.modelId
  }

  const projectRoot = options.projectRoot ?? resolveProjectRoot()
  const candidateScopes = options.scopes ?? [...MEMORY_SCOPES]
  const dueScopes: MemoryScope[] = []

  for (const scope of candidateScopes) {
    if (inFlightScopes.has(scopeJobKey(scope, projectRoot))) continue
    const due = await shouldAutoConsolidateScope(scope, options.trigger, projectRoot, {
      minNotes: options.minNotes,
      cooldownMs: options.cooldownMs,
    })
    if (due) dueScopes.push(scope)
  }

  if (dueScopes.length === 0) {
    return { started: false, scopes: [], reason: '未达到后台整理门槛或已在整理中' }
  }

  return startBackgroundConsolidation({
    scopes: dueScopes,
    trigger: options.trigger,
    client,
    model,
    projectRoot,
  })
}
