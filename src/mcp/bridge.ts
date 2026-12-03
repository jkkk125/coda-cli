import type { CallToolResult } from '@modelcontextprotocol/client'
import type { AgentTool } from '../tools/types.ts'
import type { McpManager } from './manager.ts'

const MAX_OUTPUT_CHARS = 24_000
const MAX_TOOL_NAME_LEN = 64

function safeName(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'x'
}

/** 将 MCP 的 CallToolResult 转成模型可读字符串（处理 isError 与超长截断） */
export function formatCallToolResult(result: CallToolResult): string {
  const blocks = Array.isArray(result.content) ? result.content : []
  const texts = blocks
    .filter((b): b is { type: 'text'; text: string } => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)

  let text =
    texts.join('\n').trim() ||
    (result.structuredContent !== undefined
      ? JSON.stringify(result.structuredContent, null, 2)
      : blocks.length > 0
        ? JSON.stringify(blocks)
        : '(空返回)')

  if (text.length > MAX_OUTPUT_CHARS) {
    text = `${text.slice(0, MAX_OUTPUT_CHARS)}\n\n[输出已截断：原始共 ${text.length} 字符]`
  }

  return result.isError ? `[MCP 工具执行错误] ${text}` : text
}

/**
 * 把 McpManager 中所有「已连接」Server 的工具桥接为标准 AgentTool[]：
 * - 给模型看的名字带命名空间 `mcp__<server>__<tool>`，避免重名；
 * - 真正调用时转发给 MCP Server 的仍是原始 `tool.name`；
 * - 快照和工具均已按字典序排序，保护 Prompt Cache 前缀稳定。
 */
export function buildMcpAgentTools(manager: McpManager): AgentTool[] {
  const bridged: AgentTool[] = []

  for (const server of manager.getSnapshots()) {
    if (server.status !== 'connected') continue

    for (const tool of server.tools) {
      const name = `mcp__${safeName(server.name)}__${safeName(tool.name)}`.slice(0, MAX_TOOL_NAME_LEN)
      const schema = tool.inputSchema ?? { type: 'object', properties: {} }

      bridged.push({
        name,
        spec: {
          type: 'function',
          name,
          description: `[MCP:${server.name}] ${tool.description ?? tool.name}`,
          parameters: { type: 'object', properties: {}, ...schema },
          strict: false,
        },
        execute: async (input) => {
          const args = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
          const result = await manager.callTool(server.name, tool.name, args)
          return formatCallToolResult(result)
        },
      })
    }
  }

  return bridged
}
