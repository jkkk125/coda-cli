import { eq } from 'drizzle-orm'
import { OpenAI } from 'openai'
import { db } from '../drizzle/index.ts'
import { memory_embedding_config } from '../drizzle/schema.ts'

const CONFIG_ROW_ID = 'default'
const DEFAULT_EMBED_TIMEOUT_MS = 15_000

export type EmbeddingConfig = {
  baseUrl: string
  apiKey: string
  modelId: string
  updatedAt: Date
}

export type EmbeddingConfigInput = {
  baseUrl: string
  apiKey: string
  modelId: string
}

export type EmbedTextsResult = {
  /** 已做 L2 归一化后的浮点向量列表，顺序与输入 texts 一一对应 */
  vectors: Float32Array[]
  dimension: number
  model: string
  promptTokens: number | null
  totalTokens: number | null
  latencyMs: number
}

/** 从 SQLite 读取当前 Embedding 配置；未配置时返回 null */
export function getEmbeddingConfig(): EmbeddingConfig | null {
  const row = db
    .select()
    .from(memory_embedding_config)
    .where(eq(memory_embedding_config.id, CONFIG_ROW_ID))
    .limit(1)
    .get()

  if (!row) return null

  return {
    baseUrl: row.base_url,
    apiKey: row.api_key,
    modelId: row.model_id,
    updatedAt: row.updated_at,
  }
}

/** 保存（新增或覆盖）Embedding 配置到 SQLite */
export function saveEmbeddingConfig(input: EmbeddingConfigInput): EmbeddingConfig {
  const baseUrl = input.baseUrl.trim()
  const apiKey = input.apiKey.trim()
  const modelId = input.modelId.trim()

  if (!baseUrl) throw new Error('Base URL 不能为空')
  if (!modelId) throw new Error('Model ID 不能为空')

  let providerName = 'custom'
  try {
    providerName = new URL(baseUrl).host || 'custom'
  } catch {
    providerName = 'custom'
  }

  const now = new Date()
  db.insert(memory_embedding_config)
    .values({
      id: CONFIG_ROW_ID,
      provider_name: providerName,
      base_url: baseUrl,
      api_key: apiKey,
      model_id: modelId,
      updated_at: now,
    })
    .onConflictDoUpdate({
      target: memory_embedding_config.id,
      set: {
        provider_name: providerName,
        base_url: baseUrl,
        api_key: apiKey,
        model_id: modelId,
        updated_at: now,
      },
    })
    .run()

  return { baseUrl, apiKey, modelId, updatedAt: now }
}

/** 清除 Embedding 配置（清除后 L3 自动降级回关键词检索） */
export function clearEmbeddingConfig(): boolean {
  if (!getEmbeddingConfig()) return false
  db.delete(memory_embedding_config)
    .where(eq(memory_embedding_config.id, CONFIG_ROW_ID))
    .run()
  return true
}

/** 计算向量的 L2 模长 */
export function vectorNorm(vec: ArrayLike<number>): number {
  let sumSq = 0
  for (let i = 0; i < vec.length; i += 1) {
    const v = vec[i]
    sumSq += v * v
  }
  return Math.sqrt(sumSq)
}

/**
 * 对原始向量做 L2 归一化（使模长为 1）。
 * 归一化后，余弦相似度等价于纯点积，检索时无需重复开平方。
 */
export function normalizeVector(raw: readonly number[]): Float32Array {
  const out = new Float32Array(raw.length)
  const norm = vectorNorm(raw)
  if (norm === 0 || !Number.isFinite(norm)) return out
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw[i] / norm
  }
  return out
}

/** 计算两个同维度已归一化向量的点积（即余弦相似度） */
export function dotProduct(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) {
    throw new Error(`向量维度不一致：${a.length} vs ${b.length}`)
  }
  let sum = 0
  for (let i = 0; i < a.length; i += 1) {
    sum += a[i] * b[i]
  }
  return sum
}

/** 把 Float32Array 打包成原始字节 Buffer 存入 SQLite BLOB（1024 维仅占 4 KB） */
export function serializeVector(vec: Float32Array): Buffer {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength)
}

/** 从 SQLite BLOB 安全还原 Float32Array */
export function deserializeVector(raw: Buffer | Uint8Array): Float32Array {
  if (raw.byteLength % 4 !== 0) {
    throw new Error(`非法向量字节长度：${raw.byteLength}`)
  }
  const copy = new Uint8Array(raw.byteLength)
  copy.set(raw)
  return new Float32Array(copy.buffer)
}

/**
 * 调用 OpenAI 兼容 `/v1/embeddings` 批量向量化文本，并统一做 L2 归一化。
 * 显式按 `item.index` 排序，确保输出顺序与输入 `texts` 一一对应。
 */
export async function embedTexts(
  texts: string[],
  config?: EmbeddingConfigInput,
  options: { timeoutMs?: number } = {},
): Promise<EmbedTextsResult> {
  const resolved = config ?? getEmbeddingConfig()
  if (!resolved) {
    throw new Error('尚未配置 Embedding 模型，请先运行 /memory embedding')
  }

  if (texts.length === 0) {
    return {
      vectors: [],
      dimension: 0,
      model: resolved.modelId,
      promptTokens: 0,
      totalTokens: 0,
      latencyMs: 0,
    }
  }

  const client = new OpenAI({
    apiKey: resolved.apiKey.trim() || 'no-api-key',
    baseURL: resolved.baseUrl.trim(),
    timeout: options.timeoutMs ?? DEFAULT_EMBED_TIMEOUT_MS,
    maxRetries: 1,
  })

  const startedAt = Date.now()
  const response = await client.embeddings.create({
    model: resolved.modelId.trim(),
    input: texts,
  })
  const latencyMs = Date.now() - startedAt

  const sorted = [...response.data].sort((a, b) => a.index - b.index)
  if (sorted.length !== texts.length) {
    throw new Error(`Embedding 返回条数异常：期望 ${texts.length} 条，实际 ${sorted.length} 条`)
  }

  const vectors = sorted.map((item) => {
    if (!Array.isArray(item.embedding) || item.embedding.length === 0) {
      throw new Error(`Embedding 第 ${item.index} 条返回空向量`)
    }
    return normalizeVector(item.embedding)
  })

  return {
    vectors,
    dimension: vectors[0]?.length ?? 0,
    model: response.model || resolved.modelId,
    promptTokens: response.usage?.prompt_tokens ?? null,
    totalTokens: response.usage?.total_tokens ?? null,
    latencyMs,
  }
}
