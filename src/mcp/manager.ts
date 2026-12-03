import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolResult,
} from '@modelcontextprotocol/client'
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from '@modelcontextprotocol/client/stdio'
import { resolveProjectRoot } from '../paths.ts'
import {
  DEFAULT_MCP_TIMEOUT_MS,
  expandServerEnv,
  loadMcpConfig,
} from './config.ts'
import type {
  ConfiguredMcpServer,
  McpConfigIssue,
  McpConnectionStatus,
  McpServerConfig,
  McpServerSnapshot,
  McpToolInfo,
} from './types.ts'

const MAX_LOG_LINES = 50

export type McpManagerSummary = {
  total: number
  enabled: number
  connected: number
  connecting: number
  error: number
  toolCount: number
}

type ActiveTransport = StdioClientTransport | StreamableHTTPClientTransport

type ManagedEntry = {
  configured: ConfiguredMcpServer
  status: McpConnectionStatus
  client: Client | null
  transport: ActiveTransport | null
  tools: McpToolInfo[]
  error?: string
  connectMs?: number
  logs: string[]
}

async function closeActive(client: Client | null, transport: ActiveTransport | null) {
  if (transport instanceof StreamableHTTPClientTransport) {
    await transport.terminateSession().catch(() => {})
  }
  if (client) {
    await client.close().catch(() => {})
  } else if (transport) {
    await transport.close().catch(() => {})
  }
}

/**
 * 进程级 MCP 连接管理器：
 * 持有每个已配置 Server 的内存连接状态、工具缓存和 stderr 日志，
 * 统一负责 stdio / Streamable HTTP 建连、故障隔离、重连与退出清理。
 */
export class McpManager {
  private readonly projectRoot: string
  private readonly clientInfo: { name: string; version: string }
  private readonly entries = new Map<string, ManagedEntry>()
  private readonly listeners = new Set<() => void>()
  private issues: McpConfigIssue[] = []
  private paths: { global: string; project: string }

  constructor(options?: { projectRoot?: string; clientInfo?: { name: string; version: string } }) {
    this.projectRoot = options?.projectRoot ?? resolveProjectRoot()
    this.clientInfo = options?.clientInfo ?? { name: 'coda', version: '1.0.0' }
    this.paths = { global: '', project: '' }
    this.loadEntriesFromDisk()
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshots(): McpServerSnapshot[] {
    return [...this.entries.values()]
      .sort((a, b) => a.configured.name.localeCompare(b.configured.name))
      .map((e) => this.toSnapshot(e))
  }

  getSnapshot(name: string): McpServerSnapshot | undefined {
    const entry = this.entries.get(name)
    return entry ? this.toSnapshot(entry) : undefined
  }

  getConfigIssues(): readonly McpConfigIssue[] {
    return this.issues
  }

  getConfigPaths(): { global: string; project: string } {
    return this.paths
  }

  getSummary(): McpManagerSummary {
    let enabled = 0
    let connected = 0
    let connecting = 0
    let error = 0
    let toolCount = 0
    for (const e of this.entries.values()) {
      if (!e.configured.config.disabled) enabled++
      if (e.status === 'connected') {
        connected++
        toolCount += e.tools.length
      } else if (e.status === 'connecting') {
        connecting++
      } else if (e.status === 'error') {
        error++
      }
    }
    return { total: this.entries.size, enabled, connected, connecting, error, toolCount }
  }

  /** 并发连接所有已启用 Server；单点失败只标记自身 error，不拖累其余 Server */
  async connectAllEnabled(): Promise<void> {
    const names = [...this.entries.values()]
      .filter((e) => !e.configured.config.disabled)
      .map((e) => e.configured.name)
    await Promise.allSettled(names.map((name) => this.connectServer(name)))
  }

  /** 连接或重连单个 Server：展开环境变量 → 建 Transport → 握手 → listTools */
  async connectServer(name: string): Promise<McpServerSnapshot> {
    const entry = this.entries.get(name)
    if (!entry) throw new Error(`未找到 MCP Server "${name}"`)

    await this.disconnectServer(name)
    if (entry.configured.config.disabled) return this.toSnapshot(entry)

    entry.status = 'connecting'
    entry.error = undefined
    this.pushLog(entry, `正在连接 (${entry.configured.config.type})...`)
    this.emit()

    const { config: resolved, missingVars } = expandServerEnv(entry.configured.config, this.projectRoot)
    if (missingVars.length > 0) {
      entry.status = 'error'
      entry.error = `缺少环境变量：${missingVars.join(', ')}`
      this.pushLog(entry, `错误: ${entry.error}`)
      this.emit()
      return this.toSnapshot(entry)
    }

    let client: Client | null = null
    let transport: ActiveTransport | null = null
    const startedAt = Date.now()
    const timeout = resolved.timeoutMs ?? DEFAULT_MCP_TIMEOUT_MS

    try {
      transport = this.createTransport(entry, resolved)
      client = new Client(this.clientInfo)

      // 协议握手（initialize）→ 拉取全部工具（tools/list）
      await client.connect(transport, { timeout })
      const { tools } = await client.listTools(undefined, { timeout })

      entry.client = client
      entry.transport = transport
      entry.tools = tools
        .map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: (t.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>,
        }))
        .sort((a, b) => a.name.localeCompare(b.name))
      entry.status = 'connected'
      entry.connectMs = Date.now() - startedAt
      this.pushLog(entry, `已连接 (${entry.connectMs}ms，发现 ${entry.tools.length} 个工具)`)
      this.emit()
    } catch (err) {
      await closeActive(client, transport)
      entry.status = 'error'
      entry.error = err instanceof Error ? err.message : String(err)
      this.pushLog(entry, `连接失败: ${entry.error}`)
      this.emit()
    }

    return this.toSnapshot(entry)
  }

  async disconnectServer(name: string): Promise<void> {
    const entry = this.entries.get(name)
    if (!entry) return
    const { client, transport } = entry
    entry.client = null
    entry.transport = null
    entry.tools = []
    entry.error = undefined
    entry.connectMs = undefined
    entry.status = entry.configured.config.disabled ? 'disabled' : 'disconnected'
    await closeActive(client, transport)
    this.emit()
  }

  /** 重新读取磁盘 mcp.json：关闭旧连接 → 重建条目 → 连接所有已启用项 */
  async reloadConfig(): Promise<void> {
    await this.closeAll()
    this.loadEntriesFromDisk()
    this.emit()
    await this.connectAllEnabled()
  }

  /** 转发一次 MCP tools/call（供 bridge.ts 调用） */
  async callTool(
    serverName: string,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<CallToolResult> {
    const entry = this.entries.get(serverName)
    if (!entry || entry.status !== 'connected' || !entry.client) {
      throw new Error(`MCP Server "${serverName}" 当前未连接`)
    }
    const timeout = entry.configured.config.timeoutMs ?? DEFAULT_MCP_TIMEOUT_MS
    return entry.client.callTool({ name: toolName, arguments: args }, { timeout })
  }

  async closeAll(): Promise<void> {
    await Promise.allSettled([...this.entries.keys()].map((name) => this.disconnectServer(name)))
  }

  private loadEntriesFromDisk(): void {
    const loaded = loadMcpConfig(this.projectRoot)
    this.issues = loaded.issues
    this.paths = loaded.paths
    this.entries.clear()
    for (const configured of loaded.servers) {
      this.entries.set(configured.name, {
        configured,
        status: configured.config.disabled ? 'disabled' : 'disconnected',
        client: null,
        transport: null,
        tools: [],
        logs: [],
      })
    }
  }

  private createTransport(entry: ManagedEntry, config: McpServerConfig): ActiveTransport {
    if (config.type === 'stdio') {
      // 合并默认环境变量，避免自定义 env 覆盖掉 PATH 导致找不到 npx / node
      const env = config.env
        ? { ...getDefaultEnvironment(), ...config.env }
        : getDefaultEnvironment()

      const transport = new StdioClientTransport({
        command: config.command,
        args: config.args,
        env,
        cwd: config.cwd ?? this.projectRoot,
        // 接管子进程 stderr，避免输出直接冲花 Ink 全屏终端画布
        stderr: 'pipe',
      })

      transport.stderr?.on('data', (chunk: Buffer | string) => {
        for (const line of chunk.toString('utf8').split(/\r?\n/)) {
          const text = line.trim()
          if (text) this.pushLog(entry, `[stderr] ${text}`)
        }
        this.emit()
      })
      return transport
    }

    return new StreamableHTTPClientTransport(
      new URL(config.url),
      config.headers ? { requestInit: { headers: config.headers } } : undefined,
    )
  }

  private pushLog(entry: ManagedEntry, message: string): void {
    const time = new Date().toTimeString().slice(0, 8)
    entry.logs.push(`[${time}] ${message}`)
    if (entry.logs.length > MAX_LOG_LINES) {
      entry.logs.splice(0, entry.logs.length - MAX_LOG_LINES)
    }
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }

  private toSnapshot(entry: ManagedEntry): McpServerSnapshot {
    return {
      name: entry.configured.name,
      scope: entry.configured.scope,
      configPath: entry.configured.configPath,
      config: entry.configured.config,
      status: entry.status,
      tools: [...entry.tools],
      error: entry.error,
      connectMs: entry.connectMs,
      logs: [...entry.logs],
    }
  }
}
