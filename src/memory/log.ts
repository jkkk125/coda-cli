import pfs from 'node:fs/promises'
import path from 'node:path'
import { getMemoryRoot } from '../paths.ts'

const MEMORY_DIR_MODE = 0o700
const LOG_FILE_MODE = 0o600

/** 后台整理日志路径：~/.coda/memory/consolidate.log */
export function getConsolidationLogPath(): string {
  return path.join(getMemoryRoot(), 'consolidate.log')
}

/**
 * 往后台整理日志追加一行记录。
 * 后台子进程不能直接往终端打印（会冲花前台交互输入），统一落盘便于用 /memory log 随时观测。
 */
export async function appendConsolidationLog(message: string): Promise<void> {
  const logPath = getConsolidationLogPath()
  await pfs.mkdir(path.dirname(logPath), { recursive: true, mode: MEMORY_DIR_MODE })
  const timestamp = new Date().toISOString()
  const singleLine = message.replace(/\r?\n+/g, ' | ').trim()
  await pfs.appendFile(logPath, `[${timestamp}] [pid=${process.pid}] ${singleLine}\n`, {
    encoding: 'utf8',
    mode: LOG_FILE_MODE,
  })
}

/** 读取最近 N 行后台整理日志（按时间从旧到新返回）；日志文件不存在时返回空数组 */
export async function readRecentConsolidationLogs(limit = 20): Promise<string[]> {
  const logPath = getConsolidationLogPath()
  const raw = await pfs.readFile(logPath, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return ''
    throw error
  })
  if (!raw.trim()) return []
  const lines = raw.trimEnd().split(/\r?\n/)
  const safeLimit = Math.max(1, Math.trunc(limit))
  return lines.slice(-safeLimit)
}
