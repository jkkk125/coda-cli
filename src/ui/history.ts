import type { OpenAI } from 'openai'
import { buildToolOutputPreview } from './reducer.ts'
import type { HistoryEntry, ToolCallBlock, TurnBlock } from './types.ts'

/** 回放默认只展示最近多少轮「用户提问」，避免长会话一次刷屏 */
export const DEFAULT_REPLAY_TURNS = 10

export type HistoryReplay = {
  /** 可直接喂给 <Static> 的历史条目（user / assistant_turn） */
  entries: HistoryEntry[]
  /** 会话里一共有多少轮用户提问 */
  totalTurns: number
  /** 因超出最近 N 轮而被省略的轮数 */
  omittedTurns: number
}

type DraftTurn = {
  user: string | null
  blocks: TurnBlock[]
}

/**
 * 从 OpenAI Responses 的 input item 里取出纯文本。
 * user/assistant 的 content 既可能是字符串，也可能是 `[{ type: 'input_text', text }]` 这类分片数组。
 */
function contentToText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''

  return content
    .map(part => {
      if (typeof part === 'string') return part
      if (part && typeof part === 'object') {
        const text = (part as { text?: unknown }).text
        if (typeof text === 'string') return text
      }
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

/** reasoning item 只保存摘要与（可能加密的）正文，优先取可读的 summary */
function reasoningToText(item: unknown): string {
  const summary = contentToText((item as { summary?: unknown }).summary)
  if (summary) return summary
  return contentToText((item as { content?: unknown }).content)
}

function itemType(item: OpenAI.Responses.ResponseInputItem): string | undefined {
  return (item as { type?: string }).type
}

function itemRole(item: OpenAI.Responses.ResponseInputItem): string | undefined {
  return (item as { role?: string }).role
}

/**
 * 历史回放的工具输出只留单行预览：长会话里几十个工具卡片各带 4 行输出会把终端刷爆，
 * 完整正文仍写进 fullOutput 供 Ctrl+O 展开。
 */
function toReplayPreview(fullText: string): { preview: string, truncated: boolean } {
  const { preview, truncated } = buildToolOutputPreview(fullText)
  const firstLine = preview.split('\n')[0] ?? ''
  const clipped = firstLine.length > 100 ? `${firstLine.slice(0, 100)}…` : firstLine
  return { preview: clipped, truncated: truncated || clipped !== preview }
}

/**
 * 把 `agent_messages.item` 还原成 TUI 的历史条目，供切换会话时回放。
 *
 * 归约规则（与实时渲染的 reducer.ts 对齐，但输入源是持久化 item 而不是流事件）：
 * - `message` role=user 开启一轮新回合；
 * - `message` role=assistant 变成正文块；
 * - `message` role=developer 只可能是 /compact 落库的摘要（系统提示走 instructions，不进库）→ 一条压缩提示；
 * - `function_call` / `custom_tool_call` 与 call_id 相同的 `*_output` 配对成工具卡片；
 * - `reasoning` 还原成折叠的思考块（无摘要时跳过，避免空白卡片）；
 * - `web_search_call` 还原成 hosted 工具卡片。
 *
 * 工具输出沿用 `buildToolOutputPreview()` 的折叠预览，完整正文留在 `fullOutput` 里，
 * 由调用方注册进 Ctrl+O 详情覆层。
 */
export function buildHistoryEntries(
  items: OpenAI.Responses.ResponseInputItem[],
  options?: { maxTurns?: number },
): HistoryReplay {
  const turns: DraftTurn[] = []
  const toolBlocksByCallId = new Map<string, ToolCallBlock>()
  // 前缀刻意与 App 实时条目的 makeId('user'|'turn'|'notice') 错开，避免 <Static> 的 key 撞车
  let seq = 0
  const nextId = (prefix: string) => `replay-${prefix}-${seq++}`

  let current: DraftTurn | null = null
  /** 助手侧 item 归属于当前轮；排在首条用户消息之前的（如压缩摘要）单独成一段 */
  const ensureTurn = (): DraftTurn => {
    if (!current) {
      current = { user: null, blocks: [] }
      turns.push(current)
    }
    return current
  }

  for (const item of items) {
    const type = itemType(item) ?? (itemRole(item) ? 'message' : undefined)

    if (type === 'message') {
      const role = itemRole(item)
      const content = (item as { content?: unknown }).content

      if (role === 'user') {
        current = { user: contentToText(content), blocks: [] }
        turns.push(current)
        continue
      }

      if (role === 'assistant') {
        const text = contentToText(content)
        if (text.trim()) {
          ensureTurn().blocks.push({ kind: 'text', id: nextId('text'), text, done: true })
        }
        continue
      }

      if (role === 'developer' || role === 'system') {
        ensureTurn().blocks.push({
          kind: 'notice',
          id: nextId('notice'),
          level: 'warn',
          text: '此处发生过上下文压缩（/compact）：更早的对话已被摘要取代，模型看到的上下文从这里开始',
        })
      }
      continue
    }

    if (type === 'function_call' || type === 'custom_tool_call') {
      const call = item as { call_id?: string, name?: string, arguments?: string, input?: string }
      const callId = call.call_id ?? nextId('call')
      const block: ToolCallBlock = {
        kind: 'tool_call',
        id: nextId('tool'),
        callId,
        name: call.name ?? 'tool',
        toolKind: type === 'function_call' ? 'function' : 'custom',
        args: (type === 'function_call' ? call.arguments : call.input) ?? '',
        status: 'running',
      }
      toolBlocksByCallId.set(callId, block)
      ensureTurn().blocks.push(block)
      continue
    }

    if (type === 'function_call_output' || type === 'custom_tool_call_output') {
      const output = item as { call_id?: string, output?: unknown }
      const block = output.call_id ? toolBlocksByCallId.get(output.call_id) : undefined
      if (!block) continue

      const text = contentToText(output.output)
      const { preview, truncated } = toReplayPreview(text)
      block.status = text.startsWith(`${block.name} 调用失败:`) ? 'error' : 'done'
      block.outputPreview = preview
      block.outputChars = text.length
      block.fullOutput = text
      block.outputTruncated = truncated
      continue
    }

    if (type === 'reasoning') {
      const text = reasoningToText(item)
      if (text.trim()) {
        ensureTurn().blocks.push({ kind: 'reasoning', id: nextId('reasoning'), text, done: true })
      }
      continue
    }

    if (type === 'web_search_call') {
      ensureTurn().blocks.push({
        kind: 'tool_call',
        id: nextId('tool'),
        callId: (item as { id?: string }).id,
        name: 'web_search',
        toolKind: 'hosted',
        args: '',
        status: 'done',
      })
    }
  }

  const totalTurns = turns.length
  const maxTurns = Math.max(1, Math.trunc(options?.maxTurns ?? DEFAULT_REPLAY_TURNS))
  const omittedTurns = Math.max(0, totalTurns - maxTurns)
  const keptTurns = omittedTurns > 0 ? turns.slice(omittedTurns) : turns

  const entries: HistoryEntry[] = []
  for (const turn of keptTurns) {
    if (turn.user !== null) {
      entries.push({ kind: 'user', id: nextId('user'), text: turn.user })
    }
    if (turn.blocks.length > 0) {
      entries.push({
        kind: 'assistant_turn',
        id: nextId('turn'),
        blocks: turn.blocks,
        usage: null,
      })
    }
  }

  return { entries, totalTurns, omittedTurns }
}
