import type { OpenAI } from 'openai'
import { z } from 'zod'
import { ask } from '../loop.ts'
import type { AgentEvent } from '../types.ts'
import { grepFilesTool, listFilesTool, readFileTool } from './file.ts'
import { memoryReadTool, memorySearchTool } from './memory.ts'
import type { ToolRegistry } from './registry.ts'
import { currentTimeTool } from './time.ts'
import { defineFunctionTool, type AgentTool } from './types.ts'

/** 子代理单次委派的最大循环轮数，比主代理（50）收紧以控制成本 */
const SUBAGENT_MAX_ROUNDS = 15

const SUBAGENT_INSTRUCTIONS = [
  '你是一个只读代码与长期记忆调研子代理，负责替主助手在独立上下文中完成源码阅读、检索与分析。',
  '工作原则：',
  '1. 先用 list_files / grep_files 快速定位范围，再按需用 read_file 读关键代码，不要盲目全盘乱读。',
  '2. 你只有只读权限，不能修改文件或执行命令；若目标不存在或信息不足，如实说明。',
  '3. 最终只输出给主助手看的精炼结构化结论：给出关键文件路径、核心函数/行号及直接回答问题的要点，不要照抄整篇源码。',
  '4. 使用中文回答。',
].join('\n')

/**
 * 构建只读调研子代理的裁剪工具表：
 * 物理排除 apply_patch、run_shell、memory_note、MCP 以及 subagent 自身（杜绝写副作用与递归套娃）。
 */
export function buildReadOnlySubagentRegistry(): ToolRegistry {
  const tools: AgentTool[] = [
    currentTimeTool,
    readFileTool,
    listFilesTool,
    grepFilesTool,
    memoryReadTool,
    memorySearchTool,
  ]
  const byName = new Map(tools.map((tool) => [tool.name, tool]))
  return {
    specs: tools.map((tool) => tool.spec),
    get: (name) => byName.get(name),
  }
}

/** 从 ask() 产出的 items 中提取最后一条助手消息的纯文本 */
function extractFinalAssistantText(items: OpenAI.Responses.ResponseInputItem[]): string {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i]
    if (item.type !== 'message' || item.role !== 'assistant') continue
    const content = item.content
    if (typeof content === 'string' && content.trim()) {
      return content.trim()
    }
    if (Array.isArray(content)) {
      const texts: string[] = []
      for (const part of content) {
        if (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string') {
          texts.push(part.text)
        }
      }
      const joined = texts.join('\n').trim()
      if (joined) return joined
    }
  }
  return ''
}

function formatToolCounts(counts: Map<string, number>): string {
  if (counts.size === 0) return ''
  const parts = Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, count]) => `${name}×${count}`)
  return ` (${parts.join(', ')})`
}

export type CreateSubagentToolOptions = {
  client: OpenAI
  model: string
  maxRounds?: number
}

/**
 * 创建只读调研子代理工具（concurrencySafe: true）：
 * - 内部在全新隔离上下文（history = []）中调用 ask()；
 * - 主代理在同一轮同时发出多个 subagent 调用时，由 loop.ts 的分批调度自动并发执行；
 * - 返回头部统计摘要 + 子代理精炼结论，中间过程读过的大量源码不会污染主上下文。
 */
export function createSubagentTool(options: CreateSubagentToolOptions): AgentTool {
  const { client, model, maxRounds = SUBAGENT_MAX_ROUNDS } = options
  const readOnlyRegistry = buildReadOnlySubagentRegistry()

  return defineFunctionTool({
    name: 'subagent',
    description: [
      '派发一个只读调研子代理在独立上下文中阅读代码、搜索文件或检索长期记忆，只返回精炼结论，避免大量源码撑爆主对话上下文。',
      '适用场景：需要跨多个文件理解模块实现、追踪调用链，或在同一轮并发调研多个独立模块。',
      '注意：子代理看不到主对话历史，请在 task 中写清完整背景、关注目录和需要回答的具体问题；若只需读 1~2 个已知文件，直接用 read_file 即可。',
    ].join('\n'),
    concurrencySafe: true,
    parameters: z.object({
      task: z.string().describe('自包含的调研任务说明：包含背景、关注范围与需要回答的具体问题'),
    }),
    execute: async (args) => {
      const task = args.task?.trim() ?? ''
      if (!task) {
        return '请提供非空的调研任务 task'
      }

      const startedAt = Date.now()
      let rounds = 0
      let totalToolCalls = 0
      let inputTokens = 0
      let cachedTokens = 0
      let outputTokens = 0
      let summaryFallback = ''
      let reachedMaxRounds = false
      const toolCounts = new Map<string, number>()

      const onEvent = (event: AgentEvent) => {
        if (event.type === 'tool_start') {
          totalToolCalls += 1
          toolCounts.set(event.call.name, (toolCounts.get(event.call.name) ?? 0) + 1)
        } else if (event.type === 'round_commit') {
          rounds += 1
          const usage = event.round.usage
          if (usage) {
            inputTokens += usage.input_tokens
            cachedTokens += usage.input_tokens_details?.cached_tokens ?? 0
            outputTokens += usage.output_tokens
          }
        } else if (event.type === 'max_rounds_reached') {
          reachedMaxRounds = true
        } else if (event.type === 'summary') {
          summaryFallback = event.text.trim()
        }
      }

      const result = await ask(task, [], {
        client,
        model,
        instructions: SUBAGENT_INSTRUCTIONS,
        registry: readOnlyRegistry,
        maxRounds,
        onEvent,
      })

      const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1)
      const finalText = extractFinalAssistantText(result.items) || summaryFallback || '（子代理未返回文本结论）'

      const statusTag = reachedMaxRounds ? 'subagent 达到轮数上限' : 'subagent 完成'
      const cacheText = inputTokens > 0
        ? ` (cache ${((cachedTokens / inputTokens) * 100).toFixed(1)}%)`
        : ''
      const header = `[${statusTag} · ${rounds} 轮 · 工具 ${totalToolCalls} 次${formatToolCounts(toolCounts)} · in ${inputTokens.toLocaleString()}${cacheText} / out ${outputTokens.toLocaleString()} tokens · ${elapsedSec}s]`

      return `${header}\n\n${finalText}`
    },
  })
}
