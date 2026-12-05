import type { ConfirmOptions, DetailItemInput, PromptOptions, SelectOptions } from '../commands/types.ts'

export type NoticeLevel = 'info' | 'success' | 'warn' | 'error' | 'plain'

export type ReasoningBlock = {
  kind: 'reasoning'
  id: string
  text: string
  done: boolean
}

export type TextBlock = {
  kind: 'text'
  id: string
  text: string
  done: boolean
}

export type ToolCallStatus = 'streaming' | 'running' | 'done' | 'error'

export type ToolCallBlock = {
  kind: 'tool_call'
  id: string
  callId?: string
  name: string
  toolKind: 'function' | 'custom' | 'hosted'
  args: string
  status: ToolCallStatus
  outputPreview?: string
  outputChars?: number
  /** 未截断的工具完整输出，供全局 Ctrl+O 详情覆层展开查看 */
  fullOutput?: string
  /** 预览是否被截断（用于在已定稿历史卡片上给出 Ctrl+O 展开提示） */
  outputTruncated?: boolean
}

/** 全局详情覆层（Ctrl+O）中持有的单条可展开记录 */
export type DetailItem = DetailItemInput & {
  id: string
  createdAt: number
}

export type TurnNoticeBlock = {
  kind: 'notice'
  id: string
  level: 'warn' | 'error'
  text: string
}

export type TurnBlock =
  | ReasoningBlock
  | TextBlock
  | ToolCallBlock
  | TurnNoticeBlock

export type TurnPhase =
  | 'waiting'
  | 'reasoning'
  | 'responding'
  | 'calling_tool'
  | 'running_tool'
  | 'done'

/** 最近一轮可展示的 token / cache 统计 */
export type UsageSnapshot = {
  inputTokens: number
  cachedTokens: number
  outputTokens: number
  totalTokens: number
  inputItemCount?: number | null
  model?: string | null
}

/** 正在流式生成中的单次提问回合状态 */
export type ActiveTurn = {
  id: string
  roundIndex: number
  phase: TurnPhase
  activeToolName?: string
  blocks: TurnBlock[]
  latestUsage: UsageSnapshot | null
}

/** 写入 `<Static>` 历史流的单条记录 */
export type HistoryEntry =
  | {
      kind: 'user'
      id: string
      text: string
    }
  | {
      kind: 'assistant_turn'
      id: string
      blocks: TurnBlock[]
      usage: UsageSnapshot | null
    }
  | {
      kind: 'notice'
      id: string
      level: NoticeLevel
      text: string
    }

/** CommandUI 挂起的交互请求，由 PromptOverlay 渲染并在用户确认/取消后 resolve */
export type PendingInteraction =
  | {
      id: number
      kind: 'prompt'
      options: PromptOptions
      resolve: (value: string | null) => void
    }
  | {
      id: number
      kind: 'select'
      options: SelectOptions<string>
      resolve: (value: string | null) => void
    }
  | {
      id: number
      kind: 'confirm'
      options: ConfirmOptions
      resolve: (value: boolean | null) => void
    }
