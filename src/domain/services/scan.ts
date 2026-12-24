import { and, asc, eq, inArray } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { chapterRevisions, chapters } from '@/db/schema';
import type { GateFailure } from '@/domain/gates/light';
import { runHeavyGate } from '@/domain/gates/heavy';
import type { Changes } from '@/domain/protocol/changes';
import type { AntiAiRulebook } from '@/domain/rules/antiAi';

export type ScanFinding = {
  chapterId: string;
  idx: number;
  failures: GateFailure[];
};

export type ScanResult = {
  scanned: number;
  findings: ScanFinding[];
};

/**
 * 全书体检：对已落地章节逐个重跑重量门禁，只报告不修改。
 * 改完设定后跑一次，能直接得到受影响的章节号。
 */
export async function scanWork(
  db: AppDb,
  workId: string,
  rulebook: AntiAiRulebook,
  options: { maxAiFlavorHits?: number } = {}
): Promise<ScanResult> {
  const rows = await db
    .select({ id: chapters.id, idx: chapters.idx, revisionId: chapters.canonicalRevisionId })
    .from(chapters)
    .where(
      and(
        eq(chapters.workId, workId),
        inArray(chapters.status, ['canonical', 'pending_qa', 'pending_qa_blocked'])
      )
    )
    .orderBy(asc(chapters.idx));

  const findings: ScanFinding[] = [];
  let scanned = 0;

  for (const row of rows) {
    if (!row.revisionId) continue;
    const revision = await db
      .select({ content: chapterRevisions.content, changesJson: chapterRevisions.changesJson })
      .from(chapterRevisions)
      .where(eq(chapterRevisions.id, row.revisionId))
      .limit(1);
    const source = revision[0];
    if (!source?.changesJson) continue;

    let changes: Changes;
    try {
      changes = JSON.parse(source.changesJson) as Changes;
    } catch {
      continue;
    }

    scanned += 1;
    const result = await runHeavyGate({
      db,
      workId,
      chapterId: row.id,
      chapterIdx: row.idx,
      content: source.content,
      changes,
      rulebook,
      maxAiFlavorHits: options.maxAiFlavorHits ?? 8,
    });

    if (!result.passed) {
      findings.push({ chapterId: row.id, idx: row.idx, failures: result.failures });
    }
  }

  return { scanned, findings };
}