import { and, desc, eq, inArray, lte } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { chapterRevisions, chapters, entities, notes } from '@/db/schema';
import { newId } from '@/db/ids';
import type { Changes } from '@/domain/protocol/changes';
import type { AppliedOps } from '@/domain/services/changesApply';

function show(value: unknown): string {
  if (value === null || value === undefined) return '空';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

/**
 * 摘要不调用模型：CHANGES 里已经有本章发生的全部权威变化，模板拼装即可。
 * 这是相对依赖 LLM 生成摘要的方案的成本优势。
 */
export function composeDigest(input: {
  chapterIdx: number;
  title?: string | null;
  ops: AppliedOps;
  changes: Changes;
  entityNames?: Record<string, string>;
  content?: string;
}): string {
  const parts: string[] = [`第${input.chapterIdx}章${input.title ? `《${input.title}》` : ''}`];
  const evidence: string[] = [];
  const nameOf = (id: string) => input.entityNames?.[id] || id;
  const factUpdates = input.changes.fact_updates ?? [];
  const conflicts = input.changes.conflict_updates ?? [];
  const newEntities = input.changes.new_entities ?? [];

  if (input.ops.states.length > 0) {
    const states = input.ops.states
      .slice(0, 8)
      .map((item) => {
        const update = factUpdates.find(
          (candidate) =>
            candidate.entity_id === item.entityId &&
            candidate.field === item.field &&
            candidate.dim === item.dim
        );
        return `${nameOf(item.entityId)}的${item.field} ${show(item.before)}→${show(item.after)}` +
          (update?.reason ? `（原因：${update.reason}）` : '');
      });
    parts.push(`状态：${states.join('；')}`);
  }

  if (conflicts.length > 0) {
    parts.push(
      `冲突：${conflicts
        .slice(0, 5)
        .map((item) => `${item.event}→${item.status}`)
        .join('；')}`
    );
  }

  if (input.ops.foreshadows.length > 0) {
    const actions = input.ops.foreshadows.map(
      (item) => `${item.code} ${item.action === 'setup' ? '埋设' : item.action === 'payoff' ? '回收' : '放弃'}`
    );
    parts.push(`伏笔：${actions.join('；')}`);
  }

  if (input.ops.timelineAfter && typeof input.ops.timelineAfter === 'object') {
    const timeline = input.ops.timelineAfter as { day?: number; slot?: string };
    if (timeline.day !== undefined) {
      parts.push(`时间：推进至第${timeline.day}日${timeline.slot ? `·${timeline.slot}` : ''}`);
    }
  }

  if (newEntities.length > 0) {
    parts.push(
      `新增实体：${newEntities
        .map((item) => {
          const summary =
            item.profile && typeof item.profile.summary === 'string'
              ? item.profile.summary
              : '';
          return `${item.name}（${item.role ?? item.kind}${summary ? `：${summary}` : ''}）`;
        })
        .join('、')}`
    );
  }

  const terms = [
    ...input.ops.states.map((item) => nameOf(item.entityId)),
    ...newEntities.map((item) => item.name),
    ...conflicts.map((item) => item.event),
  ].filter(Boolean);
  if (input.content) {
    for (const sentence of input.content.split(/(?<=[。！？!?])|\n/)) {
      const clean = sentence.trim();
      if (clean.length < 8) continue;
      if (terms.some((term) => clean.includes(term))) {
        evidence.push(clean.slice(0, 120));
        if (evidence.length >= 3) break;
      }
    }
  }
  if (evidence.length > 0) {
    parts.push(`原文证据：${evidence.map((item) => `“${item}”`).join('；')}`);
  }

  if (parts.length === 1) parts.push('无状态变更');
  return parts.join('。') + '。';
}

export async function saveChapterDigest(
  db: AppDb,
  params: {
    workId: string;
    chapterId: string;
    chapterIdx: number;
    title?: string | null;
    ops: AppliedOps;
    changes: Changes;
    now: number;
  }
): Promise<string> {
  const entityIds = [
    ...new Set([
      ...params.ops.states.map((item) => item.entityId),
      ...(params.changes.fact_updates ?? []).map((item) => item.entity_id),
    ]),
  ].filter((id) => id && !id.startsWith('tmp_'));
  const entityRows =
    entityIds.length > 0
      ? await db
          .select({ id: entities.id, name: entities.name })
          .from(entities)
          .where(and(eq(entities.workId, params.workId), inArray(entities.id, entityIds)))
      : [];
  const entityNames = Object.fromEntries(entityRows.map((row) => [row.id, row.name]));
  const [contentRow] = await db
    .select({ content: chapterRevisions.content })
    .from(chapters)
    .innerJoin(chapterRevisions, eq(chapters.currentRevisionId, chapterRevisions.id))
    .where(and(eq(chapters.workId, params.workId), eq(chapters.id, params.chapterId)))
    .limit(1);
  const content = composeDigest({
    chapterIdx: params.chapterIdx,
    title: params.title,
    ops: params.ops,
    changes: params.changes,
    entityNames,
    content: contentRow?.content,
  });

  const existing = await db
    .select({ id: notes.id })
    .from(notes)
    .where(
      and(
        eq(notes.workId, params.workId),
        eq(notes.refId, params.chapterId),
        eq(notes.level, 'chapter')
      )
    )
    .limit(1);

  if (existing[0]) {
    await db.update(notes).set({ content }).where(eq(notes.id, existing[0].id));
    return existing[0].id;
  }

  const id = newId('note');
  await db.insert(notes).values({
    id,
    workId: params.workId,
    scope: 'work',
    refId: params.chapterId,
    level: 'chapter',
    content,
    tagsJson: JSON.stringify(['digest']),
    chapterIdx: params.chapterIdx,
    createdAt: params.now,
  });
  return id;
}

export async function loadDigestChain(
  db: AppDb,
  workId: string,
  chapterIdx: number,
  limit = 3
): Promise<{ chapterIdx: number; content: string }[]> {
  const rows = await db
    .select({ chapterIdx: notes.chapterIdx, content: notes.content })
    .from(notes)
    .where(
      and(
        eq(notes.workId, workId),
        eq(notes.level, 'chapter'),
        lte(notes.chapterIdx, chapterIdx)
      )
    )
    .orderBy(desc(notes.chapterIdx))
    .limit(limit);
  return rows.reverse().map((row) => ({ chapterIdx: row.chapterIdx ?? 0, content: row.content }));
}
