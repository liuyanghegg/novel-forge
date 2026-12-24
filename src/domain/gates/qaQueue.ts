import { and, asc, desc, eq } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { newId } from '@/db/ids';
import { chapters, changeSets, gateReports, notes, qaJobs, works } from '@/db/schema';
import type { Changes } from '@/domain/protocol/changes';
import type { AntiAiRulebook } from '@/domain/rules/antiAi';
import { filterExempted } from '@/domain/services/exemptions';
import { saveChapterDigest } from '@/domain/services/digest';
import { indexChapterSemantics } from '@/domain/retrieval/semanticIndex';
import { countWords } from '@/lib/text';
import { persistSnapshot } from '@/domain/services/snapshotWriter';
import { runHeavyGate } from './heavy';

export type HeavyJobPayload = {
  chapterId: string;
  chapterIdx: number;
  revisionId: string | null;
  content: string;
  changes: Changes;
  draftHits: number | null;
};

export type QueueOptions = {
  workId: string;
  rulebook: AntiAiRulebook;
  maxAiFlavorHits?: number;
  limit?: number;
  now?: () => number;
};

export type QueueResult = {
  processed: number;
  passed: number;
  failed: number;
  circuitOpen: boolean;
};

export async function enqueueHeavyGate(
  db: AppDb,
  params: {
    workId: string;
    chapterId: string;
    chapterIdx: number;
    revisionId: string | null;
    content: string;
    changes: Changes;
    draftHits: number | null;
    now?: number;
  }
): Promise<string> {
  const id = newId('job');
  const payload: HeavyJobPayload = {
    chapterId: params.chapterId,
    chapterIdx: params.chapterIdx,
    revisionId: params.revisionId,
    content: params.content,
    changes: params.changes,
    draftHits: params.draftHits,
  };
  await db.insert(qaJobs).values({
    id,
    workId: params.workId,
    chapterId: params.chapterId,
    kind: 'heavy_gate',
    status: 'queued',
    attempts: 0,
    payloadJson: JSON.stringify(payload),
    createdAt: params.now ?? Date.now(),
  });
  return id;
}

/**
 * 串行消费队列。重量门禁失败不删正文，只把章节降级为 pending_qa_blocked，
 * 下一章读快照时会自动跳过它。
 */
export async function countQueuedJobs(db: AppDb, workId: string): Promise<number> {
  const rows = await db
    .select({ id: qaJobs.id })
    .from(qaJobs)
    .where(and(eq(qaJobs.workId, workId), eq(qaJobs.status, 'queued')));
  return rows.length;
}

export async function processQueue(db: AppDb, options: QueueOptions): Promise<QueueResult> {
  const now = options.now ?? Date.now;
  const jobs = await db
    .select()
    .from(qaJobs)
    .where(and(eq(qaJobs.workId, options.workId), eq(qaJobs.status, 'queued')))
    .orderBy(asc(qaJobs.createdAt))
    .limit(options.limit ?? 5);

  let passed = 0;
  let failed = 0;
  let processed = 0;

  for (const job of jobs) {
    await db
      .update(qaJobs)
      .set({ status: 'running', attempts: (job.attempts ?? 0) + 1 })
      .where(eq(qaJobs.id, job.id));

    try {
      const payload = JSON.parse(job.payloadJson ?? '{}') as HeavyJobPayload;
      const words = countWords(payload.content);
      const baselineHits = options.rulebook.thresholds?.heavy_max ?? 8;
      // AI 味上限与新增实体上限都按千字缩放，短章不变、长章不因体量必然超。
      const maxAiFlavorHits =
        options.maxAiFlavorHits ?? Math.max(8, Math.ceil((words / 1000) * baselineHits));
      const unknownEntityLimit = Math.max(5, Math.ceil((words / 1000) * 5));
      const workRow = await db
        .select({ protagonist: works.protagonist })
        .from(works)
        .where(eq(works.id, options.workId))
        .limit(1);
      const result = await runHeavyGate({
        db,
        workId: options.workId,
        protagonistName: workRow[0]?.protagonist ?? null,
        chapterId: payload.chapterId,
        chapterIdx: payload.chapterIdx,
        content: payload.content,
        changes: payload.changes,
        rulebook: options.rulebook,
        maxAiFlavorHits,
        unknownEntityLimit,
        draftHits: payload.draftHits,
      });

      const reportId = newId('gate');
      const filtered = await filterExempted(db, {
        workId: options.workId,
        chapterIdx: payload.chapterIdx,
        failures: result.failures,
      });
      const gatePassed = filtered.failures.length === 0;

      await db.insert(gateReports).values({
        id: reportId,
        chapterId: payload.chapterId,
        revisionId: payload.revisionId,
        phase: 'heavy',
        passed: gatePassed ? 1 : 0,
        failuresJson: JSON.stringify(filtered.failures),
        metricsJson: JSON.stringify({
          ...result.metrics,
          exempted: filtered.exempted.map((item) => item.code),
        }),
        createdAt: now(),
      });

      if (gatePassed) {
        await db.transaction(async (tx) => {
          const txDb = tx as unknown as AppDb;
          await txDb
            .update(changeSets)
            .set({ status: 'applied', gateReportId: reportId })
            .where(eq(changeSets.chapterId, payload.chapterId));
          await txDb
            .update(chapters)
            .set({ status: 'canonical', qaPassedAt: now() })
            .where(eq(chapters.id, payload.chapterId));
          // 章节升为 canonical 后重新物化，本章状态从此进入快照。
          await persistSnapshot(txDb, {
            workId: options.workId,
            chapterId: payload.chapterId,
            chapterIdx: payload.chapterIdx,
            now: now(),
          });
          const landed = await txDb
            .select({ payloadJson: changeSets.payloadJson, opsJson: changeSets.appliedOpsJson })
            .from(changeSets)
            .where(eq(changeSets.chapterId, payload.chapterId))
            .limit(1);
          if (landed[0]?.opsJson) {
            await saveChapterDigest(txDb, {
              workId: options.workId,
              chapterId: payload.chapterId,
              chapterIdx: payload.chapterIdx,
              ops: JSON.parse(landed[0].opsJson),
              changes: JSON.parse(landed[0].payloadJson),
              now: now(),
            });
          }
        });
        try {
          await indexChapterSemantics(db, {
            workId: options.workId,
            chapterId: payload.chapterId,
            chapterIdx: payload.chapterIdx,
          });
        } catch {
          // 索引失败不改变 canonical 结论，后续可整本重建。
        }
        passed += 1;
      } else {
        await db
          .update(changeSets)
          .set({ status: 'rejected', gateReportId: reportId })
          .where(eq(changeSets.chapterId, payload.chapterId));
        await db
          .update(chapters)
          .set({ status: 'pending_qa_blocked' })
          .where(eq(chapters.id, payload.chapterId));
        // 失败章不该留下摘要，否则摘要链会把未认证的剧情当成事实。
        await db
          .delete(notes)
          .where(and(eq(notes.workId, options.workId), eq(notes.refId, payload.chapterId)));
        failed += 1;
      }

      await db
        .update(qaJobs)
        .set({
          status: 'done',
          resultJson: JSON.stringify({ passed: passed, failures: filtered.failures }),
          finishedAt: now(),
        })
        .where(eq(qaJobs.id, job.id));
    } catch (error) {
      await db
        .update(qaJobs)
        .set({
          status: 'failed',
          resultJson: JSON.stringify({
            error: error instanceof Error ? error.message : String(error),
          }),
          finishedAt: now(),
        })
        .where(eq(qaJobs.id, job.id));
      failed += 1;
    }

    processed += 1;
  }

  return {
    processed,
    passed,
    failed,
    circuitOpen: await isCircuitOpen(db, options.workId),
  };
}

/** 连续三章重量门禁失败就停下，避免带着错误继续往后写。 */
export async function isCircuitOpen(db: AppDb, workId: string): Promise<boolean> {
  const recent = await db
    .select({ passed: gateReports.passed })
    .from(gateReports)
    .innerJoin(chapters, eq(gateReports.chapterId, chapters.id))
    .where(and(eq(chapters.workId, workId), eq(gateReports.phase, 'heavy')))
    .orderBy(desc(gateReports.createdAt))
    .limit(3);

  return recent.length === 3 && recent.every((row) => row.passed === 0);
}
