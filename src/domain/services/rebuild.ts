import { and, asc, eq } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { chapters } from '@/db/schema';
import { persistSnapshot } from './snapshotWriter';

export type RebuildResult = {
  rebuilt: { idx: number; hash: string }[];
};

/**
 * 按 canonical 章节顺序重算快照。快照是 entity_states 的投影，
 * 所以只要状态表没被破坏，重建结果必须与增量写入一致。
 */
export async function rebuildSnapshots(
  db: AppDb,
  workId: string,
  options: { upto?: number; now?: () => number } = {}
): Promise<RebuildResult> {
  const now = options.now ?? Date.now;
  const rows = await db
    .select({ id: chapters.id, idx: chapters.idx })
    .from(chapters)
    .where(and(eq(chapters.workId, workId), eq(chapters.status, 'canonical')))
    .orderBy(asc(chapters.idx));

  const targets = rows.filter((row) => options.upto === undefined || row.idx <= options.upto);
  const rebuilt: { idx: number; hash: string }[] = [];

  for (const row of targets) {
    const snapshot = await persistSnapshot(db, {
      workId,
      chapterId: row.id,
      chapterIdx: row.idx,
      now: now(),
    });
    rebuilt.push({ idx: row.idx, hash: snapshot.hash });
  }

  return { rebuilt };
}