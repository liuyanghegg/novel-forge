import { and, eq } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { chapterBlueprints, chapters } from '@/db/schema';

export type BlueprintEntity = { name: string; kind: string; role: string; change: string };

export type ChapterBlueprintRow = {
  chapterId: string;
  idx: number;
  title: string | null;
  status: string;
  goal: string | null;
  entities: BlueprintEntity[];
  beats: string[];
};

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** 每章最新生效蓝图，用于审阅框架后再写正文。 */
export async function listChapterBlueprints(
  db: AppDb,
  workId: string
): Promise<ChapterBlueprintRow[]> {
  const rows = await db
    .select({
      chapterId: chapters.id,
      idx: chapters.idx,
      title: chapters.title,
      status: chapters.status,
      goal: chapterBlueprints.goal,
      entitiesJson: chapterBlueprints.entitiesJson,
      sceneBeatsJson: chapterBlueprints.sceneBeatsJson,
    })
    .from(chapters)
    .leftJoin(
      chapterBlueprints,
      and(eq(chapterBlueprints.chapterId, chapters.id), eq(chapterBlueprints.isActive, 1))
    )
    .where(eq(chapters.workId, workId))
    .orderBy(chapters.idx);

  return rows.map((row) => ({
    chapterId: row.chapterId,
    idx: row.idx,
    title: row.title,
    status: row.status,
    goal: row.goal ?? null,
    entities: parseJson<BlueprintEntity[]>(row.entitiesJson, []),
    beats: parseJson<{ beat?: string }[]>(row.sceneBeatsJson, [])
      .map((item) => (typeof item.beat === 'string' ? item.beat : ''))
      .filter(Boolean),
  }));
}