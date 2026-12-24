import { and, desc, eq } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { newId } from '@/db/ids';
import { referenceInsights, referenceSources } from '@/db/schema';
import type { ProviderSession } from '@/agent/runtime/session';
import { indexSemanticSource } from '@/domain/retrieval/semanticIndex';
import type { EmbeddingOptions } from '@/domain/retrieval/embedding';

export const REFERENCE_DIMENSIONS = [
  'plot',
  'narrative',
  'dialogue',
  'character',
  'pacing',
] as const;

export type ReferenceDimension = (typeof REFERENCE_DIMENSIONS)[number];
export type ReferenceRights = 'owned' | 'authorized' | 'third_party';

export type ReferenceInsight = {
  dimension: ReferenceDimension;
  rule: string;
  evidenceQuote: string;
  evidenceLocation?: string;
  weight: number;
};

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function isReferenceDimension(value: unknown): value is ReferenceDimension {
  return typeof value === 'string' && (REFERENCE_DIMENSIONS as readonly string[]).includes(value);
}

export function splitReferenceChapters(text: string): {
  label: string;
  content: string;
  start: number;
}[] {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  const matches = [...normalized.matchAll(/^(第[零〇一二三四五六七八九十百千万0-9]+[章回节卷][^\n]{0,60})$/gm)];
  if (matches.length === 0) {
    return [{ label: '全文', content: normalized, start: 0 }];
  }
  return matches.map((match, index) => {
    const start = match.index ?? 0;
    const end = matches[index + 1]?.index ?? normalized.length;
    return {
      label: match[1]!.trim(),
      content: normalized.slice(start, end).trim(),
      start,
    };
  });
}

function shortQuote(value: string, max = 120): string {
  const firstSentence = value
    .split(/(?<=[。！？!?])|\n/)
    .map((item) => item.trim())
    .find((item) => item.length >= 8) ?? value.trim();
  return firstSentence.slice(0, max);
}

function quoteExists(source: string, quote: string): boolean {
  const normalized = quote.replace(/\s+/g, '');
  if (normalized.length < 4) return false;
  return source.replace(/\s+/g, '').includes(normalized);
}

export function deterministicReferenceInsights(
  text: string,
  dimensions: ReferenceDimension[]
): ReferenceInsight[] {
  const chapters = splitReferenceChapters(text);
  const sample = chapters[0]?.content ?? text;
  const sentences = sample
    .split(/(?<=[。！？!?])|\n/)
    .map((item) => item.trim())
    .filter((item) => item.length >= 2);
  const dialogue = [...sample.matchAll(/[「“"]([^」”"]{2,120})[」”"]/g)].map((item) => item[1]!.trim());
  const averageSentence =
    sentences.length > 0
      ? Math.round(sentences.reduce((sum, item) => sum + item.length, 0) / sentences.length)
      : 0;
  const dialogueRatio = sample.length > 0
    ? Math.round((dialogue.reduce((sum, item) => sum + item.length, 0) / sample.length) * 100)
    : 0;
  const opening = shortQuote(sample);
  const insights: ReferenceInsight[] = [];
  if (dimensions.includes('narrative')) {
    insights.push({
      dimension: 'narrative',
      rule: averageSentence > 0 && averageSentence <= 22
        ? `叙述以短中句为主，平均句长约 ${averageSentence} 字；用动作与信息落点推进，少用长段概括。`
        : `叙述句平均约 ${averageSentence} 字，段落内把信息落到具体行动与可感细节，避免抽象总结。`,
      evidenceQuote: opening,
      evidenceLocation: chapters[0]?.label,
      weight: 1,
    });
  }
  if (dimensions.includes('dialogue')) {
    insights.push({
      dimension: 'dialogue',
      rule:
        dialogue.length > 0
          ? `对白约占样本 ${dialogueRatio}%；冲突对白短句化，让人物用态度和具体请求表达立场，避免替作者解释背景。`
          : '样本对白较少；参考其叙述中的信息节奏，不强行增加对白比例。',
      evidenceQuote: dialogue[0] ? `“${dialogue[0]}”` : opening,
      evidenceLocation: chapters[0]?.label,
      weight: 0.8,
    });
  }
  if (dimensions.includes('pacing')) {
    insights.push({
      dimension: 'pacing',
      rule: '开篇先呈现正在发生的具体事件，在段落落点给出决定、发现或处境变化；避免连续多个段落只做背景说明。',
      evidenceQuote: opening,
      evidenceLocation: chapters[0]?.label,
      weight: 0.8,
    });
  }
  if (dimensions.includes('plot')) {
    const labeled = chapters.slice(0, 3).map((chapter) => chapter.label).join('；');
    insights.push({
      dimension: 'plot',
      rule: '阶段事件应形成“目标受阻—人物选择—结果改变处境”的因果链；只借鉴结构方法，不复用参考作品的具体事件。',
      evidenceQuote: opening,
      evidenceLocation: labeled || chapters[0]?.label,
      weight: 0.7,
    });
  }
  if (dimensions.includes('character')) {
    insights.push({
      dimension: 'character',
      rule: '人物用具体选择与代价显形：先让其主动做一件有风险的事，再通过反应暴露欲望、底线和关系张力。',
      evidenceQuote: opening,
      evidenceLocation: chapters[0]?.label,
      weight: 0.7,
    });
  }
  return insights;
}

function extractJson(raw: string): Record<string, unknown> | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const value = JSON.parse(raw.slice(start, end + 1));
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function modelReferenceInsights(
  session: Pick<ProviderSession, 'provider' | 'config' | 'model'>,
  text: string,
  dimensions: ReferenceDimension[]
): Promise<ReferenceInsight[]> {
  const sample = text.slice(0, 18_000);
  const system = `你是小说编辑和结构分析师。只提取可执行的写作方法，不复制人物、专名或具体情节。
只输出 JSON：{"insights":[{"dimension":"plot|narrative|dialogue|character|pacing","rule":"可执行规则，80字内","evidence_quote":"原文中逐字存在的短句，12-80字","evidence_location":"章节或段落位置","weight":0.1到1}]}。
每个启用维度至少一条。证据必须逐字出现在原文；没有证据就不要输出该条。`;
  const user = [
    `启用维度：${dimensions.join(', ')}`,
    '分析重点：开篇承诺、事件因果、冲突升级、人物选择、对白功能、叙述视角、段落节奏与章节收束。',
    '参考文本：',
    sample,
  ].join('\n');
  let raw = '';
  for await (const event of session.provider.stream(
    {
      model: session.model,
      system,
      messages: [{ role: 'user', content: user }],
      temperature: 0.2,
      maxTokens: 4096,
      timeoutMs: 180_000,
    },
    session.config
  )) {
    if (event.type === 'text') raw += event.delta;
    if (event.type === 'error') throw new Error(event.message);
  }
  const json = extractJson(raw);
  const rows = Array.isArray(json?.insights) ? json!.insights : [];
  const output: ReferenceInsight[] = [];
  for (const item of rows) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (!isReferenceDimension(row.dimension)) continue;
    if (!dimensions.includes(row.dimension)) continue;
    const rule = typeof row.rule === 'string' ? row.rule.trim() : '';
    const quote = typeof row.evidence_quote === 'string' ? row.evidence_quote.trim() : '';
    if (!rule || !quote || !quoteExists(text, quote)) continue;
    output.push({
      dimension: row.dimension,
      rule,
      evidenceQuote: quote.slice(0, 120),
      evidenceLocation:
        typeof row.evidence_location === 'string' ? row.evidence_location.slice(0, 120) : undefined,
      weight: Math.max(0.1, Math.min(1, Number(row.weight) || 0.8)),
    });
  }
  return output;
}

export async function importReferenceSource(
  db: AppDb,
  input: {
    workId: string;
    title: string;
    text: string;
    rights: ReferenceRights;
    format: 'txt' | 'md';
    dimensions?: ReferenceDimension[];
    session?: Pick<ProviderSession, 'provider' | 'config' | 'model'> | null;
    embedding?: EmbeddingOptions;
  }
): Promise<{
  sourceId: string;
  insights: number;
  chapters: number;
  modelUsed: boolean;
  rawRetained: boolean;
}> {
  const text = input.text.replace(/\r\n/g, '\n').trim();
  if (text.length < 60) throw new Error('参考文本至少需要 60 字');
  if (text.length > 500_000) throw new Error('单个参考文件不能超过 50 万字符');
  if (!['owned', 'authorized', 'third_party'].includes(input.rights)) {
    throw new Error('未知的素材权属');
  }
  const dimensions = (input.dimensions?.length
    ? input.dimensions
    : [...REFERENCE_DIMENSIONS]
  ).filter(isReferenceDimension);
  const chapters = splitReferenceChapters(text);
  let insights: ReferenceInsight[] = [];
  let modelUsed = false;
  if (input.session) {
    try {
      insights = await modelReferenceInsights(input.session, text, dimensions);
      modelUsed = insights.length > 0;
    } catch {
      insights = [];
    }
  }
  if (insights.length === 0) {
    insights = deterministicReferenceInsights(text, dimensions);
  }
  const now = Date.now();
  const sourceId = newId('ref');
  const rawRetained = input.rights !== 'third_party';
  await db.insert(referenceSources).values({
    id: sourceId,
    workId: input.workId,
    title: input.title.trim().slice(0, 120) || '未命名参考',
    rights: input.rights,
    format: input.format,
    contentText: rawRetained ? text : null,
    chapterCount: chapters.length,
    status: 'analyzed',
    createdAt: now,
    updatedAt: now,
  });
  for (const insight of insights) {
    await db.insert(referenceInsights).values({
      id: newId('insight'),
      workId: input.workId,
      sourceId,
      dimension: insight.dimension,
      rule: insight.rule.slice(0, 500),
      evidenceQuote: insight.evidenceQuote.slice(0, 160),
      evidenceLocation: insight.evidenceLocation ?? null,
      weight: insight.weight,
      enabled: 1,
      createdAt: now,
    });
  }
  if (rawRetained) {
    await indexSemanticSource(db, {
      workId: input.workId,
      scope: 'reference',
      sourceId,
      sourceKind: 'reference',
      chapterIdx: null,
      text,
      evidence: { referenceSourceId: sourceId, title: input.title, rights: input.rights },
      embedding: input.embedding,
    });
  }
  await indexSemanticSource(db, {
    workId: input.workId,
    scope: 'reference',
    sourceId,
    sourceKind: 'insight',
    chapterIdx: null,
    text: insights.map((item) => `[${item.dimension}] ${item.rule} 证据：${item.evidenceQuote}`).join('\n'),
    evidence: { referenceSourceId: sourceId, title: input.title },
    embedding: input.embedding,
  });
  return {
    sourceId,
    insights: insights.length,
    chapters: chapters.length,
    modelUsed,
    rawRetained,
  };
}

export async function listReferenceSources(db: AppDb, workId: string) {
  const sources = await db
    .select()
    .from(referenceSources)
    .where(eq(referenceSources.workId, workId))
    .orderBy(desc(referenceSources.createdAt));
  const insights = await db
    .select()
    .from(referenceInsights)
    .where(eq(referenceInsights.workId, workId))
    .orderBy(referenceInsights.createdAt);
  const bySource = new Map<string, typeof insights>();
  for (const insight of insights) {
    const list = bySource.get(insight.sourceId) ?? [];
    list.push(insight);
    bySource.set(insight.sourceId, list);
  }
  return sources.map((source) => ({
    id: source.id,
    title: source.title,
    rights: source.rights,
    format: source.format,
    chapterCount: source.chapterCount,
    status: source.status,
    rawRetained: source.contentText !== null,
    createdAt: source.createdAt,
    insights: (bySource.get(source.id) ?? []).map((insight) => ({
      id: insight.id,
      dimension: insight.dimension,
      rule: insight.rule,
      evidenceQuote: insight.evidenceQuote,
      evidenceLocation: insight.evidenceLocation,
      weight: insight.weight,
      enabled: Boolean(insight.enabled),
    })),
  }));
}

export async function loadReferenceRules(
  db: AppDb,
  workId: string,
  dimensions: ReferenceDimension[],
  limit = 12
): Promise<{ dimension: string; rule: string; evidenceQuote: string; sourceTitle: string }[]> {
  const rows = await db
    .select({
      dimension: referenceInsights.dimension,
      rule: referenceInsights.rule,
      evidenceQuote: referenceInsights.evidenceQuote,
      sourceTitle: referenceSources.title,
    })
    .from(referenceInsights)
    .innerJoin(referenceSources, eq(referenceInsights.sourceId, referenceSources.id))
    .where(and(eq(referenceInsights.workId, workId), eq(referenceInsights.enabled, 1)))
    .orderBy(desc(referenceInsights.weight))
    .limit(limit * 2);
  return rows.filter((row) => dimensions.includes(row.dimension as ReferenceDimension)).slice(0, limit);
}

export function parseReferenceInsights(raw: string | null): ReferenceInsight[] {
  return parseJson<ReferenceInsight[]>(raw, []);
}

export async function updateReferenceInsight(
  db: AppDb,
  input: {
    workId: string;
    insightId: string;
    enabled?: boolean;
    weight?: number;
  }
): Promise<void> {
  const set: Record<string, unknown> = {};
  if (input.enabled !== undefined) set.enabled = input.enabled ? 1 : 0;
  if (input.weight !== undefined) set.weight = Math.max(0.1, Math.min(1, input.weight));
  if (Object.keys(set).length === 0) return;
  await db
    .update(referenceInsights)
    .set(set)
    .where(
      and(
        eq(referenceInsights.workId, input.workId),
        eq(referenceInsights.id, input.insightId)
      )
    );
}
