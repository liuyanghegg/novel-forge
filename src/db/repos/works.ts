import { asc, desc, eq, inArray } from 'drizzle-orm';
import { withLock } from '@/lib/lock';
import type { AppDb } from '@/db/client';
import { newId } from '@/db/ids';
import {
  changeSets,
  chapterBlueprints,
  chapterRevisions,
  chapters,
  checkpoints,
  entities,
  entityStates,
  exemptions,
  factSnapshots,
  foreshadows,
  gateReports,
  notes,
  pipelineRuns,
  qaJobs,
  volumes,
  workStates,
  works,
} from '@/db/schema';

export type CreateWorkInput = {
  title: string;
  genre?: string;
  targetWords?: number;
  premise?: string;
  protagonist?: string;
  inspiration?: string;
  planChapters?: number;
  narrativePerson?: 'first' | 'third';
  narrativeVoice?: 'limited' | 'omniscient';
  hardRules?: string[];
  styleJson?: string;
  styleSample?: string;
  isShort?: number;
};

export type CreatedWork = {
  workId: string;
  volumeId: string;
  chapterId: string;
};

const OPENING_BEATS = [
  { idx: 1, beat: '主角在熟悉场景中暴露当前困境' },
  { idx: 2, beat: '一件意外之物或一个意外之人打破平衡' },
  { idx: 3, beat: '主角做出第一个选择，留下钩子' },
];

export async function createWork(db: AppDb, input: CreateWorkInput): Promise<CreatedWork> {
  const now = Date.now();
  const workId = newId('wk');
  const volumeId = newId('vol');
  const chapterId = newId('ch');
  const blueprintId = newId('bp');
  const targetWords = input.targetWords ?? 3000;

  await db.transaction(async (tx) => {
    await tx.insert(works).values({
      id: workId,
      title: input.title,
      genre: input.genre ?? 'xuanhuan',
      premise: input.premise ?? null,
      protagonist: input.protagonist ?? null,
      inspiration: input.inspiration ?? null,
      planChapters: input.planChapters ?? null,
      narrativePerson: input.narrativePerson ?? 'third',
      narrativeVoice: input.narrativeVoice ?? 'limited',
      styleSample: input.styleSample ?? null,
      styleJson: input.styleJson ?? null,
      hardRulesJson: JSON.stringify(input.hardRules ?? []),
      targetWordsPerChapter: targetWords,
      isShort: input.isShort ?? 0,
      createdAt: now,
      updatedAt: now,
    });
    await tx.insert(volumes).values({
      id: volumeId,
      workId,
      idx: 1,
      title: '第一卷',
      state: 'active',
    });
    await tx.insert(chapters).values({
      id: chapterId,
      workId,
      volumeId,
      idx: 1,
      title: '第1章',
      status: 'blueprint_ready',
    });
    await tx.insert(chapterBlueprints).values({
      id: blueprintId,
      chapterId,
      version: 1,
      goal: '开场：建立主角处境与第一个悬念',
      sceneBeatsJson: JSON.stringify(OPENING_BEATS),
      mustAppearJson: '[]',
      targetWords,
      createdAt: now,
      isActive: 1,
    });
  });

  return { workId, volumeId, chapterId };
}

export async function listWorks(db: AppDb) {
  // 书架按最近更新排序：刚改过的书在最上面。
  return db
    .select({ id: works.id, title: works.title, genre: works.genre })
    .from(works)
    .orderBy(desc(works.updatedAt));
}

export async function getWork(db: AppDb, workId: string) {
  const rows = await db.select().from(works).where(eq(works.id, workId)).limit(1);
  return rows[0] ?? null;
}

/** 删除作品及其全部关联数据；先按依赖顺序清子表，避免残留孤儿行。 */
export async function deleteWork(db: AppDb, workId: string): Promise<void> {
  const chapterRows = await db
    .select({ id: chapters.id })
    .from(chapters)
    .where(eq(chapters.workId, workId));
  const chapterIds = chapterRows.map((row) => row.id);

  await db.transaction(async (tx) => {
    if (chapterIds.length > 0) {
      await tx.delete(chapterBlueprints).where(inArray(chapterBlueprints.chapterId, chapterIds));
      await tx.delete(chapterRevisions).where(inArray(chapterRevisions.chapterId, chapterIds));
      await tx.delete(changeSets).where(inArray(changeSets.chapterId, chapterIds));
      await tx.delete(gateReports).where(inArray(gateReports.chapterId, chapterIds));
      await tx.delete(qaJobs).where(inArray(qaJobs.chapterId, chapterIds));
      await tx.delete(pipelineRuns).where(inArray(pipelineRuns.chapterId, chapterIds));
      await tx.delete(checkpoints).where(inArray(checkpoints.chapterId, chapterIds));
    }
    await tx.delete(checkpoints).where(eq(checkpoints.workId, workId));
    await tx.delete(qaJobs).where(eq(qaJobs.workId, workId));

    const entityRows = await tx
      .select({ id: entities.id })
      .from(entities)
      .where(eq(entities.workId, workId));
    const entityIds = entityRows.map((row) => row.id);
    if (entityIds.length > 0) {
      await tx.delete(entityStates).where(inArray(entityStates.entityId, entityIds));
    }
    await tx.delete(entities).where(eq(entities.workId, workId));
    await tx.delete(foreshadows).where(eq(foreshadows.workId, workId));
    await tx.delete(factSnapshots).where(eq(factSnapshots.workId, workId));
    await tx.delete(notes).where(eq(notes.workId, workId));
    await tx.delete(workStates).where(eq(workStates.workId, workId));
    await tx.delete(exemptions).where(eq(exemptions.workId, workId));
    await tx.delete(chapters).where(eq(chapters.workId, workId));
    await tx.delete(volumes).where(eq(volumes.workId, workId));
    await tx.delete(works).where(eq(works.id, workId));
  });
}

export async function listChapterRevisions(db: AppDb, chapterId: string) {
  return db
    .select({
      id: chapterRevisions.id,
      version: chapterRevisions.version,
      source: chapterRevisions.source,
      aiFlavorHits: chapterRevisions.aiFlavorHits,
      content: chapterRevisions.content,
      createdAt: chapterRevisions.createdAt,
    })
    .from(chapterRevisions)
    .where(eq(chapterRevisions.chapterId, chapterId))
    .orderBy(desc(chapterRevisions.version));
}

export type UpdateWorkSettingsInput = {
  title?: string;
  genre?: string;
  premise?: string;
  protagonist?: string;
  inspiration?: string;
  planChapters?: number;
  narrativePerson?: 'first' | 'third';
  narrativeVoice?: 'limited' | 'omniscient';
  styleJson?: string;
  styleSample?: string;
  genrePackId?: string;
  goal?: string;
  goalPaused?: number;
  isShort?: number;
  hardRules?: string[];
  targetWords?: number;
};

/** 只更新传入的字段，没传的保持原值，避免设置页局部保存时把其他字段冲掉。 */
export async function updateWorkSettings(
  db: AppDb,
  workId: string,
  input: UpdateWorkSettingsInput
): Promise<void> {
  await db
    .update(works)
    .set({
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.genre !== undefined ? { genre: input.genre } : {}),
      ...(input.premise !== undefined ? { premise: input.premise } : {}),
      ...(input.protagonist !== undefined ? { protagonist: input.protagonist } : {}),
      ...(input.inspiration !== undefined ? { inspiration: input.inspiration } : {}),
      ...(input.planChapters !== undefined ? { planChapters: input.planChapters } : {}),
      ...(input.narrativePerson !== undefined ? { narrativePerson: input.narrativePerson } : {}),
      ...(input.narrativeVoice !== undefined ? { narrativeVoice: input.narrativeVoice } : {}),
      ...(input.styleJson !== undefined ? { styleJson: input.styleJson } : {}),
      ...(input.styleSample !== undefined ? { styleSample: input.styleSample } : {}),
      ...(input.genrePackId !== undefined ? { genrePackId: input.genrePackId } : {}),
      ...(input.goal !== undefined ? { goal: input.goal } : {}),
      ...(input.goalPaused !== undefined ? { goalPaused: input.goalPaused } : {}),
      ...(input.isShort !== undefined ? { isShort: input.isShort } : {}),
      ...(input.hardRules !== undefined ? { hardRulesJson: JSON.stringify(input.hardRules) } : {}),
      ...(input.targetWords !== undefined ? { targetWordsPerChapter: input.targetWords } : {}),
      updatedAt: Date.now(),
    })
    .where(eq(works.id, workId));
}

export async function listChapters(db: AppDb, workId: string) {
  return db
    .select({
      id: chapters.id,
      idx: chapters.idx,
      title: chapters.title,
      status: chapters.status,
      wordCount: chapters.wordCount,
    })
    .from(chapters)
    .where(eq(chapters.workId, workId))
    .orderBy(asc(chapters.idx));
}

export async function updateChapterTitle(
  db: AppDb,
  chapterId: string,
  title: string
): Promise<void> {
  await db
    .update(chapters)
    .set({ title: title.trim() || null })
    .where(eq(chapters.id, chapterId));
}

export async function getChapter(db: AppDb, chapterId: string) {
  const rows = await db.select().from(chapters).where(eq(chapters.id, chapterId)).limit(1);
  return rows[0] ?? null;
}

export async function getLatestChapter(db: AppDb, workId: string) {
  const rows = await db
    .select()
    .from(chapters)
    .where(eq(chapters.workId, workId))
    .orderBy(desc(chapters.idx))
    .limit(1);
  return rows[0] ?? null;
}

export async function createNextChapter(
  db: AppDb,
  workId: string
): Promise<{ chapterId: string; idx: number }> {
  // 「取最大序号 + 插入」必须串行：并发调用会算到同一个 idx。
  return withLock(`work-chapter:${workId}`, async () => {
  const existing = await db
    .select({ idx: chapters.idx, volumeId: chapters.volumeId })
    .from(chapters)
    .where(eq(chapters.workId, workId))
    .orderBy(desc(chapters.idx))
    .limit(1);

  const last = existing[0];
  const nextIdx = (last?.idx ?? 0) + 1;
  const volumeRows = await db
    .select({ id: volumes.id })
    .from(volumes)
    .where(eq(volumes.workId, workId))
    .limit(1);

  const workRows = await db
    .select({ targetWords: works.targetWordsPerChapter })
    .from(works)
    .where(eq(works.id, workId))
    .limit(1);

  const now = Date.now();
  const chapterId = newId('ch');
  const targetWords = workRows[0]?.targetWords ?? 3000;

  await db.transaction(async (tx) => {
    await tx.insert(chapters).values({
      id: chapterId,
      workId,
      volumeId: last?.volumeId ?? volumeRows[0]?.id ?? null,
      idx: nextIdx,
      title: `第${nextIdx}章`,
      status: 'blueprint_ready',
    });
    await tx.insert(chapterBlueprints).values({
      id: newId('bp'),
      chapterId,
      version: 1,
      goal: '承接上一章结尾的悬念，推进主线并留下新的期待',
      sceneBeatsJson: JSON.stringify(OPENING_BEATS),
      mustAppearJson: '[]',
      targetWords,
      createdAt: now,
      isActive: 1,
    });
  });

  return { chapterId, idx: nextIdx };
  });
}

export async function latestCanonicalRevisionId(db: AppDb, chapterId: string): Promise<string | null> {
  const rows = await db
    .select({ revisionId: chapters.canonicalRevisionId })
    .from(chapters)
    .where(eq(chapters.id, chapterId))
    .limit(1);
  return rows[0]?.revisionId ?? null;
}

export async function getRevisionContent(db: AppDb, revisionId: string): Promise<string | null> {
  const rows = await db
    .select({ content: chapterRevisions.content })
    .from(chapterRevisions)
    .where(eq(chapterRevisions.id, revisionId))
    .limit(1);
  return rows[0]?.content ?? null;
}