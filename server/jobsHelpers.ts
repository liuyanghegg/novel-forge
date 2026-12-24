import { join } from 'node:path';
import type { JobChapterResult, JobRecord, JobStatus, WorkRecord } from './jobs';

export function classifyProgress(message: string): string {
  if (message.includes('已建章') || message.includes('规划')) return 'blueprint';
  if (message.includes('起草')) return 'drafting';
  if (message.includes('校验') || message.includes('门禁')) return 'gating';
  if (message.includes('超时')) return 'timeout';
  if (message.includes('重写')) return 'retry';
  return 'progress';
}

export function mapWork(row: Record<string, unknown>): WorkRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    genre: row.genre === null ? null : String(row.genre),
    premise: row.premise === null ? null : String(row.premise),
    model: String(row.model),
    targetWords: Number(row.target_words),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function mapJob(row: Record<string, unknown>, userJobsDir: string): JobRecord {
  return {
    id: String(row.id),
    workId: String(row.work_id),
    workTitle: String(row.work_title),
    status: String(row.status) as JobStatus,
    stopReason: row.stop_reason === null ? null : String(row.stop_reason),
    error: row.error === null ? null : String(row.error),
    chapters: Number(row.chapters),
    totalOutputTokens: Number(row.total_output_tokens),
    createdAt: Number(row.created_at),
    startedAt: row.started_at === null ? null : Number(row.started_at),
    finishedAt: row.finished_at === null ? null : Number(row.finished_at),
    baseDir: join(userJobsDir, String(row.id)),
    storageDir: join(userJobsDir, String(row.id)),
    stepMode: Number(row.step_mode ?? 0) === 1,
    planFirst: Number(row.plan_first ?? 0) === 1,
    parallelPlanning: Number(row.parallel_planning ?? 0) === 1,
    planBuffer: Number(row.plan_buffer ?? 5),
  };
}

export function mapChapter(row: Record<string, unknown>): JobChapterResult {
  return {
    chapterId: String(row.chapter_id),
    idx: Number(row.idx),
    status: String(row.status),
    words: row.words === null ? null : Number(row.words),
    attempts: row.attempts === null ? null : Number(row.attempts),
    durationMs: row.duration_ms === null ? null : Number(row.duration_ms),
    outputTokens: row.output_tokens === null ? null : Number(row.output_tokens),
    failure: row.failure === null ? null : String(row.failure),
    revisionId: row.revision_id === null ? null : String(row.revision_id),
  };
}

/**
 * 把导入文本按“第N章 / Chapter N / 序章 / 楔子 / 尾声”等标题拆分成章节。
 * 无标题时整段作为一章。空正文（仅标题）忽略。
 */
export function splitImportedChapters(text: string): { title: string; body: string }[] {
  const heading = /^\s*(第\s*[0-9零一二三四五六七八九十百千两]+\s*[章回节卷][^\n]*|chapter\s+\d+[^\n]*|序章[^\n]*|楔子[^\n]*|尾声[^\n]*|终章[^\n]*)\s*$/i;
  const lines = text.split('\n');
  const raw: { title: string; lines: string[] }[] = [];
  let cur: { title: string; lines: string[] } | null = null;
  for (const line of lines) {
    if (heading.test(line)) {
      if (cur) raw.push(cur);
      cur = { title: line.trim().slice(0, 120), lines: [] };
    } else {
      if (!cur) cur = { title: '', lines: [] };
      cur.lines.push(line);
    }
  }
  if (cur) raw.push(cur);
  return raw
    .map((c, i) => ({ title: c.title || `第 ${i + 1} 章`, body: c.lines.join('\n').trim() }))
    .filter((c) => c.body.length > 0);
}
