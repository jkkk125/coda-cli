import { createHash } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { db } from '../drizzle/index.ts'
import { memory_vectors } from '../drizzle/schema.ts'
import { resolveProjectRoot } from '../paths.ts'
import {
  deserializeVector,
  embedTexts,
  serializeVector,
  type EmbeddingConfigInput,
} from './embedding.ts'
import type { MemoryRecord, MemoryScope, VectorSyncStats } from './types.ts'

/** 单篇记忆送入 Embedding 的安全字符上限（远小于 bge-m3 的 8192 tokens，防止极端大文件报 400） */
const MAX_EMBED_CHARS = 6000
/** 单次批量请求最多发送的文档条数 */
const EMBED_BATCH_SIZE = 32

/** 构造作用域隔离键，避免不同项目仓库里的同名记忆在 SQLite 中互相覆盖 */
export function getScopeKey(scope: MemoryScope, projectRoot: string = resolveProjectRoot()): string {
  return scope === 'global' ? 'global' : `project:${projectRoot}`
}

/** 构造单条记忆的唯一行内定位键（同一 scope 内唯一） */
export function getRecordVectorKey(record: Pick<MemoryRecord, 'bucket' | 'file'>): string {
  return `${record.bucket}/${record.file}`
}

/**
 * 构造送入 Embedding 模型的结构化纯文本：
 * 保留有语义价值的 type、title、description 与正文，剔除时间戳等无语义 frontmatter 噪音。
 */
export function buildEmbeddingText(record: Pick<MemoryRecord, 'type' | 'title' | 'description' | 'content'>): string {
  const parts = [
    `[${record.type}] ${record.title}`,
    ...(record.description ? [`摘要：${record.description}`] : []),
    record.content,
  ]
  return parts.join('\n').slice(0, MAX_EMBED_CHARS)
}

/** 计算文本内容的 sha256 哈希，用于判断 .md 文件是否被新增或人工修改 */
export function computeContentHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export type ScopeVectorSyncResult = {
  /** key 为 `${bucket}/${file}`，value 为 L2 归一化后的文档向量 */
  vectors: Map<string, Float32Array>
  stats: VectorSyncStats
}

/**
 * 查询前懒同步：按 contentHash + modelId 对比磁盘当前记忆与 SQLite 缓存：
 * - 模型一致且 hash 未变 → 直接复用 SQLite 里的 BLOB 向量（0 次 API 调用）；
 * - 新增、修改正文或换了模型 → 批量调用 embedTexts() 计算并 UPSERT 入库；
 * - 磁盘已删除或已归档的旧记录 → 自动清理过期向量行。
 */
export async function syncScopeVectors(params: {
  scope: MemoryScope
  records: MemoryRecord[]
  config: EmbeddingConfigInput
  projectRoot?: string
}): Promise<ScopeVectorSyncResult> {
  const startedAt = Date.now()
  const scopeKey = getScopeKey(params.scope, params.projectRoot)
  const modelId = params.config.modelId.trim()

  const existingRows = db
    .select()
    .from(memory_vectors)
    .where(eq(memory_vectors.scope_key, scopeKey))
    .all()

  const existingMap = new Map(
    existingRows.map((row) => [`${row.bucket}/${row.file}`, row]),
  )

  const vectors = new Map<string, Float32Array>()
  const activeKeys = new Set<string>()
  const toEmbed: Array<{
    key: string
    record: MemoryRecord
    text: string
    hash: string
  }> = []

  let cached = 0

  for (const record of params.records) {
    const key = getRecordVectorKey(record)
    activeKeys.add(key)

    const text = buildEmbeddingText(record)
    const hash = computeContentHash(text)
    const prev = existingMap.get(key)

    if (prev && prev.model_id === modelId && prev.content_hash === hash) {
      vectors.set(key, deserializeVector(prev.embedding))
      cached += 1
    } else {
      toEmbed.push({ key, record, text, hash })
    }
  }

  // 清理磁盘已删除或已移入 archive/ 的过期缓存行
  const staleIds: number[] = []
  for (const [key, row] of existingMap.entries()) {
    if (!activeKeys.has(key)) {
      staleIds.push(row.id)
    }
  }
  if (staleIds.length > 0) {
    db.delete(memory_vectors)
      .where(inArray(memory_vectors.id, staleIds))
      .run()
  }

  // 分批计算新增/变更条目的向量，并事务写入 SQLite
  for (let offset = 0; offset < toEmbed.length; offset += EMBED_BATCH_SIZE) {
    const batch = toEmbed.slice(offset, offset + EMBED_BATCH_SIZE)
    const res = await embedTexts(
      batch.map((item) => item.text),
      params.config,
    )

    const now = new Date()
    db.transaction((tx) => {
      for (let i = 0; i < batch.length; i += 1) {
        const item = batch[i]
        const vec = res.vectors[i]
        const blob = serializeVector(vec)

        tx.insert(memory_vectors)
          .values({
            scope_key: scopeKey,
            bucket: item.record.bucket,
            file: item.record.file,
            model_id: modelId,
            content_hash: item.hash,
            dimension: vec.length,
            embedding: blob,
            updated_at: now,
          })
          .onConflictDoUpdate({
            target: [memory_vectors.scope_key, memory_vectors.bucket, memory_vectors.file],
            set: {
              model_id: modelId,
              content_hash: item.hash,
              dimension: vec.length,
              embedding: blob,
              updated_at: now,
            },
          })
          .run()

        vectors.set(item.key, vec)
      }
    })
  }

  return {
    vectors,
    stats: {
      cached,
      embedded: toEmbed.length,
      deleted: staleIds.length,
      syncLatencyMs: Date.now() - startedAt,
    },
  }
}
