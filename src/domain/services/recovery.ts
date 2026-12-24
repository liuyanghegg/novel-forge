import { and, desc, eq } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { pipelineRuns } from '@/db/schema';

export type InterruptedRun = {
  id: string;
  stage: string;
  startedAt: number | null;
  attempt: number | null;
};

/**
 * 上次生成中途被杀（App 退出、进程回收）时，run 会停在 running。
 * 下次启动流水线前把它标记为 interrupted，交给 UI 提示用户。
 */
export async function markStaleRunsInterrupted(db: AppDb, chapterId: string): Promise<number> {
  const stale = await db
    .select({ id: pipelineRuns.id })
    .from(pipelineRuns)
    .where(and(eq(pipelineRuns.chapterId, chapterId), eq(pipelineRuns.status, 'running')));

  if (stale.length === 0) return 0;

  for (const row of stale) {
    await db.update(pipelineRuns).set({ status: 'interrupted' }).where(eq(pipelineRuns.id, row.id));
  }
  return stale.length;
}

export async function findInterruptedRuns(
  db: AppDb,
  chapterId: string
): Promise<InterruptedRun[]> {
  return db
    .select({
      id: pipelineRuns.id,
      stage: pipelineRuns.stage,
      startedAt: pipelineRuns.startedAt,
      attempt: pipelineRuns.attempt,
    })
    .from(pipelineRuns)
    .where(and(eq(pipelineRuns.chapterId, chapterId), eq(pipelineRuns.status, 'interrupted')))
    .orderBy(desc(pipelineRuns.startedAt));
}

export async function dismissInterruptedRuns(db: AppDb, chapterId: string): Promise<void> {
  await db
    .update(pipelineRuns)
    .set({ status: 'aborted' })
    .where(and(eq(pipelineRuns.chapterId, chapterId), eq(pipelineRuns.status, 'interrupted')));
}