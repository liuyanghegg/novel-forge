export type EmbeddingOptions = {
  endpoint?: string;
  model?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
};

export type EmbeddingBatch = {
  vectors: number[][];
  model: string;
  degraded: boolean;
  error?: string;
};

export const DEFAULT_EMBEDDING_ENDPOINT = 'http://127.0.0.1:8789/v1';
export const DEFAULT_EMBEDDING_MODEL = 'Xenova/bge-small-zh-v1.5';
export const HASH_EMBEDDING_MODEL = 'local-hash-v1';
export const HASH_EMBEDDING_DIMENSIONS = 384;

function hash32(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function normalize(vector: number[]): number[] {
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  return norm > 0 ? vector.map((value) => value / norm) : vector;
}

/** 无模型时的可重建降级向量；用于索引损坏与离线测试，不作为语义事实证据。 */
export function hashEmbedding(text: string): number[] {
  const vector = new Array<number>(HASH_EMBEDDING_DIMENSIONS).fill(0);
  const clean = text.toLowerCase().replace(/\s+/g, '');
  for (let i = 0; i < clean.length; i += 1) {
    const pieces = [clean[i], clean.slice(i, i + 2), clean.slice(i, i + 3)].filter(Boolean);
    for (const piece of pieces) {
      const hash = hash32(piece);
      const index = hash % HASH_EMBEDDING_DIMENSIONS;
      vector[index] += hash & 1 ? 1 : -1;
    }
  }
  return normalize(vector);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const length = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na > 0 && nb > 0 ? dot / Math.sqrt(na * nb) : 0;
}

export async function embedTexts(
  texts: string[],
  options: EmbeddingOptions = {}
): Promise<EmbeddingBatch> {
  if (texts.length === 0) {
    return { vectors: [], model: options.model ?? DEFAULT_EMBEDDING_MODEL, degraded: false };
  }
  const endpoint = (options.endpoint ?? process.env.NF_EMBEDDING_URL ?? DEFAULT_EMBEDDING_ENDPOINT)
    .replace(/\/$/, '');
  const model = options.model ?? process.env.NF_EMBEDDING_MODEL ?? DEFAULT_EMBEDDING_MODEL;
  const timeoutMs = options.timeoutMs ?? Number(process.env.NF_EMBEDDING_TIMEOUT_MS ?? 8000);
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${endpoint}/embeddings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, input: texts }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`embedding HTTP ${response.status}`);
    const body = (await response.json()) as {
      data?: { embedding?: number[]; index?: number }[];
      model?: string;
    };
    const byIndex = new Map<number, number[]>();
    for (let index = 0; index < (body.data ?? []).length; index += 1) {
      const item = body.data![index]!;
      const embedding = item.embedding;
      if (!Array.isArray(embedding) || embedding.length === 0) {
        throw new Error('embedding 返回空向量');
      }
      byIndex.set(item.index ?? index, embedding.map(Number));
    }
    const vectors = texts.map((_, index) => byIndex.get(index));
    if (vectors.some((vector) => !vector)) throw new Error('embedding 返回条数不完整');
    return {
      vectors: vectors as number[][],
      model: body.model ?? model,
      degraded: false,
    };
  } catch (error) {
    return {
      vectors: texts.map(hashEmbedding),
      model: HASH_EMBEDDING_MODEL,
      degraded: true,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timer);
  }
}
