import { and, desc, eq } from 'drizzle-orm';
import type { Provider, ProviderConfig } from '@/agent/providers/types';
import { runTurn } from '@/agent/runtime/turnLoop';
import type { AskHandler } from '@/agent/tools/executor';
import { listVisibleToolSpecs } from '@/agent/tools/permissionGateway';
import type { ToolContext } from '@/agent/tools/registry';
import type { AppDb } from '@/db/client';
import { chapterBlueprints, chapters, entities, foreshadows, works } from '@/db/schema';
import { loadPrompt } from '@/domain/prompts/loader';
import { parseWorkStyle } from '@/domain/workDraftSchema';
import { loadDigestChain } from '@/domain/services/digest';

export type PlannerResult = {
  blueprintId: string | null;
  version: number | null;
  note: string;
  toolTrace?: { name: string; ok: boolean; error?: string; args?: string; errorDetail?: unknown }[];
};

export type PlannerRunner = (input: {
  db: AppDb;
  workId: string;
  chapterId: string;
  provider: Provider;
  providerConfig: ProviderConfig;
  model: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  ask: AskHandler;
  signal?: AbortSignal;
  /** 上一版被门禁打回或重量校验失败时的定向重排原因。 */
  repairContext?: string;
}) => Promise<PlannerResult>;

/**
 * 规划者跑一轮：读作品设定与前情，调用 write_blueprint 落新版蓝图。
 * 与校验者一样，没产出工具调用就算失败，不静默放行。
 */
export const runPlanner: PlannerRunner = async (input) => {
  const prompt = await loadPrompt(input.db, 'planner');

  const chapterRows = await input.db
    .select({ idx: chapters.idx, title: chapters.title })
    .from(chapters)
    .where(and(eq(chapters.id, input.chapterId), eq(chapters.workId, input.workId)))
    .limit(1);
  const chapter = chapterRows[0];
  if (!chapter) return { blueprintId: null, version: null, note: 'chapter_missing' };

  const workRows = await input.db
    .select({
      title: works.title,
      genre: works.genre,
      premise: works.premise,
      protagonist: works.protagonist,
      planChapters: works.planChapters,
      narrativePerson: works.narrativePerson,
      narrativeVoice: works.narrativeVoice,
      styleJson: works.styleJson,
      hardRulesJson: works.hardRulesJson,
      targetWords: works.targetWordsPerChapter,
    })
    .from(works)
    .where(eq(works.id, input.workId))
    .limit(1);
  const work = workRows[0];
  if (!work) return { blueprintId: null, version: null, note: 'work_missing' };

  const digests = await loadDigestChain(input.db, input.workId, chapter.idx, 3);
  const openForeshadows = await input.db
    .select({ code: foreshadows.code, tier: foreshadows.tier })
    .from(foreshadows)
    .where(and(eq(foreshadows.workId, input.workId), eq(foreshadows.status, 'open')))
    .limit(20);
  const knownEntities = await input.db
    .select({ id: entities.id, kind: entities.kind, name: entities.name })
    .from(entities)
    .where(and(eq(entities.workId, input.workId), eq(entities.isCanonical, 1)))
    .limit(12);

  const ctx: ToolContext = {
    db: input.db,
    workId: input.workId,
    chapterId: input.chapterId,
    role: 'planner',
    now: Date.now,
    // 串行子代理：同一 provider 跑一轮，子上下文不注入 runSubagent，避免递归。
    runSubagent: async ({ role, task, wordLimit }) => {
      const subPrompt = await loadPrompt(input.db, role);
      const subCtx: ToolContext = {
        db: input.db,
        workId: input.workId,
        chapterId: input.chapterId,
        role,
        now: Date.now,
      };
      const subTools = await listVisibleToolSpecs(input.db, role);
      const maxTokens = Math.min(1024, input.maxOutputTokens ?? 1024);
      const turn = await runTurn({
        provider: input.provider,
        config: input.providerConfig,
        request: {
          model: input.model,
          system: [subPrompt.content, '', '# 子任务', task, '只给结论，不要输出工具调用之外的格式。'].join('\n'),
          messages: [{ role: 'user', content: task }],
          tools: subTools,
          maxTokens,
        },
        ctx: subCtx,
        ask: input.ask,
        maxRounds: 2,
        contextWindow: input.contextWindow,
        reservedForOutput: maxTokens,
        signal: input.signal,
      });
      const text = turn.text.trim() || `（无文本输出，工具调用 ${turn.toolTrace.length} 次）`;
      return wordLimit ? text.slice(0, Math.max(200, wordLimit * 2)) : text.slice(0, 2000);
    },
  };

  const system = [
    prompt,
    '',
    '# CONTEXT',
    `work_id: ${input.workId}`,
    `chapter_id: ${input.chapterId}`,
    `章节序号: ${chapter.idx}`,
    `书名: ${work.title}`,
    `题材: ${work.genre ?? '（未指定）'}`,
    `主角: ${work.protagonist ?? '（未指定）'}`,
    `人称: ${work.narrativePerson === 'first' ? '第一人称' : '第三人称'}`,
    `视角: ${work.narrativeVoice === 'omniscient' ? '全知' : '限制'}`,
    `计划章节数: ${work.planChapters ?? '（未定）'}`,
    `前提: ${work.premise ?? '（未指定）'}`,
    `文风: ${(() => {
      const style = parseWorkStyle(work.styleJson ?? '');
      const bits = [style.tone, style.sentence, style.summary].filter(Boolean);
      return bits.length > 0 ? bits.join('；') : '（未指定）';
    })()}`,
    `硬规则: ${work.hardRulesJson ?? '[]'}`,
    `每章目标字数: ${work.targetWords ?? 3000}`,
    `未回收伏笔: ${openForeshadows.length > 0 ? openForeshadows.map((item) => `${item.code}(T${item.tier})`).join('、') : '（无）'}`,
    '',
    '# 已有实体（引用必须用这些 ID，不要另造同名人物）',
    knownEntities.length > 0
      ? knownEntities.map((item) => `- ${item.id} · ${item.kind} · ${item.name}`).join('\n')
      : '（暂无实体，需要时先 upsert_entity）',
    '',
    '# 前情摘要',
    digests.length > 0
      ? digests.map((item) => `第${item.chapterIdx}章：${item.content}`).join('\n')
      : '（无前情摘要）',
    ...(input.repairContext
      ? [
          '',
          '# 重排原因（必须规避）',
          input.repairContext.slice(0, 1600),
          '新蓝图必须换掉触发问题的场景、实体或设定，不能只改一句话。',
        ]
      : []),
    '',
    '请为本章产出蓝图，只调用 write_blueprint。',
  ].join('\n');

  const tools = await listVisibleToolSpecs(input.db, 'planner');
  const maxTokens = Math.min(2048, input.maxOutputTokens ?? 2048);

  const turn = await runTurn({
    provider: input.provider,
    config: input.providerConfig,
    request: {
      model: input.model,
      system,
      messages: [{ role: 'user', content: `请为第 ${chapter.idx} 章写蓝图。` }],
      tools,
      temperature: 0.4,
      maxTokens,
    },
    ctx,
    ask: input.ask,
    maxRounds: 6,
    contextWindow: input.contextWindow,
    reservedForOutput: maxTokens,
    signal: input.signal,
  });

  const writes = turn.toolTrace.filter((call) => call.name === 'write_blueprint' && call.ok);
  if (writes.length === 0) {
    return {
      blueprintId: null,
      version: null,
      note: 'no_blueprint',
      toolTrace: turn.toolTrace.map((call) => ({
        name: call.name,
        ok: call.ok,
        error: call.error,
        args: JSON.stringify(call.args ?? {}).slice(0, 500),
        errorDetail: call.errorDetail,
      })),
    };
  }

  const latest = await input.db
    .select({ id: chapterBlueprints.id, version: chapterBlueprints.version })
    .from(chapterBlueprints)
    .where(eq(chapterBlueprints.chapterId, input.chapterId))
    .orderBy(desc(chapterBlueprints.version))
    .limit(1);

  return {
    blueprintId: latest[0]?.id ?? null,
    version: latest[0]?.version ?? null,
    note: writes.length > 1 ? 'multiple_writes' : 'ok',
  };
};
