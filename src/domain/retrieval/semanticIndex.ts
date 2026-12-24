import { and, asc, eq, isNull, lte, or } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { newId } from '@/db/ids';
import { chapterRevisions, chapters, creationPlans, notes, semanticChunks } from '@/db/schema';
import { hashText } from '@/lib/hash';
import {
  cosineSimilarity,
  embedTexts,
  type EmbeddingOptions,
} from './embedding';

export type SemanticScope = 'story' | 'reference';
export type SemanticSourceKind = 'chapter' | 'digest' | 'plan' | 'reference' | 'insight';

export type SemanticHit = {
  id: string;
  sourceId: string;
  sourceKind: string;
  chapterIdx: number | null;
  text: string;
  evidence: unknown;
  score: number;
};

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function chunkText(text: string, maxChars = 900, overlap = 100): {
  text: string;
  location: string;
}[] {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!normalized) return [];
  const paragraphs = normalized.split(/\n{2,}/);
  const chunks: { text: string; location: string }[] = [];
  let buffer = '';
  let startParagraph = 0;
  let paragraphIndex = 0;
  const flush = () => {
    const content = buffer.trim();
    if (!content) return;
    chunks.push({
      text: content,
      location: `段落 ${startParagraph + 1}-${Math.max(startParagraph + 1, paragraphIndex)}`,
    });
    buffer = content.slice(Math.max(0, content.length - overlap));
    startParagraph = Math.max(0, paragraphIndex - 1);
  };
  for (const paragraph of paragraphs) {
    const next = buffer ? `${buffer}\n\n${paragraph}` : paragraph;
    if (next.length > maxChars && buffer) {
      flush();
      buffer = buffer ? `${buffer}\n\n${paragraph}` : paragraph;
    } else {
      buffer = next;
    }
    paragraphIndex += 1;
    if (buffer.length >= maxChars) flush();
  }
  if (buffer.trim()) {
    chunks.push({
      text: buffer.trim(),
      location: `段落 ${startParagraph + 1}-${Math.max(startParagraph + 1, paragraphIndex)}`,
    });
  }
  return chunks;
}

export async function indexSemanticSource(
  db: AppDb,
  input: {
    workId: string;
    scope: SemanticScope;
    sourceId: string;
    sourceKind: SemanticSourceKind;
    chapterIdx?: number | null;
    text: string;
    evidence?: unknown;
    embedding?: EmbeddingOptions;
  }
): Promise<{ indexed: number; model: string; degraded: boolean }> {
  const chunks = chunkText(input.text);
  await db
    .delete(semanticChunks)
    .where(
      and(
        eq(semanticChunks.workId, input.workId),
        eq(semanticChunks.scope, input.scope),
        eq(semanticChunks.sourceId, input.sourceId)
      )
    );
  if (chunks.length === 0) return { indexed: 0, model: '', degraded: false };
  const embedded = await embedTexts(chunks.map((chunk) => chunk.text), input.embedding);
  const now = Date.now();
  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index]!;
    await db.insert(semanticChunks).values({
      id: newId('sem'),
      workId: input.workId,
      scope: input.scope,
      sourceId: input.sourceId,
      sourceKind: input.sourceKind,
      chapterIdx: input.chapterIdx ?? null,
      text: chunk.text,
      evidenceJson: JSON.stringify({
        ...(typeof input.evidence === 'object' && input.evidence ? input.evidence : {}),
        location: chunk.location,
      }),
      contentHash: hashText(chunk.text),
      embeddingJson: JSON.stringify(embedded.vectors[index]),
      embeddingModel: embedded.model,
      version: 1,
      updatedAt: now,
    });
  }
  return { indexed: chunks.length, model: embedded.model, degraded: embedded.degraded };
}

export async function searchSemanticChunks(
  db: AppDb,
  input: {
    workId: string;
    query: string;
    scope?: SemanticScope;
    maxChapterIdx?: number;
    limit?: number;
    minScore?: number;
    embedding?: EmbeddingOptions;
  }
): Promise<{ hits: SemanticHit[]; model: string; degraded: boolean }> {
  const limit = Math.max(1, Math.min(20, input.limit ?? 6));
  const embedded = await embedTexts([input.query], input.embedding);
  const queryVector = embedded.vectors[0] ?? [];
  const scope = input.scope ?? 'story';
  const chapterFilter =
    input.maxChapterIdx === undefined
      ? undefined
      : or(isNull(semanticChunks.chapterIdx), lte(semanticChunks.chapterIdx, input.maxChapterIdx));
  const conditions = [eq(semanticChunks.workId, input.workId), eq(semanticChunks.scope, scope)];
  if (chapterFilter) conditions.push(chapterFilter);
  const rows = await db
    .select()
    .from(semanticChunks)
    .where(and(...conditions))
    .orderBy(asc(semanticChunks.updatedAt));
  const hits = rows
    .map((row) => {
      const vector = parseJson<number[]>(row.embeddingJson, []);
      return {
        id: row.id,
        sourceId: row.sourceId,
        sourceKind: row.sourceKind,
        chapterIdx: row.chapterIdx,
        text: row.text,
        evidence: parseJson<unknown>(row.evidenceJson, {}),
        score: cosineSimilarity(queryVector, vector),
      };
    })
    .filter((row) => row.score >= (input.minScore ?? 0.18))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
  return { hits, model: embedded.model, degraded: embedded.degraded };
}

export async function rebuildWorkSemanticIndex(
  db: AppDb,
  workId: string,
  embedding?: EmbeddingOptions
): Promise<{ chapters: number; digests: number; plans: number; degraded: boolean; model: string }> {
  const chapterRows = await db
    .select({
      id: chapters.id,
      idx: chapters.idx,
      title: chapters.title,
      content: chapterRevisions.content,
    })
    .from(chapters)
    .innerJoin(chapterRevisions, eq(chapters.canonicalRevisionId, chapterRevisions.id))
    .where(and(eq(chapters.workId, workId), eq(chapters.status, 'canonical')));
  let degraded = false;
  let model = '';
  for (const row of chapterRows) {
    const result = await indexSemanticSource(db, {
      workId,
      scope: 'story',
      sourceId: row.id,
      sourceKind: 'chapter',
      chapterIdx: row.idx,
      text: row.content,
      evidence: { chapterId: row.id, chapterIdx: row.idx, title: row.title },
      embedding,
    });
    degraded ||= result.degraded;
    model = result.model || model;
  }
  const digestRows = await db
    .select({ id: notes.id, chapterIdx: notes.chapterIdx, content: notes.content })
    .from(notes)
    .where(and(eq(notes.workId, workId), eq(notes.level, 'chapter')));
  for (const row of digestRows) {
    const result = await indexSemanticSource(db, {
      workId,
      scope: 'story',
      sourceId: row.id,
      sourceKind: 'digest',
      chapterIdx: row.chapterIdx,
      text: row.content,
      evidence: { noteId: row.id, chapterIdx: row.chapterIdx },
      embedding,
    });
    degraded ||= result.degraded;
    model = result.model || model;
  }
  const planRows = await db
    .select({ id: creationPlans.id, stage: creationPlans.stage, payloadJson: creationPlans.payloadJson })
    .from(creationPlans)
    .where(and(eq(creationPlans.workId, workId), eq(creationPlans.status, 'adopted')));
  for (const row of planRows) {
    const result = await indexSemanticSource(db, {
      workId,
      scope: 'story',
      sourceId: row.id,
      sourceKind: 'plan',
      chapterIdx: null,
      text: row.payloadJson,
      evidence: { planId: row.id, stage: row.stage },
      embedding,
    });
    degraded ||= result.degraded;
    model = result.model || model;
  }
  return {
    chapters: chapterRows.length,
    digests: digestRows.length,
    plans: planRows.length,
    degraded,
    model,
  };
}

export async function indexChapterSemantics(
  db: AppDb,
  input: {
    workId: string;
    chapterId: string;
    chapterIdx: number;
    title?: string | null;
    embedding?: EmbeddingOptions;
  }
): Promise<void> {
  const [chapter] = await db
    .select({
      content: chapterRevisions.content,
      revisionId: chapterRevisions.id,
    })
    .from(chapters)
    .innerJoin(chapterRevisions, eq(chapters.canonicalRevisionId, chapterRevisions.id))
    .where(and(eq(chapters.workId, input.workId), eq(chapters.id, input.chapterId)))
    .limit(1);
  if(!chapter) return;
  await indexSemanticSource(db, {
    workId: input.workId,
    scope: 'story',
    sourceId: input.chapterId,
    sourceKind: 'chapter',
    chapterIdx: input.chapterIdx,
    text: chapter.content,
    evidence: {
      chapterId: input.chapterId,
      chapterIdx: input.chapterIdx,
      title: input.title ?? null,
      revisionId: chapter.revisionId,
    },
    embedding: input.embedding,
  });
  const [digest] = await db
    .select({ id: notes.id, content: notes.content })
    .from(notes)
    .where(
      and(
        eq(notes.workId, input.workId),
        eq(notes.refId, input.chapterId),
        eq(notes.level, 'chapter')
      )
    )
    .limit(1);
  if (digest) {
    await indexSemanticSource(db, {
      workId: input.workId,
      scope: 'story',
      sourceId: digest.id,
      sourceKind: 'digest',
      chapterIdx: input.chapterIdx,
      text: digest.content,
      evidence: {
        noteId: digest.id,
        chapterId: input.chapterId,
        chapterIdx: input.chapterIdx,
      },
      embedding: input.embedding,
    });
  }
}

export async function clearWorkSemanticIndex(
  db: AppDb,
  workId: string,
  scope: SemanticScope = 'story'
): Promise<void> {
  await db
    .delete(semanticChunks)
    .where(and(eq(semanticChunks.workId, workId), eq(semanticChunks.scope, scope)));
}
