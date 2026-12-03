/** MCP 配置的作用域：全局（~/.coda/mcp.json）或项目级（<projectRoot>/.agents/mcp.json） */
export type McpScope = 'global' | 'project'

/** 本地子进程（stdio）MCP Server 配置 */
export type McpStdioConfig = {
  type: 'stdio'
  command: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  disabled?: boolean
  timeoutMs?: number
}

/** 远程 Streamable HTTP MCP Server 配置 */
export type McpHttpConfig = {
  type: 'http'
  url: string
  headers?: Record<string, string>
  disabled?: boolean
  timeoutMs?: number
}

export type McpServerConfig = McpStdioConfig | McpHttpConfig

/** 从全局或项目 mcp.json 读出的单条配置 */
export type ConfiguredMcpServer = {
  name: string
  scope: McpScope
  configPath: string
  config: McpServerConfig
}

/** 配置文件解析时的非致命告警（单条写错不阻断启动） */
export type McpConfigIssue = {
  scope: McpScope
  serverName?: string
  message: string
}

/** 内存中的连接状态（运行态，不落盘） */
export type McpConnectionStatus =
  | 'disabled'
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'error'

/** MCP Server 暴露的单个工具定义 */
export type McpToolInfo = {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
}

/** 单个 Server 的只读运行态快照（给桥接层与 UI 面板消费） */
export type McpServerSnapshot = {
  name: string
  scope: McpScope
  configPath: string
  config: McpServerConfig
  status: McpConnectionStatus
  tools: McpToolInfo[]
  error?: string
  connectMs?: number
  logs: string[]
}
