import type { Provider, ProviderConfig } from '@/agent/providers/types';
import { describeToolActivity } from '@/agent/tools/activity';
import type { AppDb } from '@/db/client';
import { processQueue } from '@/domain/gates/qaQueue';
import { runChapterPipeline } from '@/domain/pipeline/chapterPipeline';
import { rebuildSnapshots } from '@/domain/services/rebuild';
import { createFileCheckpointStore } from '@/domain/services/checkpointStore';
import { RULEBOOK } from '@/domain/rules/rulebook';

export type RewritePhase =
  | 'preparing'
  | 'blueprint'
  | 'draft'
  | 'gate'
  | 'snapshot'
  | 'done'
  | 'error'
  | 'stopped';

export type RewriteJob = {
  workId: string;
  chapterId: string;
  idx: number;
  phase: RewritePhase;
  message: string;
  running: boolean;
};

type Listener = (job: RewriteJob | null) => void;

let job: RewriteJob | null = null;
let controller: AbortController | null = null;
let stopRequested = false;
const listeners = new Set<Listener>();

function emit() {
  for (const listener of listeners) listener(job);
}

export function subscribeRewrite(listener: Listener): () => void {
  listeners.add(listener);
  listener(job);
  return () => {
    listeners.delete(listener);
  };
}

export function stopRewrite(): void {
  if (!job?.running) return;
  stopRequested = true;
  controller?.abort();
  job = { ...job, phase: 'stopped', message: '已停止', running: false };
  emit();
}

export async function startRewrite(params: {
  db: AppDb;
  workId: string;
  chapter: { id: string; idx: number };
  provider: Provider;
  providerConfig: ProviderConfig;
  model: string;
  roleModels?: Record<string, string>;
  contextWindow?: number;
  maxOutputTokens?: number;
}): Promise<void> {
  if (job?.running) return;
  stopRequested = false;
  controller = new AbortController();
  job = {
    workId: params.workId,
    chapterId: params.chapter.id,
    idx: params.chapter.idx,
    phase: 'preparing',
    message: '准备重写',
    running: true,
  };
  emit();

  try {
    const outcome = await runChapterPipeline({
      db: params.db,
      workId: params.workId,
      chapterId: params.chapter.id,
      provider: params.provider,
      providerConfig: params.providerConfig,
      model: params.model,
      roleModels: params.roleModels,
      contextWindow: params.contextWindow,
      maxOutputTokens: params.maxOutputTokens,
      ask: async () => true,
      maxAttempts: 2,
      checkpointStore: createFileCheckpointStore(),
      bannedWords: [...RULEBOOK.banned_words],
      deferHeavy: true,
      signal: controller.signal,
      onEvent: (event) => {
        if (stopRequested || !job?.running) return;
        if (event.type === 'text') {
          job = { ...job, phase: 'draft', message: '正在写正文…' };
          emit();
        }
        if (event.type === 'tool_call') {
          const phase: RewritePhase =
            event.name === 'write_blueprint'
              ? 'blueprint'
              : event.name === 'submit_chapter_output'
                ? 'draft'
                : job?.phase ?? 'draft';
          job = { ...job, phase, message: describeToolActivity(event.name, event.argsRaw) };
          emit();
        }
      },
    });

    if (stopRequested) {
      job = { ...job, phase: 'stopped', message: '已停止', running: false };
      emit();
      return;
    }

    if (outcome.status === 'error') {
      job = { ...job, phase: 'error', message: `失败：${outcome.message}`, running: false };
      emit();
      return;
    }

    if (outcome.status === 'pending_qa') {
      job = { ...job, phase: 'gate', message: '正在过重量门禁…' };
      emit();
      await processQueue(params.db, { workId: params.workId, rulebook: RULEBOOK, limit: 1 });
    }

    job = { ...job, phase: 'snapshot', message: '重建事实快照…' };
    emit();
    await rebuildSnapshots(params.db, params.workId);

    job = {
      ...job,
      phase: 'done',
      message: `第${job.idx}章已重写${'words' in outcome ? `，${outcome.words} 字` : ''}`,
      running: false,
    };
    emit();
  } catch (err) {
    job = {
      ...job,
      phase: stopRequested ? 'stopped' : 'error',
      message: stopRequested ? '已停止' : `失败：${err instanceof Error ? err.message : String(err)}`,
      running: false,
    };
    emit();
  } finally {
    controller = null;
  }
}
