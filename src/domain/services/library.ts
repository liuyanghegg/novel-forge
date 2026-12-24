import { and, asc, eq } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { chapters, entities, foreshadows } from '@/db/schema';

export type LibraryEntry = {
  id: string;
  kind: string;
  name: string;
  summary: string;
  firstChapterIdx: number | null;
  chapterIdx?: number | null;
  status?: string;
};

/** 统一故事资料库：聚合实体档案、首次出场与伏笔关联章节。 */
export async function listLibraryEntries(db: AppDb, workId: string): Promise<LibraryEntry[]> {
  const entityRows = await db.select().from(entities).where(eq(entities.workId, workId)).orderBy(asc(entities.name));
  const entries: LibraryEntry[] = entityRows.map((entity) => {
    let summary = '还没有档案，点进去补充。';
    try {
      const profile = JSON.parse(entity.profileJson ?? '{}') as Record<string, unknown>;
      const pieces = [profile.desire, profile.fear, profile.voice, profile.appearance].filter((value): value is string => typeof value === 'string' && value.length > 0);
      if (pieces.length > 0) summary = pieces.join(' · ');
    } catch { /* 使用空档案提示 */ }
    return { id: entity.id, kind: entity.kind, name: entity.name, summary, firstChapterIdx: entity.firstChapterIdx ?? null };
  });
  const foreshadowRows = await db.select().from(foreshadows).where(eq(foreshadows.workId, workId)).orderBy(asc(foreshadows.code));
  entries.push(...foreshadowRows.map((row) => ({
    id: `foreshadow:${row.code}`,
    kind: 'foreshadow',
    name: row.code,
    summary: row.note || '伏笔',
    firstChapterIdx: row.setupChapterIdx ?? null,
    chapterIdx: row.payoffChapterIdx ?? null,
    status: row.status,
  })));
  return entries;
}

export async function findChapterForLibraryEntry(
  db: AppDb,
  workId: string,
  idx: number | null
): Promise<{ id: string; idx: number } | null> {
  if (!idx) return null;
  const rows = await db.select({ id: chapters.id, idx: chapters.idx }).from(chapters).where(and(eq(chapters.workId, workId), eq(chapters.idx, idx))).limit(1);
  return rows[0] ?? null;
}

export const LIBRARY_KIND_LABEL: Record<string, string> = {
  character: '人物', location: '地点', faction: '组织', item: '物品', secret: '秘密',
  conflict: '冲突', event: '剧情节点', oath: '誓约', foreshadow: '伏笔',
};
