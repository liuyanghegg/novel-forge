import { and, asc, eq, inArray } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { chapterRevisions, chapters, entities } from '@/db/schema';

export type ImpactReason =
  | { kind: 'entity_mentioned'; detail: string }
  | { kind: 'state_changed_before'; detail: string }
  | { kind: 'blueprint_changed'; detail: string }
  | { kind: 'foreshadow_touched'; detail: string };

export type ImpactFinding = {
  chapterId: string;
  idx: number;
  status: string;
  reasons: ImpactReason[];
};

export type ImpactParams = {
  /** 被修改的实体 ID（改状态、改档案）。 */
  entityIds?: string[];
  /** 直接按名字匹配（新实体或从工具参数拿到名字的场景）。 */
  entityNames?: string[];
  /** 被推进/修改的伏笔 code。 */
  foreshadowCodes?: string[];
  /** 蓝图被改的章节 ID。 */
  blueprintChapterId?: string;
  /** 状态从这一章开始变化，之后的章节快照都基于旧值。 */
  stateChangedAtChapterIdx?: number;
};

function reasonText(reason: ImpactReason): string {
  switch (reason.kind) {
    case 'entity_mentioned':
      return `正文提到「${reason.detail}」`;
    case 'state_changed_before':
      return `快照基于第 ${reason.detail} 章之前的旧状态`;
    case 'blueprint_changed':
      return '本章蓝图已修改';
    case 'foreshadow_touched':
      return `伏笔「${reason.detail}」有变更`;
  }
}

export function describeImpact(finding: ImpactFinding): string {
  return `第${finding.idx}章：${finding.reasons.map(reasonText).join('；')}`;
}

/**
 * 改动传播：给定这次改了哪些实体/伏笔/蓝图，找出后续需要联动检查的章节。
 * 只做“找出来”，不自动改；改还是不改由用户决定。
 */
export async function analyzeImpact(
  db: AppDb,
  workId: string,
  params: ImpactParams
): Promise<ImpactFinding[]> {
  const names = new Set<string>();
  for (const name of params.entityNames ?? []) {
    if (name.trim()) names.add(name.trim());
  }

  const entityIds = params.entityIds ?? [];
  if (entityIds.length > 0) {
    const rows = await db
      .select({ name: entities.name, aliasesJson: entities.aliasesJson })
      .from(entities)
      .where(and(eq(entities.workId, workId), inArray(entities.id, entityIds)));
    for (const row of rows) {
      names.add(row.name);
      try {
        const aliases = JSON.parse(row.aliasesJson ?? '[]') as string[];
        for (const alias of aliases) if (alias.trim()) names.add(alias.trim());
      } catch {
        // 别名解析失败就只用主名
      }
    }
  }

  const codeSet = new Set((params.foreshadowCodes ?? []).filter((code) => code.trim()));

  if (names.size === 0 && codeSet.size === 0 && !params.blueprintChapterId && params.stateChangedAtChapterIdx === undefined) {
    return [];
  }

  const chapterRows = await db
    .select({ id: chapters.id, idx: chapters.idx, status: chapters.status, revisionId: chapters.canonicalRevisionId })
    .from(chapters)
    .where(eq(chapters.workId, workId))
    .orderBy(asc(chapters.idx));

  const revisionIds = chapterRows
    .map((row) => row.revisionId)
    .filter((id): id is string => typeof id === 'string');
  const contentById = new Map<string, string>();
  if (revisionIds.length > 0) {
    const revisions = await db
      .select({ id: chapterRevisions.id, content: chapterRevisions.content })
      .from(chapterRevisions)
      .where(inArray(chapterRevisions.id, revisionIds));
    for (const row of revisions) contentById.set(row.id, row.content);
  }

  const findings: ImpactFinding[] = [];
  for (const chapter of chapterRows) {
    const reasons: ImpactReason[] = [];
    const content = chapter.revisionId ? contentById.get(chapter.revisionId) ?? '' : '';

    if (params.blueprintChapterId === chapter.id) {
      reasons.push({ kind: 'blueprint_changed', detail: String(chapter.idx) });
    }

    for (const name of names) {
      if (content.includes(name)) {
        reasons.push({ kind: 'entity_mentioned', detail: name });
      }
    }

    if (
      params.stateChangedAtChapterIdx !== undefined &&
      chapter.idx > params.stateChangedAtChapterIdx &&
      names.size > 0
    ) {
      reasons.push({ kind: 'state_changed_before', detail: String(params.stateChangedAtChapterIdx) });
    }

    for (const code of codeSet) {
      if (content.includes(code)) {
        reasons.push({ kind: 'foreshadow_touched', detail: code });
      }
    }

    if (reasons.length > 0) {
      findings.push({ chapterId: chapter.id, idx: chapter.idx, status: chapter.status, reasons });
    }
  }

  return findings;
}