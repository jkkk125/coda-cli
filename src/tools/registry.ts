import type { OpenAI } from 'openai'
import { shouldEnableHostedWebSearch } from '../presets.ts'
import { applyPatchTool } from './apply-patch.ts'
import { createDeepseekReadUrlTool, createDeepseekWebSearchTool } from './deepseek.ts'
import { grepFilesTool, listFilesTool, readFileTool } from './file.ts'
import { memoryNoteTool, memoryReadTool, memorySearchTool } from './memory.ts'
import { runShellTool } from './shell.ts'
import { createSubagentTool } from './subagent.ts'
import { currentTimeTool } from './time.ts'
import type { AgentTool } from './types.ts'

export type ToolRegistry = {
  /** 发给模型的全部工具定义 */
  specs: OpenAI.Responses.Tool[]
  /** 按名字查找本地可执行的工具；服务端执行的工具（如 web_search）查不到 */
  get: (name: string) => AgentTool | undefined
}

/** 根据当前模型和 API Key 组装本次可用的工具表：本地工具 + 只读子代理 + MCP 工具 + 按厂商/模型追加的联网工具 */
export function buildToolRegistry(options: {
  client?: OpenAI
  modelName: string
  providerName?: string
  baseUrl?: string
  apiKey: string
  mcpTools: AgentTool[]
}): ToolRegistry {
  const { client, modelName, providerName, baseUrl, apiKey, mcpTools } = options
  const getApiKey = () => apiKey

  // flash 没有服务端联网，用客户端搜索 / 抓取；其余厂商按 presets.ts 能力表决定是否挂 hosted web_search
  const isDeepseekFlash = modelName.startsWith('deepseek-flash')
  const useHostedWebSearch = shouldEnableHostedWebSearch({
    providerName,
    baseUrl,
    modelName,
  })

  // 数组顺序就是发给模型的 tools 顺序，调整顺序会改变请求前缀、影响缓存命中
  const tools: AgentTool[] = [
    currentTimeTool,
    readFileTool,
    listFilesTool,
    grepFilesTool,
    runShellTool,
    applyPatchTool,
    memoryNoteTool,
    memoryReadTool,
    memorySearchTool,
    ...(client ? [createSubagentTool({ client, model: modelName })] : []),
    ...mcpTools,
    ...(isDeepseekFlash
      ? [createDeepseekWebSearchTool(getApiKey), createDeepseekReadUrlTool(getApiKey)]
      : []),
  ]

  // hosted 工具只有定义、没有本地 execute；仅在明确支持的厂商上挂载，避免触发 400
  const hostedSpecs: OpenAI.Responses.Tool[] = useHostedWebSearch
    ? [{ type: 'web_search' }]
    : []

  const byName = new Map<string, AgentTool>()
  for (const tool of tools) {
    if (byName.has(tool.name)) {
      throw new Error(`工具名重复：${tool.name}`)
    }
    byName.set(tool.name, tool)
  }

  return {
    specs: [...tools.map(tool => tool.spec), ...hostedSpecs],
    get: (name) => byName.get(name),
  }
}
