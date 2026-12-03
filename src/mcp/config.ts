import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import {
  getGlobalMcpConfigPath,
  getProjectMcpConfigPath,
  resolveProjectRoot,
} from '../paths.ts'
import type {
  ConfiguredMcpServer,
  McpConfigIssue,
  McpScope,
  McpServerConfig,
} from './types.ts'

export const DEFAULT_MCP_TIMEOUT_MS = 30_000

const ENV_PLACEHOLDER_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g

/** 兼容 Claude Code 的单条 mcpServers 配置结构（支持省略 type 自动推断） */
const rawServerSchema = z.object({
  type: z.enum(['stdio', 'http']).optional(),
  command: z.string().min(1).optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  cwd: z.string().min(1).optional(),
  url: z.string().min(1).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  disabled: z.boolean().optional(),
  timeoutMs: z.number().positive().optional(),
})

function normalizeServer(raw: unknown): { config: McpServerConfig } | { error: string } {
  const parsed = rawServerSchema.safeParse(raw)
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? '配置格式不合法' }
  }
  const v = parsed.data
  const kind = v.type ?? (v.command ? 'stdio' : v.url ? 'http' : null)

  if (kind === 'stdio') {
    if (!v.command) return { error: 'stdio 配置缺少 command' }
    return {
      config: {
        type: 'stdio',
        command: v.command,
        args: v.args,
        env: v.env,
        cwd: v.cwd,
        disabled: v.disabled,
        timeoutMs: v.timeoutMs,
      },
    }
  }
  if (kind === 'http') {
    if (!v.url) return { error: 'http 配置缺少 url' }
    return {
      config: {
        type: 'http',
        url: v.url,
        headers: v.headers,
        disabled: v.disabled,
        timeoutMs: v.timeoutMs,
      },
    }
  }
  return { error: '缺少 command（stdio）或 url（http）' }
}

/** 读取项目根目录 `.env`（仅用于查 `${VAR}`，不修改全局 process.env） */
export function loadProjectDotEnv(projectRoot: string = resolveProjectRoot()): Record<string, string> {
  let rawText: string
  try {
    rawText = readFileSync(join(projectRoot, '.env'), 'utf8')
  } catch {
    return {}
  }

  const vars: Record<string, string> = {}
  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim().replace(/^export\s+/, '')
    let val = line.slice(eq + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    }
    if (key) vars[key] = val
  }
  return vars
}

/**
 * 在建立连接前展开配置里的 `${VAR}` 占位符（终端 process.env 优先于项目 .env）。
 * 返回内存副本与缺失的变量名列表，绝不把展开后的真实密钥写回 mcp.json。
 */
export function expandServerEnv(
  config: McpServerConfig,
  projectRoot: string = resolveProjectRoot(),
): { config: McpServerConfig; missingVars: string[] } {
  const lookup: NodeJS.ProcessEnv = { ...loadProjectDotEnv(projectRoot), ...process.env }
  const missing = new Set<string>()

  const expand = (text: string) =>
    text.replace(ENV_PLACEHOLDER_RE, (_m, name: string) => {
      const val = lookup[name]
      if (val !== undefined && val !== '') return val
      missing.add(name)
      return ''
    })

  const expandMap = (rec?: Record<string, string>) =>
    rec ? Object.fromEntries(Object.entries(rec).map(([k, v]) => [k, expand(v)])) : undefined

  if (config.type === 'stdio') {
    return {
      config: {
        ...config,
        command: expand(config.command),
        args: config.args?.map(expand),
        env: expandMap(config.env),
        cwd: config.cwd ? expand(config.cwd) : undefined,
      },
      missingVars: [...missing],
    }
  }

  return {
    config: {
      ...config,
      url: expand(config.url),
      headers: expandMap(config.headers),
    },
    missingVars: [...missing],
  }
}

function readScopeFile(scope: McpScope, configPath: string) {
  let rawText: string
  try {
    rawText = readFileSync(configPath, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { servers: [] as ConfiguredMcpServer[], issues: [] as McpConfigIssue[] }
    }
    return { servers: [], issues: [{ scope, message: `读取失败：${(err as Error).message}` }] }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (err) {
    return { servers: [], issues: [{ scope, message: `JSON 解析失败：${(err as Error).message}` }] }
  }

  const map = (parsed as { mcpServers?: unknown })?.mcpServers
  if (map === undefined) return { servers: [], issues: [] }
  if (!map || typeof map !== 'object' || Array.isArray(map)) {
    return { servers: [], issues: [{ scope, message: 'mcpServers 必须是对象映射' }] }
  }

  const servers: ConfiguredMcpServer[] = []
  const issues: McpConfigIssue[] = []
  for (const [name, entry] of Object.entries(map)) {
    const res = normalizeServer(entry)
    if ('error' in res) {
      issues.push({ scope, serverName: name, message: res.error })
    } else {
      servers.push({ name, scope, configPath, config: res.config })
    }
  }
  return { servers, issues }
}

/** 加载并合并全局（~/.coda/mcp.json）与项目级（.agents/mcp.json），同名以项目级覆盖全局 */
export function loadMcpConfig(projectRoot: string = resolveProjectRoot()) {
  const globalPath = getGlobalMcpConfigPath()
  const projectPath = getProjectMcpConfigPath(projectRoot)

  const globalRes = readScopeFile('global', globalPath)
  const projectRes = readScopeFile('project', projectPath)

  const merged = new Map<string, ConfiguredMcpServer>()
  for (const s of globalRes.servers) merged.set(s.name, s)
  for (const s of projectRes.servers) merged.set(s.name, s)

  const servers = [...merged.values()].sort((a, b) => a.name.localeCompare(b.name))
  return {
    servers,
    issues: [...globalRes.issues, ...projectRes.issues],
    paths: { global: globalPath, project: projectPath },
  }
}

function getConfigPath(scope: McpScope, projectRoot?: string): string {
  return scope === 'global'
    ? getGlobalMcpConfigPath()
    : getProjectMcpConfigPath(projectRoot ?? resolveProjectRoot())
}

function readJsonDoc(configPath: string): { mcpServers: Record<string, Record<string, unknown>> } {
  try {
    const doc = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>
    const servers = (doc.mcpServers ?? {}) as Record<string, Record<string, unknown>>
    return { ...doc, mcpServers: { ...servers } }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { mcpServers: {} }
    throw err
  }
}

function writeJsonDoc(scope: McpScope, configPath: string, doc: Record<string, unknown>): void {
  mkdirSync(dirname(configPath), { recursive: true, mode: scope === 'global' ? 0o700 : 0o755 })
  writeFileSync(configPath, `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
}

/** 原地切换某条 Server 的启用/禁用状态（保留原文件里的 ${VAR} 占位符） */
export function setMcpServerDisabled(
  scope: McpScope,
  name: string,
  disabled: boolean,
  projectRoot?: string,
): void {
  const configPath = getConfigPath(scope, projectRoot)
  const doc = readJsonDoc(configPath)
  const entry = doc.mcpServers[name]
  if (!entry) throw new Error(`未在 ${configPath} 中找到 "${name}"`)

  if (disabled) {
    entry.disabled = true
  } else {
    delete entry.disabled
  }
  writeJsonDoc(scope, configPath, doc)
}

/** 从对应作用域的 mcp.json 中删除一条 Server 配置 */
export function removeMcpServer(scope: McpScope, name: string, projectRoot?: string): void {
  const configPath = getConfigPath(scope, projectRoot)
  const doc = readJsonDoc(configPath)
  delete doc.mcpServers[name]
  writeJsonDoc(scope, configPath, doc)
}
