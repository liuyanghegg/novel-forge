import { eq, sql } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { newId } from '@/db/ids';
import { chapterBlueprints, chapterRevisions, chapters } from '@/db/schema';
import type { BlueprintEntity } from '@/db/repos/blueprints';
import { hashText } from '@/lib/hash';
import { countWords } from '@/lib/text';

export type EditorBlueprint = {
  id: string;
  chapterId: string;
  version: number;
  goal: string;
  beats: string[];
  entities: BlueprintEntity[];
};

/** 当前生效蓝图，供作者确认与编辑。 */
export async function getEditorBlueprint(db: AppDb, chapterId: string): Promise<EditorBlueprint | null> {
  const rows = await db
    .select()
    .from(chapterBlueprints)
    .where(eq(chapterBlueprints.chapterId, chapterId))
    .orderBy(sql`${chapterBlueprints.version} DESC`)
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  let beats: string[] = [];
  let entities: BlueprintEntity[] = [];
  try {
    const parsed = JSON.parse(row.sceneBeatsJson) as { beat?: string }[];
    beats = parsed.map((item) => item.beat ?? '').filter(Boolean);
  } catch { /* 保留空节拍 */ }
  try {
    entities = JSON.parse(row.entitiesJson ?? '[]') as BlueprintEntity[];
  } catch { /* 保留空实体 */ }
  return { id: row.id, chapterId, version: row.version, goal: row.goal, beats, entities };
}

/** 保存为新的蓝图版本，保留历史版本供回溯。 */
export async function saveEditorBlueprint(
  db: AppDb,
  input: { chapterId: string; goal: string; beats: string[]; entities: BlueprintEntity[]; targetWords?: number }
): Promise<number> {
  const latest = await db
    .select({ version: chapterBlueprints.version, targetWords: chapterBlueprints.targetWords })
    .from(chapterBlueprints)
    .where(eq(chapterBlueprints.chapterId, input.chapterId))
    .orderBy(sql`${chapterBlueprints.version} DESC`)
    .limit(1);
  const version = (latest[0]?.version ?? 0) + 1;
  await db.transaction(async (tx) => {
    await tx.update(chapterBlueprints).set({ isActive: 0 }).where(eq(chapterBlueprints.chapterId, input.chapterId));
    await tx.insert(chapterBlueprints).values({
      id: newId('bp'),
      chapterId: input.chapterId,
      version,
      goal: input.goal.trim(),
      sceneBeatsJson: JSON.stringify(input.beats.filter(Boolean).map((beat, index) => ({ idx: index + 1, beat }))),
      entitiesJson: JSON.stringify(input.entities),
      mustAppearJson: JSON.stringify(input.entities.map((entity) => entity.name).filter(Boolean)),
      targetWords: input.targetWords ?? latest[0]?.targetWords ?? null,
      createdAt: Date.now(),
      isActive: 1,
    });
  });
  return version;
}

/** 手工修改与 AI 候选采用都产生新修订，不覆盖原正文。 */
export async function saveChapterEdit(
  db: AppDb,
  input: { chapterId: string; content: string; source?: 'manual-edit' | 'ai-candidate'; parentRevisionId?: string }
): Promise<{ revisionId: string; version: number; words: number }> {
  const content = input.content.trim();
  if (!content) throw new Error('正文不能为空');
  const chapterRows = await db.select().from(chapters).where(eq(chapters.id, input.chapterId)).limit(1);
  const chapter = chapterRows[0];
  if (!chapter) throw new Error('章节不存在');
  const maxRows = await db
    .select({ maxVersion: sql<number>`COALESCE(MAX(${chapterRevisions.version}), 0)` })
    .from(chapterRevisions)
    .where(eq(chapterRevisions.chapterId, input.chapterId));
  const version = Number(maxRows[0]?.maxVersion ?? 0) + 1;
  const revisionId = newId('rev');
  const words = countWords(content);
  await db.transaction(async (tx) => {
    await tx.insert(chapterRevisions).values({
      id: revisionId,
      chapterId: input.chapterId,
      version,
      content,
      contentHash: hashText(content),
      source: input.source ?? 'manual-edit',
      parentRevisionId: input.parentRevisionId ?? chapter.currentRevisionId ?? null,
      changesJson: JSON.stringify({}),
      createdAt: Date.now(),
    });
    await tx.update(chapters).set({
      currentRevisionId: revisionId,
      wordCount: words,
      status: chapter.status === 'canonical' ? 'canonical' : 'draft_ready',
    }).where(eq(chapters.id, input.chapterId));
  });
  return { revisionId, version, words };
}

export function replaceTextSelection(
  original: string,
  start: number,
  end: number,
  replacement: string
): string {
  if (start < 0 || end < start || end > original.length) throw new Error('选区无效');
  return `${original.slice(0, start)}${replacement}${original.slice(end)}`;
}
