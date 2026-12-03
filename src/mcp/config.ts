import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  getGlobalMcpConfigPath,
  getProjectMcpConfigPath,
  resolveProjectRoot,
} from '../paths.ts'
import type {
  ConfiguredMcpServer,
  LoadedMcpConfig,
  McpConfigIssue,
  McpHttpServerConfig,
  McpScope,
  McpServerConfig,
  McpStdioServerConfig,
} from './types.ts'

/** 默认单次 MCP 连接与工具调用超时（毫秒） */
export const DEFAULT_MCP_TIMEOUT_MS = 30_000

const ENV_PLACEHOLDER_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g
const SERVER_NAME_RE = /^[a-zA-Z0-9._-]+$/

type MutableConfigDoc = Record<string, unknown> & {
  mcpServers: Record<string, Record<string, unknown>>
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseStringRecord(
  value: unknown,
  fieldName: string,
): { ok: true; record?: Record<string, string> } | { ok: false; error: string } {
  if (value === undefined) return { ok: true }
  if (!isPlainObject(value)) {
    return { ok: false, error: `${fieldName} 必须是键值对对象` }
  }
  const record: Record<string, string> = {}
  for (const [k, v] of Object.entries(value)) {
    if (typeof v !== 'string') {
      return { ok: false, error: `${fieldName}.${k} 必须是字符串` }
    }
    record[k] = v
  }
  return { ok: true, record: Object.keys(record).length > 0 ? record : undefined }
}

function parseStringArray(
  value: unknown,
  fieldName: string,
): { ok: true; list?: string[] } | { ok: false; error: string } {
  if (value === undefined) return { ok: true }
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    return { ok: false, error: `${fieldName} 必须是字符串数组` }
  }
  return { ok: true, list: value.length > 0 ? [...value] : undefined }
}

function parseTimeoutMs(raw: Record<string, unknown>): { ok: true; timeoutMs?: number } | { ok: false; error: string } {
  if (raw.timeoutMs !== undefined) {
    if (typeof raw.timeoutMs !== 'number' || !Number.isFinite(raw.timeoutMs) || raw.timeoutMs <= 0) {
      return { ok: false, error: 'timeoutMs 必须是大于 0 的数字' }
    }
    return { ok: true, timeoutMs: Math.round(raw.timeoutMs) }
  }
  // 兼容 Codex 配置里按秒配置的 tool_timeout_sec
  if (raw.tool_timeout_sec !== undefined) {
    if (
      typeof raw.tool_timeout_sec !== 'number' ||
      !Number.isFinite(raw.tool_timeout_sec) ||
      raw.tool_timeout_sec <= 0
    ) {
      return { ok: false, error: 'tool_timeout_sec 必须是大于 0 的数字' }
    }
    return { ok: true, timeoutMs: Math.round(raw.tool_timeout_sec * 1000) }
  }
  return { ok: true }
}

/** 校验 MCP Server 名称是否合法（用于配置文件检查与交互面板输入校验） */
export function validateServerName(name: string): string | null {
  const trimmed = name.trim()
  if (!trimmed) return 'Server 名称不能为空'
  if (!SERVER_NAME_RE.test(trimmed)) {
    return 'Server 名称只能包含字母、数字、点（.）、下划线（_）和连字符（-）'
  }
  return null
}

/**
 * 读取项目根目录下的 `.env` 文件（不存在则返回空对象）。
 * 仅用于解析 MCP 配置中的 `${VAR}` 占位符，不污染全局 `process.env`。
 */
export function loadProjectDotEnv(projectRoot: string = resolveProjectRoot()): Record<string, string> {
  const envPath = join(projectRoot, '.env')
  let rawText: string
  try {
    rawText = readFileSync(envPath, 'utf8')
  } catch {
    return {}
  }

  const vars: Record<string, string> = {}
  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue

    const eqIndex = line.indexOf('=')
    if (eqIndex <= 0) continue

    const key = line.slice(0, eqIndex).trim().replace(/^export\s+/, '')
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue

    let val = line.slice(eqIndex + 1).trim()
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1)
    }
    vars[key] = val
  }

  return vars
}

/**
 * 构建 MCP 环境变量只读查询表：当前终端 `process.env` 优先于项目 `.env`。
 */
export function buildMcpEnvLookup(projectRoot?: string): NodeJS.ProcessEnv {
  return {
    ...loadProjectDotEnv(projectRoot),
    ...process.env,
  }
}

/**
 * 展开单个字符串里的 `${VAR}` 占位符（对应查询表里的同名变量）。
 * 注意：仅在内存建立连接时调用，绝不把展开后的真实密钥写回配置文件。
 */
export function expandEnvString(
  input: string,
  env: NodeJS.ProcessEnv = process.env,
): { value: string; missingVars: string[] } {
  const missingSet = new Set<string>()
  const value = input.replace(ENV_PLACEHOLDER_RE, (_match, varName: string) => {
    const resolved = env[varName]
    if (resolved !== undefined && resolved !== '') {
      return resolved
    }
    missingSet.add(varName)
    return ''
  })
  return { value, missingVars: [...missingSet] }
}

/**
 * 对单条 Server 配置的所有可配置字符串字段执行环境变量展开。
 * 返回展开后的配置副本，以及缺失的环境变量名列表（便于连接前给出明确报错）。
 */
export function resolveServerConfigEnv(
  config: McpServerConfig,
  env: NodeJS.ProcessEnv = process.env,
): { config: McpServerConfig; missingVars: string[] } {
  const missingSet = new Set<string>()
  const expand = (text: string): string => {
    const res = expandEnvString(text, env)
    for (const v of res.missingVars) missingSet.add(v)
    return res.value
  }
  const expandRecord = (record?: Record<string, string>): Record<string, string> | undefined => {
    if (!record) return undefined
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(record)) {
      out[k] = expand(v)
    }
    return out
  }

  if (config.type === 'stdio') {
    const resolved: McpStdioServerConfig = {
      ...config,
      command: expand(config.command),
      args: config.args?.map(expand),
      env: expandRecord(config.env),
      cwd: config.cwd !== undefined ? expand(config.cwd) : undefined,
    }
    return { config: resolved, missingVars: [...missingSet] }
  }

  const resolved: McpHttpServerConfig = {
    ...config,
    url: expand(config.url),
    headers: expandRecord(config.headers),
  }
  return { config: resolved, missingVars: [...missingSet] }
}

/**
 * 将 JSON 中单条原始 Server 配置归一化为标准的 McpServerConfig。
 * 兼容 Claude Code（type / command / args / env / url / headers / disabled）
 * 与 Codex 常见字段（enabled / http_headers / tool_timeout_sec）。
 */
export function normalizeServerConfig(
  raw: unknown,
): { ok: true; config: McpServerConfig } | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Server 配置必须是 JSON 对象' }
  }

  let disabled = false
  if (raw.disabled !== undefined) {
    if (typeof raw.disabled !== 'boolean') {
      return { ok: false, error: 'disabled 必须是布尔值' }
    }
    disabled = raw.disabled
  } else if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== 'boolean') {
      return { ok: false, error: 'enabled 必须是布尔值' }
    }
    disabled = !raw.enabled
  }

  const timeout = parseTimeoutMs(raw)
  if (!timeout.ok) return timeout

  const rawType = typeof raw.type === 'string' ? raw.type.trim().toLowerCase() : undefined
  let transport: 'stdio' | 'http'

  if (rawType === 'stdio') {
    transport = 'stdio'
  } else if (rawType === 'http' || rawType === 'streamable-http' || rawType === 'streamablehttp') {
    transport = 'http'
  } else if (rawType === 'sse') {
    return { ok: false, error: '暂不支持旧版 sse 传输，请改用 Streamable HTTP（type: "http"）或 stdio' }
  } else if (rawType !== undefined) {
    return { ok: false, error: `不支持的传输类型：${raw.type}` }
  } else if (typeof raw.command === 'string' && raw.command.trim() !== '') {
    transport = 'stdio'
  } else if (typeof raw.url === 'string' && raw.url.trim() !== '') {
    transport = 'http'
  } else {
    return { ok: false, error: '缺少 command（stdio）或 url（http）字段' }
  }

  if (transport === 'stdio') {
    if (typeof raw.command !== 'string' || raw.command.trim() === '') {
      return { ok: false, error: 'stdio 配置缺少非空字符串字段 command' }
    }
    const args = parseStringArray(raw.args, 'args')
    if (!args.ok) return args
    const env = parseStringRecord(raw.env, 'env')
    if (!env.ok) return env
    if (raw.cwd !== undefined && (typeof raw.cwd !== 'string' || raw.cwd.trim() === '')) {
      return { ok: false, error: 'cwd 必须是非空字符串' }
    }

    const config: McpStdioServerConfig = {
      type: 'stdio',
      command: raw.command.trim(),
      ...(args.list ? { args: args.list } : {}),
      ...(env.record ? { env: env.record } : {}),
      ...(typeof raw.cwd === 'string' ? { cwd: raw.cwd.trim() } : {}),
      ...(disabled ? { disabled: true } : {}),
      ...(timeout.timeoutMs !== undefined ? { timeoutMs: timeout.timeoutMs } : {}),
    }
    return { ok: true, config }
  }

  if (typeof raw.url !== 'string' || raw.url.trim() === '') {
    return { ok: false, error: 'http 配置缺少非空字符串字段 url' }
  }
  const trimmedUrl = raw.url.trim()
  // 未包含环境变量占位符时，先做一次基础 URL 格式校验
  if (!trimmedUrl.includes('${')) {
    try {
      const parsed = new URL(trimmedUrl)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { ok: false, error: `url 仅支持 http/https 协议：${trimmedUrl}` }
      }
    } catch {
      return { ok: false, error: `url 格式非法：${trimmedUrl}` }
    }
  }

  const rawHeaders = raw.headers ?? raw.http_headers
  const headers = parseStringRecord(rawHeaders, 'headers')
  if (!headers.ok) return headers

  const config: McpHttpServerConfig = {
    type: 'http',
    url: trimmedUrl,
    ...(headers.record ? { headers: headers.record } : {}),
    ...(disabled ? { disabled: true } : {}),
    ...(timeout.timeoutMs !== undefined ? { timeoutMs: timeout.timeoutMs } : {}),
  }
  return { ok: true, config }
}

/** 读取单个作用域的 mcp.json；文件不存在视为空配置，单条配置损坏记录为 issue 而不崩溃 */
function readScopeConfigFile(
  scope: McpScope,
  configPath: string,
): { servers: ConfiguredMcpServer[]; issues: McpConfigIssue[] } {
  let rawText: string
  try {
    rawText = readFileSync(configPath, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { servers: [], issues: [] }
    }
    return {
      servers: [],
      issues: [{ scope, configPath, message: `读取配置文件失败：${(err as Error).message}` }],
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (err) {
    return {
      servers: [],
      issues: [{ scope, configPath, message: `JSON 解析失败：${(err as Error).message}` }],
    }
  }

  if (!isPlainObject(parsed)) {
    return {
      servers: [],
      issues: [{ scope, configPath, message: '配置文件根节点必须是 JSON 对象' }],
    }
  }

  if (parsed.mcpServers === undefined) {
    return { servers: [], issues: [] }
  }

  if (!isPlainObject(parsed.mcpServers)) {
    return {
      servers: [],
      issues: [{ scope, configPath, message: 'mcpServers 字段必须是对象映射' }],
    }
  }

  const servers: ConfiguredMcpServer[] = []
  const issues: McpConfigIssue[] = []

  for (const [name, rawEntry] of Object.entries(parsed.mcpServers)) {
    const nameErr = validateServerName(name)
    if (nameErr) {
      issues.push({ scope, configPath, serverName: name, message: nameErr })
      continue
    }

    const normalized = normalizeServerConfig(rawEntry)
    if (!normalized.ok) {
      issues.push({ scope, configPath, serverName: name, message: normalized.error })
      continue
    }

    servers.push({
      name,
      scope,
      configPath,
      config: normalized.config,
    })
  }

  return { servers, issues }
}

/** 获取指定作用域对应的 mcp.json 绝对路径 */
export function getMcpConfigPath(scope: McpScope, projectRoot?: string): string {
  return scope === 'global'
    ? getGlobalMcpConfigPath()
    : getProjectMcpConfigPath(projectRoot ?? resolveProjectRoot())
}

/**
 * 加载并合并全局与项目级 MCP 配置。
 * 合并规则：同名 Server 以项目级（.agents/mcp.json）覆盖全局（~/.coda/mcp.json），
 * 最终按名称字典序排序，保证工具表前缀与面板顺序稳定。
 */
export function loadMcpConfig(options?: { projectRoot?: string }): LoadedMcpConfig {
  const projectRoot = options?.projectRoot ?? resolveProjectRoot()
  const globalPath = getGlobalMcpConfigPath()
  const projectPath = getProjectMcpConfigPath(projectRoot)

  const globalRes = readScopeConfigFile('global', globalPath)
  const projectRes = readScopeConfigFile('project', projectPath)

  const merged = new Map<string, ConfiguredMcpServer>()
  for (const server of globalRes.servers) {
    merged.set(server.name, server)
  }
  for (const server of projectRes.servers) {
    const hasGlobal = merged.has(server.name)
    merged.set(server.name, hasGlobal ? { ...server, overridesGlobal: true } : server)
  }

  const servers = [...merged.values()].sort((a, b) => a.name.localeCompare(b.name))
  return {
    servers,
    issues: [...globalRes.issues, ...projectRes.issues],
    paths: {
      global: globalPath,
      project: projectPath,
    },
  }
}

/** 将归一化配置转为简洁、兼容 CC 生态的 JSON 条目 */
function toRawServerEntry(config: McpServerConfig): Record<string, unknown> {
  if (config.type === 'stdio') {
    return {
      command: config.command,
      ...(config.args && config.args.length > 0 ? { args: config.args } : {}),
      ...(config.env && Object.keys(config.env).length > 0 ? { env: config.env } : {}),
      ...(config.cwd ? { cwd: config.cwd } : {}),
      ...(config.disabled ? { disabled: true } : {}),
      ...(config.timeoutMs !== undefined ? { timeoutMs: config.timeoutMs } : {}),
    }
  }

  return {
    type: 'http',
    url: config.url,
    ...(config.headers && Object.keys(config.headers).length > 0 ? { headers: config.headers } : {}),
    ...(config.disabled ? { disabled: true } : {}),
    ...(config.timeoutMs !== undefined ? { timeoutMs: config.timeoutMs } : {}),
  }
}

/** 读取待修改的 JSON 文档；若文件已存在但损坏则直接抛错，避免覆写用户手改到一半的文件 */
function readMutableConfigDoc(configPath: string): MutableConfigDoc {
  let rawText: string
  try {
    rawText = readFileSync(configPath, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { mcpServers: {} }
    }
    throw err
  }

  const parsed: unknown = JSON.parse(rawText)
  if (!isPlainObject(parsed)) {
    throw new Error(`配置文件 ${configPath} 根节点不是 JSON 对象`)
  }
  if (parsed.mcpServers !== undefined && !isPlainObject(parsed.mcpServers)) {
    throw new Error(`配置文件 ${configPath} 的 mcpServers 字段不是对象`)
  }

  const existingServers = isPlainObject(parsed.mcpServers) ? parsed.mcpServers : {}
  const clonedServers: Record<string, Record<string, unknown>> = {}
  for (const [k, v] of Object.entries(existingServers)) {
    clonedServers[k] = isPlainObject(v) ? { ...v } : (v as Record<string, unknown>)
  }

  return {
    ...parsed,
    mcpServers: clonedServers,
  }
}

/** 原子写入 JSON 配置文件（先写同目录临时文件再 rename，防止中断导致半截文件） */
function writeMutableConfigDoc(scope: McpScope, configPath: string, doc: MutableConfigDoc): void {
  const dir = dirname(configPath)
  mkdirSync(dir, { recursive: true, mode: scope === 'global' ? 0o700 : 0o755 })

  const content = `${JSON.stringify(doc, null, 2)}\n`
  const tmpPath = `${configPath}.${randomUUID()}.tmp`
  writeFileSync(tmpPath, content, {
    encoding: 'utf8',
    mode: scope === 'global' ? 0o600 : 0o644,
  })
  renameSync(tmpPath, configPath)
}

/** 新增或更新指定作用域下的一条 MCP Server 配置 */
export function upsertMcpServer(
  scope: McpScope,
  name: string,
  config: McpServerConfig,
  options?: { projectRoot?: string },
): string {
  const trimmedName = name.trim()
  const nameErr = validateServerName(trimmedName)
  if (nameErr) throw new Error(nameErr)

  const check = normalizeServerConfig(toRawServerEntry(config))
  if (!check.ok) throw new Error(check.error)

  const configPath = getMcpConfigPath(scope, options?.projectRoot)
  const doc = readMutableConfigDoc(configPath)
  doc.mcpServers[trimmedName] = toRawServerEntry(check.config)
  writeMutableConfigDoc(scope, configPath, doc)
  return configPath
}

/** 从指定作用域的 mcp.json 中删除一条 MCP Server 配置 */
export function removeMcpServer(
  scope: McpScope,
  name: string,
  options?: { projectRoot?: string },
): boolean {
  const configPath = getMcpConfigPath(scope, options?.projectRoot)
  const doc = readMutableConfigDoc(configPath)
  if (!(name in doc.mcpServers)) {
    return false
  }
  delete doc.mcpServers[name]
  writeMutableConfigDoc(scope, configPath, doc)
  return true
}

/**
 * 原地切换指定作用域下某条 Server 的启用/禁用状态。
 * 只修改 disabled 字段（并清理旧的 enabled 别名），保留用户原有的 ${ENV_VAR} 占位符与其他字段。
 */
export function setMcpServerDisabled(
  scope: McpScope,
  name: string,
  disabled: boolean,
  options?: { projectRoot?: string },
): string {
  const configPath = getMcpConfigPath(scope, options?.projectRoot)
  const doc = readMutableConfigDoc(configPath)
  const entry = doc.mcpServers[name]
  if (!isPlainObject(entry)) {
    throw new Error(`在 ${configPath} 中未找到 MCP Server "${name}"`)
  }

  delete entry.enabled
  if (disabled) {
    entry.disabled = true
  } else {
    delete entry.disabled
  }

  writeMutableConfigDoc(scope, configPath, doc)
  return configPath
}
