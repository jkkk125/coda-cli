import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { getInputHistoryPath } from '../paths.ts'

const MAX_INPUT_HISTORY = 200

/** 启动时读取本地输入历史；文件不存在或损坏时静默降级为空列表 */
export function loadInputHistory(): string[] {
  try {
    const raw = readFileSync(getInputHistoryPath(), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .slice(-MAX_INPUT_HISTORY)
  } catch {
    return []
  }
}

/**
 * 追加一条新的历史输入并同步写盘：
 * - 跳过连续重复项（与 shell 的 ignoredups 行为一致）与 `/exit`；
 * - 保留最近 MAX_INPUT_HISTORY 条，写盘失败不影响交互主流程。
 */
export function appendInputHistory(prev: readonly string[], entry: string): string[] {
  const normalized = entry.trim()
  if (!normalized || normalized === '/exit') {
    return [...prev]
  }
  if (prev[prev.length - 1] === normalized) {
    return [...prev]
  }

  const next = [...prev, normalized].slice(-MAX_INPUT_HISTORY)
  try {
    const filePath = getInputHistoryPath()
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 })
    writeFileSync(filePath, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  } catch {
    // 持久化失败不阻断当前会话内存中的历史切换
  }
  return next
}
