/** MCP 配置的作用域：全局（~/.coda/mcp.json）或项目级（<projectRoot>/.agents/mcp.json） */
export type McpScope = 'global' | 'project'

/** 支持的 MCP 传输协议类型 */
export type McpTransportType = 'stdio' | 'http'

/** 本地子进程（stdio）MCP Server 配置 */
export type McpStdioServerConfig = {
  type: 'stdio'
  command: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  disabled?: boolean
  timeoutMs?: number
}

/** 远程 Streamable HTTP MCP Server 配置 */
export type McpHttpServerConfig = {
  type: 'http'
  url: string
  headers?: Record<string, string>
  disabled?: boolean
  timeoutMs?: number
}

/** 归一化后的单条 MCP Server 持久化配置 */
export type McpServerConfig = McpStdioServerConfig | McpHttpServerConfig

/** 经过双层（global + project）加载与合并后的配置项 */
export type ConfiguredMcpServer = {
  name: string
  scope: McpScope
  configPath: string
  config: McpServerConfig
  /** 项目级与全局同名时为 true，便于面板提示“已覆盖全局同名配置” */
  overridesGlobal?: boolean
}

/** 读取或校验 MCP 配置文件时收集的非致命问题（单条损坏不阻断其余配置） */
export type McpConfigIssue = {
  scope: McpScope
  configPath: string
  serverName?: string
  message: string
}

/** loadMcpConfig() 的完整返回结果 */
export type LoadedMcpConfig = {
  servers: ConfiguredMcpServer[]
  issues: McpConfigIssue[]
  paths: {
    global: string
    project: string
  }
}

/** MCP Server 在内存中的连接状态机（运行态，不落盘） */
export type McpConnectionStatus =
  | 'disabled'
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'error'

/** MCP Server 暴露的单个工具元信息（发现阶段缓存） */
export type McpToolInfo = {
  /** MCP Server 原始工具名（调用 callTool 时使用） */
  name: string
  description?: string
  inputSchema: Record<string, unknown>
}

/** 单个 MCP Server 的只读运行态快照（供桥接层和 TUI 面板消费） */
export type McpServerSnapshot = {
  name: string
  scope: McpScope
  configPath: string
  config: McpServerConfig
  overridesGlobal?: boolean
  status: McpConnectionStatus
  tools: McpToolInfo[]
  error?: string
  connectMs?: number
  serverInfo?: {
    name: string
    version?: string
  }
  /** stdio 的 stderr 输出及关键连接日志（环形缓冲） */
  logs: string[]
}
