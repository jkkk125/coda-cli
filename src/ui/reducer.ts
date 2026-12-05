import type { OpenAI } from 'openai'
import type { AgentEvent } from '../types.ts'
import type {
  ActiveTurn,
  ReasoningBlock,
  TextBlock,
  ToolCallBlock,
  TurnBlock,
  UsageSnapshot,
} from './types.ts'

/** 工具输出折叠预览的最大字符数与行数，完整内容仍会原样回传给模型 */
export const TOOL_OUTPUT_PREVIEW_CHARS = 200
export const TOOL_OUTPUT_PREVIEW_LINES = 4

export function createActiveTurn(id: string): ActiveTurn {
  return {
    id,
    roundIndex: 0,
    phase: 'waiting',
    blocks: [],
    latestUsage: null,
  }
}

export function buildToolOutputPreview(output: string): { preview: string; truncated: boolean } {
  const normalized = output.replace(/\r\n/g, '\n').trim()
  if (!normalized) return { preview: '（空输出）', truncated: false }

  const lines = normalized.split('\n')
  const clippedLines = lines.slice(0, TOOL_OUTPUT_PREVIEW_LINES)
  let preview = clippedLines.join('\n')
  const cutByLines = lines.length > TOOL_OUTPUT_PREVIEW_LINES
  let truncated = cutByLines

  if (preview.length > TOOL_OUTPUT_PREVIEW_CHARS) {
    preview = `${preview.slice(0, TOOL_OUTPUT_PREVIEW_CHARS)}…`
    truncated = true
  } else if (cutByLines) {
    preview = `${preview}\n…`
  }
  return { preview, truncated }
}

export function formatToolOutputPreview(output: string): string {
  return buildToolOutputPreview(output).preview
}

export function toUsageSnapshot(
  usage: OpenAI.Responses.ResponseUsage | null | undefined,
  extra?: { inputItemCount?: number | null; model?: string | null },
): UsageSnapshot | null {
  if (!usage) return null
  return {
    inputTokens: usage.input_tokens,
    cachedTokens: usage.input_tokens_details?.cached_tokens ?? 0,
    outputTokens: usage.output_tokens,
    totalTokens: usage.total_tokens,
    inputItemCount: extra?.inputItemCount ?? null,
    model: extra?.model ?? null,
  }
}

function makeBlockId(roundIndex: number, outputIndex: number, suffix?: string): string {
  return suffix ? `r${roundIndex}-o${outputIndex}-${suffix}` : `r${roundIndex}-o${outputIndex}`
}

function upsertBlock<T extends TurnBlock>(
  blocks: TurnBlock[],
  id: string,
  create: () => T,
  update: (prev: T) => T,
): TurnBlock[] {
  const idx = blocks.findIndex((b) => b.id === id)
  if (idx === -1) {
    return [...blocks, update(create())]
  }
  const next = blocks.slice()
  next[idx] = update(next[idx] as T)
  return next
}

function updateToolBlockByCallId(
  blocks: TurnBlock[],
  callId: string,
  create: () => ToolCallBlock,
  update: (prev: ToolCallBlock) => ToolCallBlock,
): TurnBlock[] {
  const idx = blocks.findIndex((b) => b.kind === 'tool_call' && b.callId === callId)
  if (idx === -1) {
    return [...blocks, update(create())]
  }
  const next = blocks.slice()
  next[idx] = update(next[idx] as ToolCallBlock)
  return next
}

function reduceStreamEvent(turn: ActiveTurn, chunk: OpenAI.Responses.ResponseStreamEvent): ActiveTurn {
  const r = turn.roundIndex

  switch (chunk.type) {
    case 'response.created':
    case 'response.in_progress':
      return { ...turn, phase: turn.phase === 'waiting' ? 'waiting' : turn.phase }

    case 'response.output_item.added': {
      const id = makeBlockId(r, chunk.output_index)
      const item = chunk.item

      if (item.type === 'reasoning') {
        const blocks = upsertBlock<ReasoningBlock>(
          turn.blocks,
          id,
          () => ({ kind: 'reasoning', id, text: '', done: false }),
          (prev) => prev,
        )
        return { ...turn, phase: 'reasoning', blocks }
      }

      if (item.type === 'message') {
        const blocks = upsertBlock<TextBlock>(
          turn.blocks,
          id,
          () => ({ kind: 'text', id, text: '', done: false }),
          (prev) => prev,
        )
        return { ...turn, phase: 'responding', blocks }
      }

      if (item.type === 'function_call') {
        const blocks = upsertBlock<ToolCallBlock>(
          turn.blocks,
          id,
          () => ({
            kind: 'tool_call',
            id,
            callId: item.call_id,
            name: item.name,
            toolKind: 'function',
            args: item.arguments ?? '',
            status: 'streaming',
          }),
          (prev) => ({
            ...prev,
            callId: item.call_id,
            name: item.name,
          }),
        )
        return { ...turn, phase: 'calling_tool', activeToolName: item.name, blocks }
      }

      if (item.type === 'custom_tool_call') {
        const blocks = upsertBlock<ToolCallBlock>(
          turn.blocks,
          id,
          () => ({
            kind: 'tool_call',
            id,
            callId: item.call_id,
            name: item.name,
            toolKind: 'custom',
            args: item.input ?? '',
            status: 'streaming',
          }),
          (prev) => ({
            ...prev,
            callId: item.call_id,
            name: item.name,
          }),
        )
        return { ...turn, phase: 'calling_tool', activeToolName: item.name, blocks }
      }

      if (item.type === 'web_search_call') {
        const blocks = upsertBlock<ToolCallBlock>(
          turn.blocks,
          id,
          () => ({
            kind: 'tool_call',
            id,
            callId: item.id,
            name: 'web_search',
            toolKind: 'hosted',
            args: '',
            status: 'running',
          }),
          (prev) => prev,
        )
        return { ...turn, phase: 'running_tool', activeToolName: 'web_search', blocks }
      }

      return turn
    }

    case 'response.output_item.done': {
      const id = makeBlockId(r, chunk.output_index)
      const item = chunk.item

      if (item.type === 'reasoning') {
        const blocks = upsertBlock<ReasoningBlock>(
          turn.blocks,
          id,
          () => ({ kind: 'reasoning', id, text: '', done: true }),
          (prev) => ({ ...prev, done: true }),
        )
        return { ...turn, blocks }
      }

      if (item.type === 'message') {
        const blocks = upsertBlock<TextBlock>(
          turn.blocks,
          id,
          () => ({ kind: 'text', id, text: '', done: true }),
          (prev) => ({ ...prev, done: true }),
        )
        return { ...turn, blocks }
      }

      if (item.type === 'function_call') {
        const blocks = upsertBlock<ToolCallBlock>(
          turn.blocks,
          id,
          () => ({
            kind: 'tool_call',
            id,
            callId: item.call_id,
            name: item.name,
            toolKind: 'function',
            args: item.arguments ?? '',
            status: 'streaming',
          }),
          (prev) => ({
            ...prev,
            callId: item.call_id,
            name: item.name,
            args: item.arguments || prev.args,
          }),
        )
        return { ...turn, blocks }
      }

      if (item.type === 'custom_tool_call') {
        const blocks = upsertBlock<ToolCallBlock>(
          turn.blocks,
          id,
          () => ({
            kind: 'tool_call',
            id,
            callId: item.call_id,
            name: item.name,
            toolKind: 'custom',
            args: item.input ?? '',
            status: 'streaming',
          }),
          (prev) => ({
            ...prev,
            callId: item.call_id,
            name: item.name,
            args: item.input || prev.args,
          }),
        )
        return { ...turn, blocks }
      }

      if (item.type === 'web_search_call') {
        const blocks = upsertBlock<ToolCallBlock>(
          turn.blocks,
          id,
          () => ({
            kind: 'tool_call',
            id,
            callId: item.id,
            name: 'web_search',
            toolKind: 'hosted',
            args: '',
            status: 'done',
          }),
          (prev) => ({ ...prev, status: 'done' }),
        )
        return { ...turn, blocks }
      }

      return turn
    }

    case 'response.reasoning_text.delta':
    case 'response.reasoning_summary_text.delta': {
      const id = makeBlockId(r, chunk.output_index)
      const blocks = upsertBlock<ReasoningBlock>(
        turn.blocks,
        id,
        () => ({ kind: 'reasoning', id, text: '', done: false }),
        (prev) => ({ ...prev, text: prev.text + chunk.delta }),
      )
      return { ...turn, phase: 'reasoning', blocks }
    }

    case 'response.reasoning_text.done':
    case 'response.reasoning_summary_text.done': {
      const id = makeBlockId(r, chunk.output_index)
      const blocks = upsertBlock<ReasoningBlock>(
        turn.blocks,
        id,
        () => ({ kind: 'reasoning', id, text: chunk.text, done: true }),
        (prev) => ({ ...prev, text: prev.text || chunk.text, done: true }),
      )
      return { ...turn, blocks }
    }

    case 'response.output_text.delta': {
      const id = makeBlockId(r, chunk.output_index)
      const blocks = upsertBlock<TextBlock>(
        turn.blocks,
        id,
        () => ({ kind: 'text', id, text: '', done: false }),
        (prev) => ({ ...prev, text: prev.text + chunk.delta }),
      )
      return { ...turn, phase: 'responding', blocks }
    }

    case 'response.output_text.done': {
      const id = makeBlockId(r, chunk.output_index)
      const blocks = upsertBlock<TextBlock>(
        turn.blocks,
        id,
        () => ({ kind: 'text', id, text: chunk.text, done: true }),
        (prev) => ({ ...prev, text: prev.text || chunk.text, done: true }),
      )
      return { ...turn, blocks }
    }

    case 'response.function_call_arguments.delta': {
      const id = makeBlockId(r, chunk.output_index)
      const blocks = upsertBlock<ToolCallBlock>(
        turn.blocks,
        id,
        () => ({
          kind: 'tool_call',
          id,
          name: 'tool',
          toolKind: 'function',
          args: '',
          status: 'streaming',
        }),
        (prev) => ({ ...prev, args: prev.args + chunk.delta }),
      )
      return { ...turn, phase: 'calling_tool', blocks }
    }

    case 'response.custom_tool_call_input.delta': {
      const id = makeBlockId(r, chunk.output_index)
      const blocks = upsertBlock<ToolCallBlock>(
        turn.blocks,
        id,
        () => ({
          kind: 'tool_call',
          id,
          name: 'custom_tool',
          toolKind: 'custom',
          args: '',
          status: 'streaming',
        }),
        (prev) => ({ ...prev, args: prev.args + chunk.delta }),
      )
      return { ...turn, phase: 'calling_tool', blocks }
    }

    case 'response.incomplete': {
      const latestUsage = toUsageSnapshot(chunk.response.usage) ?? turn.latestUsage
      return {
        ...turn,
        phase: 'done',
        latestUsage,
        blocks: [
          ...turn.blocks,
          {
            kind: 'notice',
            id: `r${r}-incomplete`,
            level: 'warn',
            text: '响应未完成（incomplete），本轮提前结束，保留已产生的中间过程',
          },
        ],
      }
    }

    case 'response.failed': {
      const message = chunk.response.error?.message ?? '未知错误'
      return {
        ...turn,
        phase: 'done',
        blocks: [
          ...turn.blocks,
          {
            kind: 'notice',
            id: `r${r}-failed`,
            level: 'error',
            text: `响应失败：${message}`,
          },
        ],
      }
    }

    case 'response.completed': {
      const latestUsage = toUsageSnapshot(chunk.response.usage) ?? turn.latestUsage
      return { ...turn, latestUsage }
    }

    default:
      return turn
  }
}

/**
 * 纯函数归约器：把 agent 循环发出的事件转换为当前回合的 UI 状态。
 * 不直接触碰终端输出，所有展示由 Ink 组件根据返回状态声明式渲染。
 */
export function reduceAgentEvent(turn: ActiveTurn, event: AgentEvent): ActiveTurn {
  switch (event.type) {
    case 'stream':
      return reduceStreamEvent(turn, event.event)

    case 'tool_start': {
      const { call } = event
      const args = call.type === 'function_call' ? call.arguments : call.input
      const toolKind = call.type === 'function_call' ? 'function' : 'custom'
      const blocks = updateToolBlockByCallId(
        turn.blocks,
        call.call_id,
        () => ({
          kind: 'tool_call',
          id: `r${turn.roundIndex}-call-${call.call_id}`,
          callId: call.call_id,
          name: call.name,
          toolKind,
          args,
          status: 'running',
        }),
        (prev) => ({
          ...prev,
          name: call.name,
          args: args || prev.args,
          status: 'running',
        }),
      )
      return {
        ...turn,
        phase: 'running_tool',
        activeToolName: call.name,
        blocks,
      }
    }

    case 'tool_end': {
      const { call, output } = event
      const isError = output.startsWith(`${call.name} 调用失败:`)
      const { preview, truncated } = buildToolOutputPreview(output)
      const blocks = updateToolBlockByCallId(
        turn.blocks,
        call.call_id,
        () => ({
          kind: 'tool_call',
          id: `r${turn.roundIndex}-call-${call.call_id}`,
          callId: call.call_id,
          name: call.name,
          toolKind: call.type === 'function_call' ? 'function' : 'custom',
          args: call.type === 'function_call' ? call.arguments : call.input,
          status: isError ? 'error' : 'done',
          outputPreview: preview,
          outputChars: output.length,
          fullOutput: output,
          outputTruncated: truncated,
        }),
        (prev) => ({
          ...prev,
          status: isError ? 'error' : 'done',
          outputPreview: preview,
          outputChars: output.length,
          fullOutput: output,
          outputTruncated: truncated,
        }),
      )
      return { ...turn, blocks }
    }

    case 'round_commit': {
      const latestUsage = toUsageSnapshot(event.round.usage, {
        inputItemCount: event.round.input_item_count,
        model: event.round.model,
      }) ?? turn.latestUsage
      return { ...turn, latestUsage }
    }

    case 'round_end':
      return {
        ...turn,
        roundIndex: turn.roundIndex + 1,
        phase: 'waiting',
        activeToolName: undefined,
      }

    case 'turn_end':
      return {
        ...turn,
        phase: 'done',
        activeToolName: undefined,
      }

    case 'max_rounds_reached':
      return {
        ...turn,
        phase: 'responding',
        activeToolName: undefined,
        blocks: [
          ...turn.blocks,
          {
            kind: 'notice',
            id: `r${turn.roundIndex}-max-rounds`,
            level: 'warn',
            text: '已达到最大轮数仍未得到最终回答，保留已产生的中间过程并请求总结',
          },
        ],
      }

    case 'summary':
      return {
        ...turn,
        phase: 'done',
        blocks: [
          ...turn.blocks,
          {
            kind: 'text',
            id: `r${turn.roundIndex}-summary`,
            text: event.text,
            done: true,
          },
        ],
      }
  }
}
