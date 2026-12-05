import { randomBytes } from 'node:crypto'
import pfs from 'node:fs/promises'
import path from 'node:path'
import { getScopeMemoryDir, resolveProjectRoot } from '../paths.ts'
import { dotProduct, embedTexts, getEmbeddingConfig } from './embedding.ts'
import { readScopeStats, removeEntryStat, type ScopeAccessStats } from './stats.ts'
import {
  MEMORY_BUCKETS,
  MEMORY_SCOPES,
  MEMORY_TYPES,
  type AppendInboxNoteInput,
  type MemoryBucket,
  type MemoryListing,
  type MemoryRecord,
  type MemoryRecordSummary,
  type MemoryScope,
  type MemorySearchMatch,
  type MemorySearchResult,
  type MemoryType,
  type VectorSyncStats,
  type WriteMemoryEntryInput,
} from './types.ts'
import { getRecordVectorKey, syncScopeVectors } from './vectorIndex.ts'

const MEMORY_DIR_MODE = 0o700
const MEMORY_FILE_MODE = 0o600
const MAX_SLUG_CHARS = 32
const MAX_ENTRY_SLUG_CHARS = 48

/**
 * 热层索引硬预算（每个作用域独立封顶）：
 * 防止长期使用后 instructions 无限膨胀导致 token 暴涨与注意力稀释；
 * 超出上限的较冷记忆自动沉入冷层，由 memory_search 按需检索。
 */
export const MAX_PROMPT_ENTRIES_PER_SCOPE = 20
export const MAX_PROMPT_INBOX_PER_SCOPE = 5

/** 把 frontmatter 里的单行字段值洗掉换行，防止模型传入多行标题撑坏 YAML 头 */
function sanitizeSingleLine(value: string): string {
  return value.replace(/\r?\n+/g, ' ').trim()
}

/**
 * 格式化 UTC 时间戳为文件名友好前缀：YYYYMMDD-HHmmss-SSS。
 * 让 inbox 文件按文件名字典序排序就天然等价于时间先后顺序，方便后续整理器判断新旧覆盖。
 */
function formatFileTimestamp(date: Date): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, '0')
  return [
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`,
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`,
    pad(date.getUTCMilliseconds(), 3),
  ].join('-')
}

/**
 * 从标题或建议文件名生成可读且跨平台安全的 slug（保留中文、字母、数字，去掉路径分隔符和非法符号）。
 * 人类 ls 查看目录时能直接看懂每条记忆的主题。
 */
function slugifyName(raw: string, maxChars: number, fallback: string): string {
  const cleaned = sanitizeSingleLine(raw)
    .replace(/\.md$/i, '')
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, maxChars)
    .replace(/[-.]+$/g, '')
  return cleaned || fallback
}

/** 把整理器建议的 create 文件名/slug 归一化为安全的 `<slug>.md` */
export function slugifyEntryFileName(rawName: string, fallbackTitle = 'memory'): string {
  const base = slugifyName(rawName, MAX_ENTRY_SLUG_CHARS, '')
    || slugifyName(fallbackTitle, MAX_ENTRY_SLUG_CHARS, 'memory')
  return `${base}.md`
}

/** 校验文件名只指向当前桶内的单个 .md 文件，防止 ../ 等路径穿越 */
export function assertSafeFileName(file: string): string {
  const trimmed = file.trim()
  if (
    !trimmed
    || trimmed.includes('/')
    || trimmed.includes('\\')
    || trimmed.includes('..')
    || !trimmed.endsWith('.md')
  ) {
    throw new Error(`非法记忆文件名：${file}（必须是单个 .md 文件名，不能包含路径分隔符）`)
  }
  return trimmed
}

/**
 * 原子写入：先写同目录临时文件，再用 rename 替换目标路径。
 * 这样并发扫目录时，永远不会读到写了一半的残缺 Markdown 文件。
 */
async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  const tmpPath = `${filePath}.${randomBytes(4).toString('hex')}.tmp`
  await pfs.writeFile(tmpPath, content, { encoding: 'utf8', mode: MEMORY_FILE_MODE })
  try {
    await pfs.rename(tmpPath, filePath)
  } catch (error) {
    await pfs.unlink(tmpPath).catch(() => { })
    throw error
  }
}

/**
 * 解析极简 YAML frontmatter（与 src/skills.ts 同风格）：
 * 只按每行第一个冒号切分，避免值里面包含冒号（如 ISO 时间戳、URL）时被截断。
 */
function parseFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (!match) {
    return { meta: {}, body: raw.trim() }
  }

  const meta: Record<string, string> = {}
  for (const line of match[1].split(/\r?\n/)) {
    const colonIdx = line.indexOf(':')
    if (colonIdx <= 0) continue
    const key = line.slice(0, colonIdx).trim()
    const val = line.slice(colonIdx + 1).trim()
    if (key) meta[key] = val
  }

  const body = raw.slice(match[0].length).trim()
  return { meta, body }
}

/** 校验并归一化 type 字段；人工手动编辑漏写时优雅回退，不让加载崩溃 */
function normalizeMemoryType(rawType: string | undefined, scope: MemoryScope): MemoryType {
  if (rawType && (MEMORY_TYPES as readonly string[]).includes(rawType)) {
    return rawType as MemoryType
  }
  return scope === 'global' ? 'user' : 'project'
}

/**
 * 确保指定作用域的 inbox/、entries/、archive/ 目录存在（收紧权限 0o700）。
 * 项目作用域额外写一个 .project-root 标记文件，方便人工查看 ~/.coda/memory/projects/ 时知道对应哪个仓库。
 */
async function ensureScopeDirs(scope: MemoryScope, projectRoot: string): Promise<string> {
  const scopeDir = getScopeMemoryDir(scope, projectRoot)
  await pfs.mkdir(path.join(scopeDir, 'inbox'), { recursive: true, mode: MEMORY_DIR_MODE })
  await pfs.mkdir(path.join(scopeDir, 'entries'), { recursive: true, mode: MEMORY_DIR_MODE })
  await pfs.mkdir(path.join(scopeDir, 'archive'), { recursive: true, mode: MEMORY_DIR_MODE })

  if (scope === 'project') {
    const markerPath = path.join(scopeDir, '.project-root')
    // 只在不存在时写入，避免每次写入都重复覆盖
    await pfs.writeFile(markerPath, `${projectRoot}\n`, {
      encoding: 'utf8',
      mode: MEMORY_FILE_MODE,
      flag: 'wx',
    }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error
    })
  }

  return scopeDir
}

/** 读取某个桶（entries 或 inbox）下的全部完整记录（含正文），供摘要列表、整理器与检索共用 */
export async function listBucketRecords(
  scope: MemoryScope,
  bucket: MemoryBucket,
  projectRoot: string = resolveProjectRoot(),
): Promise<MemoryRecord[]> {
  const scopeDir = getScopeMemoryDir(scope, projectRoot)
  const bucketDir = path.join(scopeDir, bucket)
  const dirEntries = await pfs.readdir(bucketDir, { withFileTypes: true }).catch(() => [])
  const mdFiles = dirEntries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => entry.name)
    .sort()

  const records = await Promise.all(
    mdFiles.map(async (file): Promise<MemoryRecord | null> => {
      const fullPath = path.join(bucketDir, file)
      const raw = await pfs.readFile(fullPath, 'utf8').catch(() => null)
      if (raw === null) return null

      const { meta, body } = parseFrontmatter(raw)
      return {
        scope,
        bucket,
        file,
        path: fullPath,
        type: normalizeMemoryType(meta.type, scope),
        title: meta.title || file.replace(/\.md$/, ''),
        description: meta.description || undefined,
        timestamp: meta.updated_at || meta.created_at || '',
        createdAt: meta.created_at || undefined,
        content: body,
        raw,
      }
    }),
  )

  return records.filter((item): item is MemoryRecord => item !== null)
}

/** 去掉完整正文，转成轻量摘要（entries 顺带合并 .stats.json 里的访问热度） */
function toSummary(record: MemoryRecord, stats?: ScopeAccessStats): MemoryRecordSummary {
  const stat = record.bucket === 'entries' ? stats?.[record.file] : undefined
  return {
    scope: record.scope,
    bucket: record.bucket,
    file: record.file,
    path: record.path,
    type: record.type,
    title: record.title,
    description: record.description,
    timestamp: record.timestamp,
    ...(stat ? { readCount: stat.readCount, lastReadAt: stat.lastReadAt } : {}),
  }
}

/** 统计已归档的历史 inbox 笔记数量，供 /memory 观测展示 */
async function countArchivedNotes(scope: MemoryScope, projectRoot: string): Promise<number> {
  const archiveDir = path.join(getScopeMemoryDir(scope, projectRoot), 'archive')
  const entries = await pfs.readdir(archiveDir, { withFileTypes: true }).catch(() => [])
  return entries.filter((entry) => entry.isFile() && entry.name.endsWith('.md')).length
}

/**
 * 在线通道写入入口：往对应作用域的 inbox/ 追加一条明文 Markdown 碎片笔记。
 * 只追加新文件、绝不改写旧文件或 entries/，保证在线写入快且与后台整理无写冲突。
 */
export async function appendInboxNote(input: AppendInboxNoteInput): Promise<MemoryRecordSummary> {
  if (!(MEMORY_SCOPES as readonly string[]).includes(input.scope)) {
    throw new Error(`非法 scope：${input.scope}`)
  }
  if (!(MEMORY_TYPES as readonly string[]).includes(input.type)) {
    throw new Error(`非法 type：${input.type}`)
  }

  const title = sanitizeSingleLine(input.title)
  const content = input.content.trim()
  if (!title) throw new Error('标题 title 不能为空')
  if (!content) throw new Error('正文 content 不能为空')

  const projectRoot = input.projectRoot ?? resolveProjectRoot()
  const scopeDir = await ensureScopeDirs(input.scope, projectRoot)

  const now = new Date()
  const createdAt = now.toISOString()
  // 时间戳 + 4 位随机 hex，防止同一毫秒内模型连续调两次 memory_note 撞文件名
  const suffix = randomBytes(2).toString('hex')
  const file = assertSafeFileName(
    `${formatFileTimestamp(now)}-${suffix}-${slugifyName(title, MAX_SLUG_CHARS, 'note')}.md`,
  )
  const fullPath = path.join(scopeDir, 'inbox', file)

  const markdown = [
    '---',
    `scope: ${input.scope}`,
    `type: ${input.type}`,
    `title: ${title}`,
    `created_at: ${createdAt}`,
    '---',
    '',
    content,
    '',
  ].join('\n')

  await atomicWriteFile(fullPath, markdown)

  return {
    scope: input.scope,
    bucket: 'inbox',
    file,
    path: fullPath,
    type: input.type,
    title,
    timestamp: createdAt,
  }
}

/**
 * 整理器写入入口：原子创建或更新一条正式长期记忆（entries/<file>）。
 * update 场景会保留原文件的 created_at，只推进 updated_at。
 */
export async function writeMemoryEntry(input: WriteMemoryEntryInput): Promise<MemoryRecordSummary> {
  if (!(MEMORY_SCOPES as readonly string[]).includes(input.scope)) {
    throw new Error(`非法 scope：${input.scope}`)
  }
  if (!(MEMORY_TYPES as readonly string[]).includes(input.type)) {
    throw new Error(`非法 type：${input.type}`)
  }

  const safeFile = assertSafeFileName(input.file)
  const title = sanitizeSingleLine(input.title)
  const description = sanitizeSingleLine(input.description)
  const content = input.content.trim()
  if (!title) throw new Error('正式记忆 title 不能为空')
  if (!content) throw new Error('正式记忆 content 不能为空')

  const projectRoot = input.projectRoot ?? resolveProjectRoot()
  const scopeDir = await ensureScopeDirs(input.scope, projectRoot)
  const fullPath = path.join(scopeDir, 'entries', safeFile)

  const nowIso = new Date().toISOString()
  const createdAt = input.createdAt?.trim() || nowIso

  const lines = [
    '---',
    `scope: ${input.scope}`,
    `type: ${input.type}`,
    `title: ${title}`,
    ...(description ? [`description: ${description}`] : []),
    `created_at: ${createdAt}`,
    `updated_at: ${nowIso}`,
    '---',
    '',
    content,
    '',
  ]

  await atomicWriteFile(fullPath, lines.join('\n'))

  return {
    scope: input.scope,
    bucket: 'entries',
    file: safeFile,
    path: fullPath,
    type: input.type,
    title,
    description: description || undefined,
    timestamp: nowIso,
  }
}

/** 删除指定作用域和桶（entries 或 inbox）下的一条记忆；删除 entries 时同步清理 .stats.json */
export async function deleteMemoryRecord(params: {
  scope: MemoryScope
  bucket: MemoryBucket
  file: string
  projectRoot?: string
}): Promise<boolean> {
  const safeFile = assertSafeFileName(params.file)
  const projectRoot = params.projectRoot ?? resolveProjectRoot()
  const fullPath = path.join(getScopeMemoryDir(params.scope, projectRoot), params.bucket, safeFile)
  try {
    await pfs.unlink(fullPath)
    if (params.bucket === 'entries') {
      await removeEntryStat(params.scope, safeFile, projectRoot).catch(() => { })
    }
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/** 整理器删除入口：安全删除 entries/ 下指定的过时或已被合并的正式记忆 */
export async function deleteMemoryEntry(params: {
  scope: MemoryScope
  file: string
  projectRoot?: string
}): Promise<boolean> {
  return deleteMemoryRecord({
    scope: params.scope,
    bucket: 'entries',
    file: params.file,
    projectRoot: params.projectRoot,
  })
}

/**
 * 归档本次整理已消费的 inbox 文件（inbox/<file> → archive/<file>）。
 * 关键点：只移动本次快照里的明确文件列表，绝不清空整个 inbox/ 目录，
 * 避免整理期间前台并发写入的新 note 被误删；同时保留原文供人工审计回溯。
 */
export async function archiveInboxFiles(
  scope: MemoryScope,
  files: string[],
  projectRoot: string = resolveProjectRoot(),
): Promise<string[]> {
  if (files.length === 0) return []
  const scopeDir = await ensureScopeDirs(scope, projectRoot)
  const archived: string[] = []

  for (const file of files) {
    const safeFile = assertSafeFileName(file)
    const src = path.join(scopeDir, 'inbox', safeFile)
    const dst = path.join(scopeDir, 'archive', safeFile)
    try {
      await pfs.rename(src, dst)
      archived.push(safeFile)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }

  return archived
}

/** 列出当前生效的 global + project 全部记忆摘要（按 entries / inbox 分组，并附带访问热度） */
export async function listMemories(projectRoot: string = resolveProjectRoot()): Promise<MemoryListing> {
  const globalDir = getScopeMemoryDir('global', projectRoot)
  const projectDir = getScopeMemoryDir('project', projectRoot)

  const [
    globalEntries,
    globalInbox,
    globalArchivedCount,
    globalStats,
    projectEntries,
    projectInbox,
    projectArchivedCount,
    projectStats,
  ] = await Promise.all([
    listBucketRecords('global', 'entries', projectRoot),
    listBucketRecords('global', 'inbox', projectRoot),
    countArchivedNotes('global', projectRoot),
    readScopeStats('global', projectRoot),
    listBucketRecords('project', 'entries', projectRoot),
    listBucketRecords('project', 'inbox', projectRoot),
    countArchivedNotes('project', projectRoot),
    readScopeStats('project', projectRoot),
  ])

  return {
    projectRoot,
    globalDir,
    projectDir,
    global: {
      entries: globalEntries.map((r) => toSummary(r, globalStats)),
      inbox: globalInbox.map((r) => toSummary(r)),
      archivedCount: globalArchivedCount,
    },
    project: {
      entries: projectEntries.map((r) => toSummary(r, projectStats)),
      inbox: projectInbox.map((r) => toSummary(r)),
      archivedCount: projectArchivedCount,
    },
  }
}

/** 读取单条记忆的完整 Markdown 内容；文件不存在时返回 null */
export async function readMemory(params: {
  scope: MemoryScope
  bucket: MemoryBucket
  file: string
  projectRoot?: string
}): Promise<MemoryRecord | null> {
  const safeFile = assertSafeFileName(params.file)
  const projectRoot = params.projectRoot ?? resolveProjectRoot()
  const scopeDir = getScopeMemoryDir(params.scope, projectRoot)
  const fullPath = path.join(scopeDir, params.bucket, safeFile)

  const raw = await pfs.readFile(fullPath, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (raw === null) return null

  const { meta, body } = parseFrontmatter(raw)
  return {
    scope: params.scope,
    bucket: params.bucket,
    file: safeFile,
    path: fullPath,
    type: normalizeMemoryType(meta.type, params.scope),
    title: meta.title || safeFile.replace(/\.md$/, ''),
    description: meta.description || undefined,
    timestamp: meta.updated_at || meta.created_at || '',
    createdAt: meta.created_at || undefined,
    content: body,
    raw,
  }
}

/** 读取已归档到 archive/ 的历史 inbox 原始 Markdown；文件不存在时返回 null */
export async function readArchivedNote(params: {
  scope: MemoryScope
  file: string
  projectRoot?: string
}): Promise<string | null> {
  const safeFile = assertSafeFileName(params.file)
  const projectRoot = params.projectRoot ?? resolveProjectRoot()
  const fullPath = path.join(getScopeMemoryDir(params.scope, projectRoot), 'archive', safeFile)
  return pfs.readFile(fullPath, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
}

/**
 * B + C 混合排序（决定哪些正式记忆留在热层 instructions，哪些沉入冷层）：
 * - B（类型优先级保底）：feedback（行为红线）与 user（长期偏好）属于 tier 0，
 *   优先占热层名额，防止重要底线被大量 project / reference 挤出；
 * - C（最近活跃度 LRU）：同 tier 内统一按 `max(lastReadAt, updated_at)` 降序，
 *   这样刚写入的新记忆不会被半年前只读过一次的僵尸记忆挤进冷层（避免冷启动死循环），
 *   同时刚被 memory_read 读过的老记忆也能立刻复活浮回热层；同活跃时间再比 readCount。
 */
function parseIsoMs(iso: string | undefined): number {
  if (!iso) return 0
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : 0
}

function getPromptPriorityTier(type: MemoryType): number {
  return type === 'feedback' || type === 'user' ? 0 : 1
}

export function rankEntriesForPrompt(entries: MemoryRecordSummary[]): MemoryRecordSummary[] {
  return [...entries].sort((a, b) => {
    // 1. B 策略：高优先级类型保底（feedback / user > project / reference）
    const tierDiff = getPromptPriorityTier(a.type) - getPromptPriorityTier(b.type)
    if (tierDiff !== 0) return tierDiff

    // 2. C 策略：同层内按最近活跃时间 max(lastReadAt, updated_at) 降序
    const aActiveMs = Math.max(parseIsoMs(a.lastReadAt), parseIsoMs(a.timestamp))
    const bActiveMs = Math.max(parseIsoMs(b.lastReadAt), parseIsoMs(b.timestamp))
    if (aActiveMs !== bActiveMs) return bActiveMs - aActiveMs

    // 3. 活跃时间相同时比读取次数，最后按文件名稳定兜底
    const aCount = a.readCount ?? 0
    const bCount = b.readCount ?? 0
    if (aCount !== bCount) return bCount - aCount

    return a.file.localeCompare(b.file)
  })
}

/**
 * 生成注入系统提示（instructions）的精简热层记忆索引：
 * - 单行格式压缩为 `<scope>/<bucket>/<file>`，比原先省约 30% 样板 token；
 * - entries 走 B+C 混合排序并受硬预算封顶；inbox 只保留最近 N 条（读己之写）；
 * - 若有条目超出预算沉入冷层，在段落末尾明示数量并引导模型按需调用 memory_search。
 */
export async function formatMemoryIndexForPrompt(
  projectRoot: string = resolveProjectRoot(),
  options: { maxEntriesPerScope?: number; maxInboxPerScope?: number } = {},
): Promise<string> {
  const maxEntries = options.maxEntriesPerScope ?? MAX_PROMPT_ENTRIES_PER_SCOPE
  const maxInbox = options.maxInboxPerScope ?? MAX_PROMPT_INBOX_PER_SCOPE
  const listing = await listMemories(projectRoot)

  const formatLine = (item: MemoryRecordSummary) => {
    const tag = item.bucket === 'inbox' ? '[待整理]' : ''
    const desc = item.description ? ` — ${item.description}` : ''
    return `- ${tag}[${item.type}] ${item.title}${desc} → ${item.scope}/${item.bucket}/${item.file}`
  }

  const buildScopeSection = (
    heading: string,
    entries: MemoryRecordSummary[],
    inbox: MemoryRecordSummary[],
  ): string[] => {
    // entries B+C混合排序
    const rankedEntries = rankEntriesForPrompt(entries) // 对 project或者global的entries进行排序
    const hotEntries = rankedEntries.slice(0, maxEntries)
    const coldEntriesCount = Math.max(0, rankedEntries.length - hotEntries.length)

    // inbox 按时间升序排列，取最近 maxInbox 条保证刚写的笔记立即可见
    const hotInbox = maxInbox > 0 ? inbox.slice(-maxInbox) : []
    const hiddenInboxCount = Math.max(0, inbox.length - hotInbox.length)

    const items = [...hotEntries, ...hotInbox]
    if (items.length === 0 && coldEntriesCount === 0 && hiddenInboxCount === 0) {
      return []
    }

    const lines = [heading, ...items.map(formatLine)]
    const hiddenTotal = coldEntriesCount + hiddenInboxCount
    if (hiddenTotal > 0) {
      lines.push(`（另有 ${hiddenTotal} 条较冷记忆未在此列出，需要时请调用 memory_search 按关键词检索）`)
    }
    return lines
  }

  const sections = [
    ...buildScopeSection('### 全局记忆 (global)', listing.global.entries, listing.global.inbox),
    ...buildScopeSection('### 当前项目记忆 (project)', listing.project.entries, listing.project.inbox),
  ]

  return sections.join('\n')
}

/** 从正文里截取命中的简短预览片段（约 120 字符），避免搜索结果返回整篇长文撑爆上下文 */
function extractMatchSnippet(content: string, tokens: string[], maxChars = 120): string {
  const singleLine = content.replace(/\s+/g, ' ').trim()
  if (!singleLine) return ''

  const lower = singleLine.toLowerCase()
  let firstIdx = -1
  for (const token of tokens) {
    const idx = lower.indexOf(token)
    if (idx !== -1 && (firstIdx === -1 || idx < firstIdx)) {
      firstIdx = idx
    }
  }

  if (firstIdx === -1 || singleLine.length <= maxChars) {
    return singleLine.length > maxChars ? `${singleLine.slice(0, maxChars)}…` : singleLine
  }

  const start = Math.max(0, firstIdx - Math.floor(maxChars / 3))
  const end = Math.min(singleLine.length, start + maxChars)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < singleLine.length ? '…' : ''
  return `${prefix}${singleLine.slice(start, end)}${suffix}`
}

/** RRF（倒数排名融合）平滑常数，论文经典默认值为 60 */
const RRF_K = 60
/** Dense 向量余弦相似度最低阈值，低于该值不计入向量召回（防止无关查询强行凑满 Top-K） */
export const DEFAULT_MIN_VECTOR_SCORE = 0.4

/**
 * 轻量中英文混合分词：
 * - 英文/数字/标识符（如 drizzle-kit、0o700、CODA_HOME）保持完整 token；
 * - 长度 >= 3 的连续中文串同时拆出 2 字 bigram（如 "数据库迁移" → 整词 + 数据/据库/库迁/迁移），
 *   解决无空格中文查询整句 includes 命不中的问题。
 */
export function tokenizeQuery(query: string): string[] {
  const lower = query.trim().toLowerCase()
  if (!lower) return []

  const tokens = new Set<string>()
  const segments = lower.match(/[a-z0-9_./-]+|[\u4e00-\u9fff]+/g) ?? []

  for (const seg of segments) {
    if (/^[\u4e00-\u9fff]+$/.test(seg)) {
      tokens.add(seg)
      if (seg.length >= 3) {
        for (let i = 0; i <= seg.length - 2; i += 1) {
          tokens.add(seg.slice(i, i + 2))
        }
      }
    } else {
      tokens.add(seg)
    }
  }

  return Array.from(tokens)
}

/** Sparse 词法路：按字段权重（title > description > file > content）与命中词数打分 */
function scoreRecordKeyword(record: MemoryRecord, tokens: string[]): number {
  if (tokens.length === 0) return 0

  const titleLower = record.title.toLowerCase()
  const descLower = (record.description ?? '').toLowerCase()
  const fileLower = record.file.toLowerCase()
  const contentLower = record.content.toLowerCase()

  let score = 0
  let matchedTokens = 0
  for (const token of tokens) {
    let tokenHit = false
    if (titleLower.includes(token)) {
      score += 5
      tokenHit = true
    }
    if (descLower.includes(token)) {
      score += 3
      tokenHit = true
    }
    if (fileLower.includes(token)) {
      score += 2
      tokenHit = true
    }
    if (contentLower.includes(token)) {
      score += 1
      tokenHit = true
    }
    if (tokenHit) matchedTokens += 1
  }

  if (score === 0) return 0
  return score + matchedTokens * 3 + (record.bucket === 'entries' ? 1 : 0)
}

/**
 * L3 冷层全量混合检索（Hybrid Search = Dense 向量语义 + Sparse 词法 + RRF 融合）：
 * - 已配置 Embedding 时：先对全量磁盘记忆按 contentHash 懒同步 SQLite 向量，再做双路召回与 RRF 融合；
 * - 未配置 Embedding 或远程 API 异常时：自动优雅降级为纯 Sparse 词法检索，保证搜索始终可用。
 */
export async function searchMemories(params: {
  query: string
  scope?: MemoryScope
  type?: MemoryType
  limit?: number
  minVectorScore?: number
  projectRoot?: string
}): Promise<MemorySearchResult> {
  const query = params.query.trim()
  if (!query) {
    return { mode: 'keyword', matches: [] }
  }

  const tokens = tokenizeQuery(query)
  const projectRoot = params.projectRoot ?? resolveProjectRoot()
  const scopes: MemoryScope[] = params.scope ? [params.scope] : [...MEMORY_SCOPES]
  const limit = Math.min(Math.max(Math.trunc(params.limit ?? 8), 1), 20)
  const minVectorScore = params.minVectorScore ?? DEFAULT_MIN_VECTOR_SCORE

  type LoadedScope = {
    scope: MemoryScope
    stats: ScopeAccessStats
    records: MemoryRecord[]
  }

  const loadedScopes: LoadedScope[] = await Promise.all(
    scopes.map(async (scope) => {
      const [stats, ...bucketLists] = await Promise.all([
        readScopeStats(scope, projectRoot),
        ...MEMORY_BUCKETS.map((bucket) => listBucketRecords(scope, bucket, projectRoot)),
      ])
      return {
        scope,
        stats,
        records: bucketLists.flat(),
      }
    }),
  )

  type Candidate = {
    id: string
    record: MemoryRecord
    stats: ScopeAccessStats
    keywordScore: number
    vectorScore?: number
  }

  const candidates: Candidate[] = []
  for (const loaded of loadedScopes) {
    for (const record of loaded.records) {
      if (params.type && record.type !== params.type) continue
      candidates.push({
        id: `${loaded.scope}/${getRecordVectorKey(record)}`,
        record,
        stats: loaded.stats,
        keywordScore: scoreRecordKeyword(record, tokens),
      })
    }
  }

  if (candidates.length === 0) {
    const embeddingCfg = getEmbeddingConfig()
    return {
      mode: embeddingCfg ? 'hybrid' : 'keyword',
      ...(embeddingCfg ? { model: embeddingCfg.modelId } : {}),
      matches: [],
    }
  }

  // 1. 尝试执行 Dense 向量路（若未配置或调用报错，优雅降级为纯 keyword 模式）
  const embeddingCfg = getEmbeddingConfig()
  let mode: 'hybrid' | 'keyword' = 'keyword'
  let syncStats: VectorSyncStats | undefined
  let queryLatencyMs: number | undefined
  let fallbackReason: string | undefined

  if (embeddingCfg) {
    try {
      const vectorMaps = new Map<MemoryScope, Map<string, Float32Array>>()
      const totalSync: VectorSyncStats = {
        cached: 0,
        embedded: 0,
        deleted: 0,
        syncLatencyMs: 0,
      }

      // 注意：同步时传入该 scope 下全部磁盘记录（不按 params.type 过滤），避免误删其他分类的缓存向量
      for (const loaded of loadedScopes) {
        const synced = await syncScopeVectors({ // 把记录刷进sqlite，也负责返回所有的向量
          scope: loaded.scope,
          records: loaded.records,
          config: embeddingCfg,
          projectRoot,
        })
        vectorMaps.set(loaded.scope, synced.vectors)
        totalSync.cached += synced.stats.cached
        totalSync.embedded += synced.stats.embedded
        totalSync.deleted += synced.stats.deleted
        totalSync.syncLatencyMs += synced.stats.syncLatencyMs
      }

      const queryRes = await embedTexts([query], embeddingCfg)
      const queryVector = queryRes.vectors[0]
      queryLatencyMs = queryRes.latencyMs
      syncStats = totalSync

      for (const item of candidates) { // 给每个记录计算向量得分
        const docVector = vectorMaps.get(item.record.scope)?.get(getRecordVectorKey(item.record))
        if (docVector && docVector.length === queryVector.length) {
          item.vectorScore = dotProduct(queryVector, docVector)
        }
      }

      mode = 'hybrid'
    } catch (error) {
      fallbackReason = (error as Error).message
      mode = 'keyword'
    }
  }

  // 2. 纯词法模式（未配置 Embedding 或发生降级）
  if (mode === 'keyword') {
    const matches: MemorySearchMatch[] = candidates
      .filter((item) => item.keywordScore > 0)
      .sort((a, b) => {
        if (b.keywordScore !== a.keywordScore) return b.keywordScore - a.keywordScore
        const timeDiff = parseIsoMs(b.record.timestamp) - parseIsoMs(a.record.timestamp)
        if (timeDiff !== 0) return timeDiff
        return a.record.file.localeCompare(b.record.file)
      })
      .slice(0, limit)
      .map((item) => ({
        ...toSummary(item.record, item.stats),
        score: item.keywordScore,
        keywordScore: item.keywordScore,
        snippet: extractMatchSnippet(item.record.content, tokens),
      }))

    return {
      mode: 'keyword',
      matches,
      ...(fallbackReason ? { fallbackReason } : {}),
    }
  }

  // 3. Hybrid 模式：分别计算 Dense 榜单名次（过阈值）与 Sparse 榜单名次，再做 RRF 融合
  const vectorRanked = candidates
    .filter((item) => item.vectorScore !== undefined && item.vectorScore >= minVectorScore)
    .sort((a, b) => (b.vectorScore ?? 0) - (a.vectorScore ?? 0))

  const keywordRanked = candidates
    .filter((item) => item.keywordScore > 0)
    .sort((a, b) => b.keywordScore - a.keywordScore)

  const vectorRankMap = new Map<string, number>()
  vectorRanked.forEach((item, idx) => vectorRankMap.set(item.id, idx + 1))

  const keywordRankMap = new Map<string, number>()
  keywordRanked.forEach((item, idx) => keywordRankMap.set(item.id, idx + 1))

  const fused: MemorySearchMatch[] = []
  for (const item of candidates) {
    const vecRank = vectorRankMap.get(item.id)
    const kwRank = keywordRankMap.get(item.id)
    if (vecRank === undefined && kwRank === undefined) continue

    const rrfScore =
      (vecRank !== undefined ? 1 / (RRF_K + vecRank) : 0)
      + (kwRank !== undefined ? 1 / (RRF_K + kwRank) : 0)

    fused.push({
      ...toSummary(item.record, item.stats),
      score: rrfScore,
      ...(item.vectorScore !== undefined ? { vectorScore: item.vectorScore } : {}),
      ...(item.keywordScore > 0 ? { keywordScore: item.keywordScore } : {}),
      snippet: extractMatchSnippet(item.record.content, tokens),
    })
  }

  const matches = fused
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      const vecDiff = (b.vectorScore ?? 0) - (a.vectorScore ?? 0)
      if (vecDiff !== 0) return vecDiff
      const timeDiff = parseIsoMs(b.timestamp) - parseIsoMs(a.timestamp)
      if (timeDiff !== 0) return timeDiff
      return a.file.localeCompare(b.file)
    })
    .slice(0, limit)

  return {
    mode: 'hybrid',
    model: embeddingCfg?.modelId,
    matches,
    sync: syncStats,
    queryLatencyMs,
  }
}
