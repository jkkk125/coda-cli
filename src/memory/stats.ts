import { randomBytes } from 'node:crypto'
import pfs from 'node:fs/promises'
import path from 'node:path'
import { getScopeMemoryDir, resolveProjectRoot } from '../paths.ts'
import type { MemoryScope } from './types.ts'

const MEMORY_DIR_MODE = 0o700
const STATS_FILE_MODE = 0o600
const STATS_FILE_NAME = '.stats.json'

/** 单条正式记忆的访问热度统计 */
export type MemoryAccessStat = {
  readCount: number
  lastReadAt: string
}

/** 单个作用域内按 entries 文件名索引的热度表 */
export type ScopeAccessStats = Record<string, MemoryAccessStat>

function getStatsPath(scope: MemoryScope, projectRoot: string): string {
  return path.join(getScopeMemoryDir(scope, projectRoot), STATS_FILE_NAME)
}

async function atomicWriteJson(filePath: string, data: ScopeAccessStats): Promise<void> {
  const dir = path.dirname(filePath)
  await pfs.mkdir(dir, { recursive: true, mode: MEMORY_DIR_MODE })
  const tmpPath = `${filePath}.${randomBytes(4).toString('hex')}.tmp`
  await pfs.writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, {
    encoding: 'utf8',
    mode: STATS_FILE_MODE,
  })
  try {
    await pfs.rename(tmpPath, filePath)
  } catch (error) {
    await pfs.unlink(tmpPath).catch(() => { })
    throw error
  }
}

/**
 * 读取侧车热度文件（`<scopeDir>/.stats.json`）。
 * 设计取舍：把访问计数放在可随时丢弃的侧车文件里，而不是每次 memory_read 都改写 .md 正文，
 * 既避免把“纯读”变成“写记忆文件”，也避免给 ~/.coda/memory/ 建 git 时冒出一堆无意义 diff。
 */
export async function readScopeStats(
  scope: MemoryScope,
  projectRoot: string = resolveProjectRoot(),
): Promise<ScopeAccessStats> {
  const raw = await pfs.readFile(getStatsPath(scope, projectRoot), 'utf8').catch(() => null)
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object') return {}
    const clean: ScopeAccessStats = {}
    for (const [file, val] of Object.entries(parsed)) {
      if (
        val
        && typeof val === 'object'
        && typeof (val as MemoryAccessStat).readCount === 'number'
        && typeof (val as MemoryAccessStat).lastReadAt === 'string'
      ) {
        clean[file] = {
          readCount: (val as MemoryAccessStat).readCount,
          lastReadAt: (val as MemoryAccessStat).lastReadAt,
        }
      }
    }
    return clean
  } catch {
    return {}
  }
}

/** 记录一次 entries 正式记忆被 memory_read 读取的热度（失败静默降级，不影响主读取） */
export async function recordEntryRead(
  scope: MemoryScope,
  file: string,
  projectRoot: string = resolveProjectRoot(),
): Promise<void> {
  const stats = await readScopeStats(scope, projectRoot)
  const prev = stats[file]
  stats[file] = {
    readCount: (prev?.readCount ?? 0) + 1,
    lastReadAt: new Date().toISOString(),
  }
  await atomicWriteJson(getStatsPath(scope, projectRoot), stats)
}

/** 删除某条 entry 后顺手清理侧车文件里的对应统计键 */
export async function removeEntryStat(
  scope: MemoryScope,
  file: string,
  projectRoot: string = resolveProjectRoot(),
): Promise<void> {
  const stats = await readScopeStats(scope, projectRoot)
  if (!(file in stats)) return
  delete stats[file]
  await atomicWriteJson(getStatsPath(scope, projectRoot), stats)
}
