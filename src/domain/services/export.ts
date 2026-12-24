import { desc, eq, inArray } from 'drizzle-orm';
import * as FileSystem from 'expo-file-system/legacy';
import type { AppDb } from '@/db/client';
import { chapters, checkpoints, gateReports, toolCalls } from '@/db/schema';
import { redactSecrets } from '@/lib/redact';

export type AuditExport = {
  exportedAt: string;
  workId: string;
  chapters: { id: string; idx: number; status: string; wordCount: number | null }[];
  gateReports: {
    chapterId: string;
    phase: string;
    passed: number;
    failures: unknown;
    metrics: unknown;
    createdAt: number;
  }[];
  toolCalls: {
    toolName: string;
    decision: string | null;
    status: string | null;
    durationMs: number | null;
    error: string | null;
    createdAt: number | null;
  }[];
  checkpoints: { id: string; kind: string; createdAt: number; sizeBytes: number | null }[];
};

/** 只导出流程与门禁元数据，不含正文、不含 Key。 */
export async function buildAuditExport(db: AppDb, workId: string): Promise<AuditExport> {
  const chapterRows = await db
    .select({
      id: chapters.id,
      idx: chapters.idx,
      status: chapters.status,
      wordCount: chapters.wordCount,
    })
    .from(chapters)
    .where(eq(chapters.workId, workId));

  const chapterIds = chapterRows.map((row) => row.id);

  const gateRows = chapterIds.length
    ? await db
        .select({
          chapterId: gateReports.chapterId,
          phase: gateReports.phase,
          passed: gateReports.passed,
          failuresJson: gateReports.failuresJson,
          metricsJson: gateReports.metricsJson,
          createdAt: gateReports.createdAt,
        })
        .from(gateReports)
        .where(inArray(gateReports.chapterId, chapterIds))
        .orderBy(desc(gateReports.createdAt))
    : [];

  const callRows = await db
    .select({
      toolName: toolCalls.toolName,
      decision: toolCalls.decision,
      status: toolCalls.status,
      durationMs: toolCalls.durationMs,
      error: toolCalls.error,
      createdAt: toolCalls.createdAt,
    })
    .from(toolCalls)
    .orderBy(desc(toolCalls.createdAt))
    .limit(500);

  const checkpointRows = await db
    .select({
      id: checkpoints.id,
      kind: checkpoints.kind,
      createdAt: checkpoints.createdAt,
      sizeBytes: checkpoints.sizeBytes,
    })
    .from(checkpoints)
    .where(eq(checkpoints.workId, workId));

  return {
    exportedAt: new Date().toISOString(),
    workId,
    chapters: chapterRows,
    gateReports: gateRows.map((row) => ({
      chapterId: row.chapterId,
      phase: row.phase,
      passed: row.passed,
      failures: row.failuresJson ? JSON.parse(row.failuresJson) : null,
      metrics: row.metricsJson ? JSON.parse(row.metricsJson) : null,
      createdAt: row.createdAt,
    })),
    toolCalls: callRows,
    checkpoints: checkpointRows,
  };
}

export async function writeAuditExport(db: AppDb, workId: string): Promise<{ uri: string; bytes: number }> {
  const payload = await buildAuditExport(db, workId);
  const json = redactSecrets(JSON.stringify(payload, null, 2));

  const root = FileSystem.documentDirectory;
  if (!root) throw new Error('文件系统不可用');
  const dir = `${root}exports/`;
  const info = await FileSystem.getInfoAsync(dir);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  }

  const uri = `${dir}audit-${Date.now()}.json`;
  await FileSystem.writeAsStringAsync(uri, json);
  return { uri, bytes: json.length };
}