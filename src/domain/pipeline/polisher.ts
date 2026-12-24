import { eq } from 'drizzle-orm';
import type { Provider, ProviderConfig } from '@/agent/providers/types';
import { runTurn } from '@/agent/runtime/turnLoop';
import type { AskHandler } from '@/agent/tools/executor';
import { listVisibleToolSpecs } from '@/agent/tools/permissionGateway';
import type { ToolContext } from '@/agent/tools/registry';
import type { AppDb } from '@/db/client';
import { chapterRevisions } from '@/db/schema';
import { loadPrompt } from '@/domain/prompts/loader';
import { scoreAntiAi, type AntiAiRulebook } from '@/domain/rules/antiAi';

export type PolishedResult = {
  revisionId: string | null;
  content: string;
  hits: number;
  note: string;
  toolTrace?: { name: string; ok: boolean; error?: string; args?: string }[];
};

export type PolisherRunner = (input: {
  db: AppDb;
  workId: string;
  chapterId: string;
  revisionId: string;
  provider: Provider;
  providerConfig: ProviderConfig;
  model: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  ask: AskHandler;
  rulebook: AntiAiRulebook;
  signal?: AbortSignal;
}) => Promise<PolishedResult>;

/**
 * 润色者跑一轮，产出新版本。它必须原样透传 CHANGES，
 * 因此这里只接受 write_chapter_draft 成功写入的版本，不做二次拼接。
 */
export const runPolisher: PolisherRunner = async (input) => {
  const prompt = await loadPrompt(input.db, 'polisher');
  const ctx: ToolContext = {
    db: input.db,
    workId: input.workId,
    chapterId: input.chapterId,
    role: 'polisher',
    now: Date.now,
  };

  const tools = await listVisibleToolSpecs(input.db, 'polisher');
  const system = [
    prompt,
    '',
    '# CONTEXT',
    `work_id: ${input.workId}`,
    `chapter_id: ${input.chapterId}`,
    `revision_id: ${input.revisionId}`,
    '',
    '# 本轮动作',
    '1. 先 read_chapter_revision 读正文与 changes_json；调用时必须传 revision_id，不要传空对象。',
    '2. 润色后调用 write_chapter_draft 一次，changes_raw 原样透传；不要输出正文文本。',
  ].join('\n');

  const maxTokens = Math.min(4096, input.maxOutputTokens ?? 4096);
  const turn = await runTurn({
    provider: input.provider,
    config: input.providerConfig,
    request: {
      model: input.model,
      system,
      messages: [{ role: 'user', content: '请润色这一章。' }],
      tools,
      temperature: 0.7,
      maxTokens,
    },
    ctx,
    ask: input.ask,
    maxRounds: 4,
    contextWindow: input.contextWindow,
    reservedForOutput: maxTokens,
    signal: input.signal,
  });

  const writes = turn.toolTrace.filter((call) => call.name === 'write_chapter_draft' && call.ok);
  const last = writes[writes.length - 1];
  const data = last?.args as { content?: string } | undefined;
  const trace = turn.toolTrace.map((call) => ({
    name: call.name,
    ok: call.ok,
    error: call.error,
    args: JSON.stringify(call.args ?? {}).slice(0, 240),
  }));
  if (!last || !data?.content) {
    return { revisionId: null, content: '', hits: 0, note: 'no_revision', toolTrace: trace };
  }

  const revisionRows = await input.db
    .select({ id: chapterRevisions.id, content: chapterRevisions.content })
    .from(chapterRevisions)
    .where(eq(chapterRevisions.chapterId, input.chapterId))
    .orderBy(chapterRevisions.version);

  const latest = revisionRows[revisionRows.length - 1];
  if (!latest) {
    return { revisionId: null, content: '', hits: 0, note: 'missing_revision' };
  }

  const original = revisionRows.find((row) => row.id === input.revisionId);
  if (
    original &&
    original.content.length > 0 &&
    latest.content.length < original.content.length * 0.5
  ) {
    return { revisionId: null, content: '', hits: 0, note: 'too_short', toolTrace: trace };
  }

  const score = scoreAntiAi(latest.content, input.rulebook);
  return {
    revisionId: latest.id,
    content: latest.content,
    hits: score.total,
    note: 'ok',
  };
};