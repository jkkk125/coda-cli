import type { MemoryRecord } from './types.ts'

/** Okapi BM25 经典参数：k1 控制词频饱和速度，b 控制文档长度归一化惩罚力度 */
const BM25_K1 = 1.5
const BM25_B = 0.75

/**
 * 面向中英混合技术文本的轻量分词器（保留重复词以统计词频 TF）：
 * - 英文/数字按连续字母数字切分（如 `drizzle-kit` → `drizzle`、`kit`，`0o700` → `0o700`）；
 * - 连续中文按 2 字滑动窗口（bigram）切分（如 `数据库迁移` → `数据`、`据库`、`库迁`、`迁移`），
 *   单字中文保留原字；查询与文档使用同一套分词，零外部字典依赖。
 */
export function tokenizeText(text: string): string[] {
  const lower = text.trim().toLowerCase()
  if (!lower) return []

  const tokens: string[] = []
  const segments = lower.match(/[a-z0-9]+|[\u4e00-\u9fff]+/g) ?? []

  for (const seg of segments) {
    if (/^[\u4e00-\u9fff]+$/.test(seg)) {
      if (seg.length === 1) {
        tokens.push(seg)
      } else {
        for (let i = 0; i <= seg.length - 2; i += 1) {
          tokens.push(seg.slice(i, i + 2))
        }
      }
    } else {
      tokens.push(seg)
    }
  }

  return tokens
}

/**
 * 构造单条记忆的 BM25 词袋：
 * 通过轻量字段加权（title ×3、description ×2、file/content ×1），
 * 让标题和摘要命中的词频自然高于正文偶发提及，同时继续受 BM25 的 k1 饱和约束。
 */
function tokenizeRecordForBM25(record: Pick<MemoryRecord, 'title' | 'description' | 'file' | 'content'>): string[] {
  const titleTokens = tokenizeText(record.title)
  const descTokens = record.description ? tokenizeText(record.description) : []
  const fileTokens = tokenizeText(record.file.replace(/\.md$/i, ''))
  const contentTokens = tokenizeText(record.content)

  return [
    ...titleTokens,
    ...titleTokens,
    ...titleTokens,
    ...descTokens,
    ...descTokens,
    ...fileTokens,
    ...contentTokens,
  ]
}

export type BM25Document = {
  id: string
  record: Pick<MemoryRecord, 'title' | 'description' | 'file' | 'content'>
}

/**
 * Okapi BM25 全库打分（Lucene 非负 IDF 变体）：
 * - IDF(t) = ln(1 + (N - df(t) + 0.5) / (df(t) + 0.5))：
 *   全库越稀有的词权重越高，到处都有的常见词/虚词权重趋近于 0，且小语料下永不出现负分；
 * - TF 饱和 + 文档长度归一化（|d| / avgdl）：防止长篇大杂烩占便宜。
 *
 * 返回 Map<docId, score>（仅包含得分 > 0 的命中文档）。
 */
export function scoreRecordsBM25(
  documents: readonly BM25Document[],
  query: string,
): Map<string, number> {
  const scores = new Map<string, number>()
  const queryTerms = Array.from(new Set(tokenizeText(query)))
  if (documents.length === 0 || queryTerms.length === 0) {
    return scores
  }

  const N = documents.length
  const docTermFreqs: Array<{ id: string; length: number; tf: Map<string, number> }> = []
  const docFreq = new Map<string, number>()
  let totalLength = 0

  for (const doc of documents) {
    const tokens = tokenizeRecordForBM25(doc.record) // 记忆记录转成词袋
    const tf = new Map<string, number>()
    for (const token of tokens) {
      tf.set(token, (tf.get(token) ?? 0) + 1) // 统计每个词在文档中出现的频率
    }

    // 统计每个词出现在多少篇文档中（df），用于计算 IDF
    for (const term of tf.keys()) { // 词袋里面的每个词
      docFreq.set(term, (docFreq.get(term) ?? 0) + 1)  // 所有的记忆词袋都会被DocFreq统计，如果某个词在多个记忆中出现，这个值就会加1
    }

    totalLength += tokens.length
    docTermFreqs.push({ id: doc.id, length: tokens.length, tf })
  }

  const avgdl = totalLength > 0 ? totalLength / N : 1 // 计算平均文档长度

  for (const doc of docTermFreqs) {
    let score = 0
    for (const term of queryTerms) {
      const freq = doc.tf.get(term)
      if (!freq) continue

      const df = docFreq.get(term) ?? 0
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5))
      const numerator = freq * (BM25_K1 + 1)
      const denominator = freq + BM25_K1 * (1 - BM25_B + BM25_B * (doc.length / avgdl))
      score += idf * (numerator / denominator)
    }

    if (score > 0) {
      scores.set(doc.id, score)
    }
  }

  return scores
}
