import pfs from 'node:fs/promises'
import path from 'node:path'
import { getScopeMemoryDir, resolveProjectRoot } from '../paths.ts'
import type { MemoryScope } from './types.ts'

const MEMORY_DIR_MODE = 0o700
const LOCK_FILE_MODE = 0o600
/** 锁文件超过该时长视为异常遗留死锁，允许后来者回收（10 分钟） */
const DEFAULT_STALE_MS = 10 * 60_000

type LockPayload = {
  pid: number
  createdAt: string
}

/** 同一作用域已有其他进程（或前台命令）正在整理时抛出 */
export class ScopeLockedError extends Error {
  readonly scope: MemoryScope
  readonly lockPath: string
  readonly holderPid: number | null

  constructor(scope: MemoryScope, lockPath: string, holderPid: number | null) {
    const pidHint = holderPid ? `（持有进程 PID=${holderPid}）` : ''
    super(`作用域 ${scope} 正在整理中${pidHint}，已跳过本次并发请求`)
    this.name = 'ScopeLockedError'
    this.scope = scope
    this.lockPath = lockPath
    this.holderPid = holderPid
  }
}

/**
 * 探测指定 PID 是否仍存活：
 * process.kill(pid, 0) 不发真实信号，仅让操作系统校验进程是否存在；
 * 返回 ESRCH 表示进程已退出，EPERM 表示进程存活但属于其他用户。
 */
function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'EPERM'
  }
}

async function readLockPayload(lockPath: string): Promise<LockPayload | null> {
  const raw = await pfs.readFile(lockPath, 'utf8').catch(() => null)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<LockPayload>
    if (typeof parsed.pid === 'number' && typeof parsed.createdAt === 'string') {
      return { pid: parsed.pid, createdAt: parsed.createdAt }
    }
  } catch {
    // 锁文件损坏时返回 null，交由超时逻辑兜底
  }
  return null
}

/** 判断已有锁文件是否为死锁（持有进程已退出，或超过超时时间） */
async function isStaleLock(lockPath: string, staleMs: number): Promise<{ stale: boolean; holderPid: number | null }> {
  const payload = await readLockPayload(lockPath)
  if (payload) {
    if (!isPidAlive(payload.pid)) {
      return { stale: true, holderPid: payload.pid }
    }
    const createdMs = Date.parse(payload.createdAt)
    if (Number.isFinite(createdMs) && Date.now() - createdMs > staleMs) {
      return { stale: true, holderPid: payload.pid }
    }
    return { stale: false, holderPid: payload.pid }
  }

  // 锁文件内容损坏时退回到文件 mtime 判断
  const stat = await pfs.stat(lockPath).catch(() => null)
  if (!stat) return { stale: true, holderPid: null }
  return { stale: Date.now() - stat.mtimeMs > staleMs, holderPid: null }
}

/**
 * 尝试原子获取指定作用域的整理锁（`<scopeDir>/.consolidate.lock`）。
 * 使用 POSIX 排他标志 `wx` 保证同一时刻最多只有一个进程成功创建锁文件；
 * 如遇已退出进程遗留的死锁，自动回收后重试一次。
 */
export async function acquireScopeLock(
  scope: MemoryScope,
  projectRoot: string = resolveProjectRoot(),
  options: { staleMs?: number } = {},
): Promise<() => Promise<void>> {
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS
  const scopeDir = getScopeMemoryDir(scope, projectRoot)
  await pfs.mkdir(scopeDir, { recursive: true, mode: MEMORY_DIR_MODE })
  const lockPath = path.join(scopeDir, '.consolidate.lock')

  const tryCreate = async () => {
    const payload: LockPayload = {
      pid: process.pid,
      createdAt: new Date().toISOString(),
    }
    await pfs.writeFile(lockPath, `${JSON.stringify(payload)}\n`, {
      encoding: 'utf8',
      mode: LOCK_FILE_MODE,
      flag: 'wx',
    })
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await tryCreate()
      let released = false
      return async () => {
        if (released) return
        released = true
        await pfs.unlink(lockPath).catch(() => { })
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error
      }
      const { stale, holderPid } = await isStaleLock(lockPath, staleMs)
      if (!stale || attempt === 1) {
        throw new ScopeLockedError(scope, lockPath, holderPid)
      }
      // 确认是死锁，清理后重试一次抢锁
      await pfs.unlink(lockPath).catch(() => { })
    }
  }

  throw new ScopeLockedError(scope, lockPath, null)
}

/** 在作用域互斥锁保护下执行异步任务，无论成功或异常都保证释放锁 */
export async function withScopeLock<T>(
  scope: MemoryScope,
  projectRoot: string,
  fn: () => Promise<T>,
  options?: { staleMs?: number },
): Promise<T> {
  const release = await acquireScopeLock(scope, projectRoot, options)
  try {
    return await fn()
  } finally {
    await release()
  }
}
