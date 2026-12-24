import { and, desc, eq, ne } from 'drizzle-orm';
import type { Provider, ProviderConfig, StreamEvent } from '@/agent/providers/types';
import type { AskHandler } from '@/agent/tools/executor';
import { writeChapterDraftTool } from '@/agent/tools/defs/writeChapterDraft';
import { type ToolContext } from '@/agent/tools/registry';
import { listVisibleToolSpecs } from '@/agent/tools/permissionGateway';
import { ProviderStreamError, runTurn, type TurnResult } from '@/agent/runtime/turnLoop';
import type { AppDb } from '@/db/client';
import { newId } from '@/db/ids';
import {
  chapterBlueprints,
  chapterRevisions,
  chapters,
  changeSets,
  entities,
  factSnapshots,
  foreshadows,
  gateReports,
  pipelineRuns,
  works,
} from '@/db/schema';
import { runLightGate, type GateFailure } from '@/domain/gates/light';
import { loadPrompt } from '@/domain/prompts/loader';
import { parseChapterOutput, completeChanges, type Changes } from '@/domain/protocol/changes';
import { applyChangesInTransaction, SameChapterConflictError } from '@/domain/services/changesApply';
import { persistSnapshot } from '@/domain/services/snapshotWriter';
import { loadLatestSnapshot } from '@/domain/services/snapshot';
import { saveChapterDigest } from '@/domain/services/digest';
import { indexChapterSemantics } from '@/domain/retrieval/semanticIndex';
import { buildChapterContext } from '@/domain/services/chapterContext';
import { repairMoneyArithmetic } from '@/domain/services/moneyRepair';
import { hashText } from '@/lib/hash';
import { filterExempted } from '@/domain/services/exemptions';
import { createCheckpoint, type CheckpointStore } from '@/domain/services/checkpoint';
import { markStaleRunsInterrupted } from '@/domain/services/recovery';
import { enqueueHeavyGate } from '@/domain/gates/qaQueue';
import { runCritic, type CriticRunner } from './critic';
import { runPolisher, type PolisherRunner } from './polisher';
import { buildRepairHints } from './repair';
import {
  loadGenerationContract,
  validateGenerationDraft,
} from './generationContract';
import { polishImproved, scoreAntiAi, type AntiAiRulebook } from '@/domain/rules/antiAi';
import { RULEBOOK } from '@/domain/rules/rulebook';
import { countWords } from '@/lib/text';
import { logger } from '@/lib/logger';

export type TurnRunner = (input: {
  provider: Provider;
  config: ProviderConfig;
  request: Parameters<typeof runTurn>[0]['request'];
  ctx: ToolContext;
  ask: AskHandler;
  contextWindow?: number;
  reservedForOutput?: number;
  maxRounds?: number;
  onEvent?: (event: StreamEvent) => void;
  signal?: AbortSignal;
}) => Promise<TurnResult>;

export type RunChapterParams = {
  db: AppDb;
  workId: string;
  chapterId: string;
  provider: Provider;
  providerConfig: ProviderConfig;
  model: string;
  /** 角色覆盖模型；缺省角色用主模型。 */
  roleModels?: Record<string, string>;
  /** 上游模型窗口；缺省时回落 32K 预算。 */
  contextWindow?: number;
  /** 上游模型单次输出上限；缺省时按角色默认值。 */
  maxOutputTokens?: number;
  ask: AskHandler;
  runTurnImpl?: TurnRunner;
  checkpointStore?: CheckpointStore;
  enableCritic?: boolean;
  criticRunner?: CriticRunner;
  enablePolisher?: boolean;
  polisherRunner?: PolisherRunner;
  antiAiRulebook?: AntiAiRulebook;
  maxAiFlavorHits?: number;
  deferHeavy?: boolean;
  bannedWords?: string[];
  maxAttempts?: number;
  /** 生成档位：正常 / 收紧 / 最小可行章。用于同一回合内按契约逐级收敛。 */
  generationMode?: 'normal' | 'strict' | 'minimal';
  onEvent?: (event: StreamEvent) => void;
  signal?: AbortSignal;
  /** 每次模型调用的用量回调，供连写统计成本。 */
  onUsage?: (usage: { inputTokens: number; outputTokens: number }) => void;
  now?: () => number;
  /** 关键正文采用前的人工/超时决策；返回 false 时保留候选但不提交。 */
  authorizeCommit?: (input: {
    db: AppDb;
    workId: string;
    chapterId: string;
    chapterIdx: number;
    revisionId: string;
    content: string;
    changes: Changes;
    words: number;
  }) => Promise<{ accepted: boolean; reason?: string }>;
};

export type PipelineOutcome =
  | {
      status: 'canonical' | 'pending_qa';
      chapterId: string;
      revisionId: string;
      words: number;
      warnings: string[];
      attempts: number;
      snapshotHash: string;
    }
  | {
      status: 'rejected';
      chapterId: string;
      revisionId: string | null;
      failures: GateFailure[];
      warnings: string[];
      attempts: number;
    }
  | { status: 'error'; chapterId: string; message: string; attempts: number };

const DELIMITER = '---CHANGES---';

function splitRaw(raw: string): { content: string; changesRaw: string } {
  const index = raw.lastIndexOf(DELIMITER);
  if (index === -1) return { content: raw.trim(), changesRaw: '{}' };
  return {
    content: raw.slice(0, index).trim(),
    changesRaw: raw.slice(index + DELIMITER.length).trim() || '{}',
  };
}

/**
 * 一章的完整闭环：读上下文 → 生成 → 轻门禁 → 落草稿 → 通过则落地并物化快照。
 * 门禁不通过只保留草稿版本，不写 canonical、不写事实快照。
 */
export async function runChapterPipeline(params: RunChapterParams): Promise<PipelineOutcome> {
  const { db, workId, chapterId, provider, providerConfig, model, ask } = params;
  const writerModel = params.roleModels?.writer ?? model;
  const criticModel = params.roleModels?.critic ?? model;
  const polisherModel = params.roleModels?.polisher ?? model;
  const now = params.now ?? Date.now;
  const maxAttempts = params.maxAttempts ?? 3;
  const turnRunner: TurnRunner = params.runTurnImpl ?? (async (input) => runTurn(input));

  const chapterRows = await db
    .select({ id: chapters.id, idx: chapters.idx, title: chapters.title, status: chapters.status })
    .from(chapters)
    .where(and(eq(chapters.id, chapterId), eq(chapters.workId, workId)))
    .limit(1);
  const chapter = chapterRows[0];
  if (!chapter) return { status: 'error', chapterId, message: '章节不存在', attempts: 0 };

  // 顺序门禁：前一章未落地，不允许越级写后面的章节。
  if (chapter.idx > 1) {
    const prevRows = await db
      .select({ status: chapters.status })
      .from(chapters)
      .where(and(eq(chapters.workId, workId), eq(chapters.idx, chapter.idx - 1)))
      .limit(1);
    const prev = prevRows[0];
    if (prev && prev.status !== 'canonical') {
      return {
        status: 'error',
        chapterId,
        message: `前一章（第 ${chapter.idx - 1} 章）还没有落地，不能先写这一章`,
        attempts: 0,
      };
    }
  }

  const workRows = await db
    .select({ title: works.title, targetWords: works.targetWordsPerChapter })
    .from(works)
    .where(eq(works.id, workId))
    .limit(1);
  const work = workRows[0];
  if (!work) return { status: 'error', chapterId, message: '作品不存在', attempts: 0 };

  const blueprintRows = await db
    .select({ id: chapterBlueprints.id, targetWords: chapterBlueprints.targetWords })
    .from(chapterBlueprints)
    .where(and(eq(chapterBlueprints.chapterId, chapterId), eq(chapterBlueprints.isActive, 1)))
    .orderBy(desc(chapterBlueprints.version))
    .limit(1);
  const blueprint = blueprintRows[0];
  if (!blueprint) {
    return { status: 'error', chapterId, message: '本章缺少生效蓝图，无法起草', attempts: 0 };
  }

  const targetWords = blueprint.targetWords ?? work.targetWords ?? 3000;
  logger.info('pipeline', '开始生成', { workId, chapterId, idx: chapter.idx, targetWords });
  const prompt = await loadPrompt(db, 'writer');
  const ctx: ToolContext = { db, workId, chapterId, role: 'writer', now };

  const runId = newId('run');
  await markStaleRunsInterrupted(db, chapterId);

  const manifestBase = await loadLatestSnapshot(db, workId);
  const baseHashRow = manifestBase.found
    ? await db
        .select({ hash: factSnapshots.payloadHash })
        .from(factSnapshots)
        .where(
          and(
            eq(factSnapshots.workId, workId),
            eq(factSnapshots.asOfChapterIdx, manifestBase.asOf)
          )
        )
        .limit(1)
    : [];
  const context = await buildChapterContext({
    db,
    workId,
    chapterId,
    chapterIdx: chapter.idx,
    targetWords,
    contextWindow: params.contextWindow,
  });
  const manifest = {
    chapterIdx: chapter.idx,
    blueprintId: blueprint.id,
    targetWords,
    baseSnapshotAsOf: manifestBase.asOf,
    baseSnapshotHash: baseHashRow[0]?.hash ?? null,
    entityIds: manifestBase.payload.registry.map((item) => item.id),
    foreshadowCodes: manifestBase.payload.foreshadows.map((item) => item.code),
    contextTokens: context.estimatedTokens,
    contextOverBudget: context.overBudget,
    contextDropped: context.dropped,
    contextWindow: params.contextWindow ?? null,
    snapshotTrimmed: context.snapshotTrimmed,
    generationMode: params.generationMode ?? 'normal',
    // 逐段上下文来源明细：供作者在作品详情查看「本次用到了哪些依据、哪些被裁剪/丢弃」。
    contextSections: context.sections.map((section) => ({
      key: section.key,
      tokens: section.tokens,
      included: section.included,
      truncated: section.truncated,
    })),
  };
  const manifestJson = JSON.stringify(manifest);

  await db.insert(pipelineRuns).values({
    id: runId,
    chapterId,
    stage: 'draft',
    attempt: 1,
    status: 'running',
    inputManifestJson: manifestJson,
    inputHash: hashText(manifestJson),
    startedAt: now(),
  });

  if (params.checkpointStore) {
    await createCheckpoint(db, params.checkpointStore, {
      workId,
      chapterId,
      chapterIdx: chapter.idx,
      kind: 'pre_generate',
      label: `生成前 · 第${chapter.idx}章`,
      now: now(),
    });
  }

  let lastFailures: GateFailure[] = [];
  let lastWarnings: string[] = [];
  let lastRevisionId: string | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (params.signal?.aborted) {
      await db
        .update(pipelineRuns)
        .set({ status: 'aborted', finishedAt: now() })
        .where(eq(pipelineRuns.id, runId));
      return { status: 'error', chapterId, message: '已取消', attempts: attempt };
    }

    const generationMode =
      params.generationMode ??
      (attempt >= 3 ? 'minimal' : attempt === 2 ? 'strict' : 'normal');
    const isRetry = attempt > 1;
    const feedback =
      lastFailures.length > 0
        ? [
            '上一版未通过以下校验，请只修改相关问题后重新输出完整正文与 CHANGES：',
            ...buildRepairHints(lastFailures),
            ...(lastFailures.some((failure) => failure.code === 'G003')
              ? [
                  `合法 CHANGES 最小骨架（六键齐全）：`,
                  `{"chapter_id":"${chapterId}","fact_updates":[],"foreshadow_actions":[],"new_entities":[],"conflict_updates":[],"time_advance":{}}`,
                ]
              : []),
          ].join('\n')
        : '';

    const system = [
      prompt.content,
      '',
      '# CONTEXT',
      `work_id: ${workId}`,
      `chapter_id: ${chapterId}`,
      `章节序号: ${chapter.idx}`,
      '',
      context.text,
      '',
      '# 最后确认',
      '调用 submit_chapter_output 提交：content 是完整正文，changes 六键齐全；工具返回 accepted:false 时按 issues 改稿并再次提交，直到 accepted:true。不要输出正文文本或 ---CHANGES---。',
      ...(isRetry
        ? [
            '',
            '# 本轮生成约束',
            '上一版没有达到契约。按生成模式重新起草，提交完整正文与六键 CHANGES；空字段写空数组，正文落到完整场景。',
          ]
        : []),
      '',
      '# 生成模式',
      ...(generationMode === 'strict'
        ? [
            '收紧模式：只写契约中的视角角色、必须出场角色和一个关键配角；不新增具名实体；不新埋伏笔；不写复杂金额算式；场景压到 3 个；目标字数取允许区间下半段，结尾落在具体动作。',
          ]
        : generationMode === 'minimal'
          ? [
              '最小可行章：只保留一条主行动线，视角角色加一个已登记角色；不写群像、回忆、支线、新组织、新地点、新伏笔；每个场景只写“想要什么、被什么挡住、做了什么选择、结果如何”；目标字数取目标值附近，结尾必须收在完整动作上。',
            ]
          : ['正常生成：按契约与蓝图完整执行。']),
    ].join('\n');

    const userMessage = [
      `请写《${work.title}》第 ${chapter.idx} 章。`,
      `目标字数 ${targetWords}，允许区间 ${Math.floor(targetWords * 0.67)}–${Math.ceil(
        targetWords * 1.33
      )}；超出会被打回。`,
      `硬上限 ${Math.ceil(
        targetWords * 1.33
      )} 字：写到接近上限就必须收尾，宁可略短也不要超——超一个字整章作废重写。`,
      feedback,
    ]
      .filter(Boolean)
      .join('\n\n');

    let turn: TurnResult;
    const visibleTools = await listVisibleToolSpecs(db, 'writer');
    const canSubmitByTool = visibleTools.some((tool) => tool.name === 'submit_chapter_output');
    // 正文按字算 1 token 上下，再加上思考模型可能占的 2–4k；4096 会把 3000 字的章直接截断。
    // 上限优先用供应商/模型配置（内置默认 1M），再用一次性需求封顶 16384。
    const neededTokens = Math.ceil(targetWords * 1.6) + 2_048;
    const configuredCap = params.maxOutputTokens ?? 8_192;
    // 上限低于目标字数所需时会被截断成空/半截正文，这里显式告警，便于定位上游配置问题。
    if (configuredCap < neededTokens) {
      logger.warn('pipeline', '输出上限低于目标字数所需，可能被截断', {
        chapterId,
        targetWords,
        configuredCap,
        neededTokens,
      });
    }
    const writerMaxTokens = Math.max(1_024, Math.min(configuredCap, neededTokens, 16_384));
    try {
      turn = await turnRunner({
        provider,
        config: providerConfig,
        request: {
          model: writerModel,
          system,
          messages: [{ role: 'user', content: userMessage }],
          tools: visibleTools,
          toolChoice: canSubmitByTool ? 'required' : undefined,
          temperature: 0.85,
          maxTokens: writerMaxTokens,
          // 3000 字正文加思考经常超过 180s 默认超时；按目标字数放大（1 字约 120ms 上限）。
          timeoutMs: Math.max(180_000, Math.round(targetWords * 120)),
        },
        ctx,
        ask,
        contextWindow: params.contextWindow,
        reservedForOutput: writerMaxTokens,
        maxRounds: 8,
        onEvent: params.onEvent,
        signal: params.signal,
      });
    } catch (error) {
      const message =
        error instanceof ProviderStreamError
          ? `模型调用失败(${error.code}): ${error.message}`
          : error instanceof Error
            ? error.message
            : String(error);
      await db
        .update(pipelineRuns)
        .set({ status: 'failed', errorJson: JSON.stringify({ message }), finishedAt: now() })
        .where(eq(pipelineRuns.id, runId));
      logger.error('pipeline', '模型调用失败', { chapterId, attempt, message });
      return { status: 'error', chapterId, message, attempts: attempt };
    }

    const submitted = turn.toolTrace
      .filter((call) => call.name === 'submit_chapter_output' && call.ok)
      .at(-1);
    const submittedArgs = submitted?.args as { content?: unknown; changes?: unknown } | undefined;
    const submittedChanges =
      submittedArgs && typeof submittedArgs.changes === 'object' && submittedArgs.changes !== null
        ? completeChanges(submittedArgs.changes, chapterId)
        : null;
    // 优先用工具提交的参数；模型没走工具时回退到自由文本，旧路径仍可用。
    let raw =
      typeof submittedArgs?.content === 'string' && submittedArgs.content.trim().length > 0
        ? `${submittedArgs.content.trim()}\n${DELIMITER}\n${JSON.stringify(submittedChanges ?? {})}`
        : turn.text.trim();
    if (turn.usage.inputTokens > 0 || turn.usage.outputTokens > 0) {
      params.onUsage?.(turn.usage);
    }
    if (raw.length === 0) {
      logger.warn('pipeline', '模型未提交正文', {
        chapterId,
        attempt,
        toolTrace: turn.toolTrace.map((call) => ({
          name: call.name,
          ok: call.ok,
          error: call.error,
        })),
      });
      lastFailures = [{ code: 'G008', message: '模型没有返回任何正文' }];
      lastWarnings = [];
      continue;
    }

    let { content, changesRaw } = splitRaw(raw);
    if (content.length === 0) {
      lastFailures = [{ code: 'G008', message: '分隔符之前的正文为空' }];
      lastWarnings = [];
      continue;
    }

    // 项目规则：模型把金额算式写对、却把下一行结果抄错时，先在项目侧按算式纠正，
    // 再进入正文版本与门禁，避免整章因同一个末位数字反复重写。
    let preview = parseChapterOutput(raw, chapterId);
    if (preview.ok) {
      const repaired = repairMoneyArithmetic(preview.content, preview.changes);
      if (repaired.changed) {
        content = repaired.content;
        changesRaw = JSON.stringify(repaired.changes);
        raw = `${content}\n${DELIMITER}\n${changesRaw}`;
        preview = parseChapterOutput(raw, chapterId);
        lastWarnings.push('已按金额算式自动校正末页余额');
      }
      if (!preview.ok) {
        lastFailures = [
          {
            code: preview.error.code,
            message: preview.error.message,
            field: preview.error.field,
          },
        ];
        continue;
      }

      // 文本回退路径也必须先过生成契约；工具提交已在工具内部验收，这里再兜一次，
      // 保证任何入口都不会把未登记的实体、倒退的时间线或越界字数写成草稿。
      try {
        const contract = await loadGenerationContract(db, workId, chapterId);
        const contractCheck = validateGenerationDraft({
          contract,
          content: preview.content,
          changes: preview.changes,
          bannedWords: params.bannedWords ?? [],
          strict: false,
        });
        if (!contractCheck.passed) {
          lastFailures = contractCheck.issues;
          lastWarnings = contractCheck.warnings;
          logger.warn('pipeline', '生成契约未通过', {
            chapterId,
            attempt,
            issues: contractCheck.issues.map((item) => item.code),
          });
          continue;
        }
        lastWarnings.push(...contractCheck.warnings);
      } catch (error) {
        logger.warn('pipeline', '生成契约加载失败，继续走轻门禁', {
          chapterId,
          attempt,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const draft = await writeChapterDraftTool.execute({ content, changes_raw: changesRaw }, ctx);
    lastRevisionId = draft.revision_id;

    // 门禁校验要认识本章新登记的 temp_id，否则模型引用自己刚创建的新实体会被误判。
    const tempEntityIds = new Set(
      preview.ok ? preview.changes.new_entities.map((item) => item.temp_id) : []
    );
    // 模型常给新冲突编一个 ID 而不先登记；冲突本身就是实体，
    // 这里把本次出现的 conflict_id 视为已声明，落地时再由 changesApply 补建。
    if (preview.ok) {
      for (const conflict of preview.changes.conflict_updates) {
        tempEntityIds.add(conflict.conflict_id);
      }
    }
    const lookup = {
      async entityExists(id: string): Promise<boolean> {
        if (tempEntityIds.has(id)) return true;
        const rows = await db
          .select({ id: entities.id })
          .from(entities)
          .where(and(eq(entities.workId, workId), eq(entities.id, id)))
          .limit(1);
        return rows.length > 0;
      },
      async foreshadowExists(code: string): Promise<boolean> {
        const rows = await db
          .select({ code: foreshadows.code })
          .from(foreshadows)
          .where(and(eq(foreshadows.workId, workId), eq(foreshadows.code, code)))
          .limit(1);
        return rows.length > 0;
      },
    };

    const gate = await runLightGate({
      raw,
      chapterId,
      targetWords,
      lookup,
      bannedWords: params.bannedWords ?? [],
    });
    lastWarnings = gate.warnings;

    await db.insert(gateReports).values({
      id: newId('gate'),
      chapterId,
      revisionId: draft.revision_id,
      phase: 'light',
      passed: gate.passed ? 1 : 0,
      failuresJson: JSON.stringify(gate.failures),
      metricsJson: JSON.stringify(gate.metrics),
      createdAt: now(),
    });

    if (!gate.passed) {
      const exempted = await filterExempted(db, {
        workId,
        chapterIdx: chapter.idx,
        failures: gate.failures,
      });
      if (exempted.exempted.length > 0) {
        lastWarnings.push(
          ...exempted.exempted.map((item) => `已豁免 ${item.code}：${item.reason}`)
        );
      }
      if (exempted.failures.length > 0) {
        lastFailures = exempted.failures;
        logger.warn('pipeline', '轻门禁未通过', {
          chapterId,
          attempt,
          failures: exempted.failures.map((failure) => `${failure.code}:${failure.message}`),
          rawPreview: raw.slice(0, 240),
        });
        continue;
      }
    }

    if (!gate.changes) {
      lastFailures = [{ code: 'G003', message: '缺少可落地的 CHANGES' }];
      continue;
    }

    if (params.enableCritic) {
      const criticRunner = params.criticRunner ?? runCritic;
      try {
        const verdict = await criticRunner({
          db,
          workId,
          chapterId,
          revisionId: draft.revision_id,
          provider,
          providerConfig,
          model: criticModel,
          contextWindow: params.contextWindow,
          maxOutputTokens: params.maxOutputTokens,
          ask,
          signal: params.signal,
        });
        if (!verdict.passed) {
          lastFailures =
            verdict.findings.length > 0
              ? verdict.findings.map((finding) => ({
                  code: finding.code,
                  message:
                    [finding.evidence, finding.fix_hint].filter(Boolean).join(' → ') ||
                    '校验未通过',
                  field: finding.location,
                }))
              : [{ code: 'C001', message: '校验未通过，但未给出具体原因' }];
          continue;
        }
      } catch (error) {
        lastFailures = [
          {
            code: 'C002',
            message: `校验阶段出错: ${error instanceof Error ? error.message : String(error)}`,
          },
        ];
        continue;
      }
    }

    let finalRevisionId = draft.revision_id;
    let finalWords = gate.metrics.words;
    let finalContent = gate.content;

    if (params.enablePolisher) {
      const rulebook = params.antiAiRulebook ?? RULEBOOK;
      try {
        const polished = await (params.polisherRunner ?? runPolisher)({
          db,
          workId,
          chapterId,
          revisionId: draft.revision_id,
          provider,
          providerConfig,
          model: polisherModel,
          contextWindow: params.contextWindow,
          maxOutputTokens: params.maxOutputTokens,
          ask,
          rulebook,
          signal: params.signal,
        });

        if (polished.revisionId && polished.content.length > 0) {
          const draftScore = scoreAntiAi(gate.content, rulebook);
          const polishedScore = scoreAntiAi(polished.content, rulebook);
          const threshold = params.maxAiFlavorHits ?? RULEBOOK.thresholds.heavy_max;
          // 润色不应大幅改变篇幅；超出 ±20% 视为改写了内容，保留初稿。
          const ratio = polished.content.length / Math.max(1, gate.content.length);
          const lengthChanged = ratio < 0.8 || ratio > 1.2;

          await db
            .update(chapterRevisions)
            .set({ aiFlavorHits: draftScore.total })
            .where(eq(chapterRevisions.id, draft.revision_id));
          await db
            .update(chapterRevisions)
            .set({ aiFlavorHits: polishedScore.total })
            .where(eq(chapterRevisions.id, polished.revisionId));

          if (lengthChanged) {
            lastWarnings.push(
              `润色稿字数变化 ${Math.round((ratio - 1) * 100)}%，超出 ±20%，保留初稿`
            );
          } else if (polishImproved(draftScore, polishedScore, threshold)) {
            const [draftRevision, polishedRevision] = await Promise.all([
              db
                .select({ changesJson: chapterRevisions.changesJson })
                .from(chapterRevisions)
                .where(eq(chapterRevisions.id, draft.revision_id))
                .limit(1),
              db
                .select({ changesJson: chapterRevisions.changesJson })
                .from(chapterRevisions)
                .where(eq(chapterRevisions.id, polished.revisionId))
                .limit(1),
            ]);
            let changesMatch = false;
            try {
              const draftChanges = completeChanges(
                JSON.parse(draftRevision[0]?.changesJson ?? '{}'),
                chapterId
              );
              const polishedChanges = completeChanges(
                JSON.parse(polishedRevision[0]?.changesJson ?? '{}'),
                chapterId
              );
              changesMatch =
                JSON.stringify(draftChanges) === JSON.stringify(polishedChanges);
            } catch {
              changesMatch = false;
            }
            if (!changesMatch) {
              lastWarnings.push('润色稿改动了事实变更协议，已保留初稿');
            } else {
              let polishedReviewPassed = true;
              if (params.enableCritic) {
                try {
                  const verdict = await (params.criticRunner ?? runCritic)({
                    db,
                    workId,
                    chapterId,
                    revisionId: polished.revisionId,
                    provider,
                    providerConfig,
                    model: criticModel,
                    contextWindow: params.contextWindow,
                    maxOutputTokens: params.maxOutputTokens,
                    ask,
                    signal: params.signal,
                  });
                  polishedReviewPassed = verdict.passed;
                  if (!verdict.passed) {
                    lastWarnings.push('润色稿未通过最终事实复核，已保留初稿');
                  }
                } catch {
                  polishedReviewPassed = false;
                  lastWarnings.push('润色稿最终事实复核失败，已保留初稿');
                }
              }
              if (polishedReviewPassed) {
                finalRevisionId = polished.revisionId;
                finalWords = countWords(polished.content);
                finalContent = polished.content;
                lastWarnings.push(`润色生效：AI 味 ${draftScore.total} → ${polishedScore.total}`);
              }
            }
          } else {
            lastWarnings.push(
              `润色未达标（${draftScore.total} → ${polishedScore.total}，上限 ${threshold}），保留初稿`
            );
          }
        }
      } catch (error) {
        lastWarnings.push(
          `润色阶段出错，保留初稿: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }

    if (params.authorizeCommit) {
      const beforeRows = await db
        .select({ currentRevisionId: chapters.currentRevisionId })
        .from(chapters)
        .where(eq(chapters.id, chapterId))
        .limit(1);
      const beforeRevisionId = beforeRows[0]?.currentRevisionId ?? null;
      const decision = await params.authorizeCommit({
        db,
        workId,
        chapterId,
        chapterIdx: chapter.idx,
        revisionId: finalRevisionId,
        content: finalContent,
        changes: gate.changes,
        words: finalWords,
      });
      if (!decision.accepted) {
        lastFailures = [
          {
            code: 'C010',
            message: decision.reason || '关键正文未获采用，候选已保留',
          },
        ];
        break;
      }
      const afterRows = await db
        .select({ currentRevisionId: chapters.currentRevisionId })
        .from(chapters)
        .where(eq(chapters.id, chapterId))
        .limit(1);
      if ((afterRows[0]?.currentRevisionId ?? null) !== beforeRevisionId) {
        lastFailures = [
          {
            code: 'C011',
            message: '等待采用期间正文已被更新，候选失效，请重新生成',
          },
        ];
        break;
      }
    }

    const deferHeavy = params.deferHeavy === true;
    let landed: { snapshotHash: string };
    try {
      landed = await landChapter({
        db,
        workId,
        chapterId,
        chapterIdx: chapter.idx,
        revisionId: finalRevisionId,
        changes: gate.changes,
        words: finalWords,
        gateReportMetrics: gate.metrics,
        finalStatus: deferHeavy ? 'pending_qa' : 'canonical',
        title: chapter.title,
        now: now(),
      });
    } catch (error) {
      if (error instanceof SameChapterConflictError) {
        lastFailures = [
          {
            code: 'G009',
            message: `同一章对同一字段写了两个不同的值，请合并为一次变更: ${error.message}`,
          },
        ];
        logger.warn('pipeline', '同章改值被拒绝', { chapterId, attempt, field: error.field });
        continue;
      }
      throw error;
    }

    if (deferHeavy) {
      await enqueueHeavyGate(db, {
        workId,
        chapterId,
        chapterIdx: chapter.idx,
        revisionId: finalRevisionId,
        content: finalContent,
        changes: gate.changes,
        draftHits: gate.metrics.bannedHits,
        now: now(),
      });
    }

    await db
      .update(pipelineRuns)
      .set({ status: 'done', attempt, finishedAt: now() })
      .where(eq(pipelineRuns.id, runId));

    logger.info('pipeline', '章节落地', {
      chapterId,
      revisionId: finalRevisionId,
      words: finalWords,
      status: deferHeavy ? 'pending_qa' : 'canonical',
      attempts: attempt,
    });

    if (params.checkpointStore) {
      await createCheckpoint(db, params.checkpointStore, {
        workId,
        chapterId,
        chapterIdx: chapter.idx,
        kind: 'post_land',
        label: `落地后 · 第${chapter.idx}章`,
        now: now(),
      });
    }

    return {
      status: deferHeavy ? 'pending_qa' : 'canonical',
      chapterId,
      revisionId: finalRevisionId,
      words: finalWords,
      warnings: gate.warnings,
      attempts: attempt,
      snapshotHash: landed.snapshotHash,
    };
  }

  await db
    .update(chapters)
    .set({ status: 'rejected' })
    .where(and(eq(chapters.id, chapterId), ne(chapters.status, 'canonical')));
  await db
    .update(pipelineRuns)
    .set({ status: 'failed', errorJson: JSON.stringify(lastFailures), finishedAt: now() })
    .where(eq(pipelineRuns.id, runId));

  logger.warn('pipeline', '章节被打回', {
    chapterId,
    attempts: maxAttempts,
    failures: lastFailures.map((failure) => failure.code),
  });

  return {
    status: 'rejected',
    chapterId,
    revisionId: lastRevisionId,
    failures: lastFailures,
    warnings: lastWarnings,
    attempts: maxAttempts,
  };
}

async function landChapter(input: {
  db: AppDb;
  workId: string;
  chapterId: string;
  chapterIdx: number;
  revisionId: string;
  changes: Changes;
  words: number;
  gateReportMetrics: { words: number; bannedHits: number; bannedSample: string[] };
  finalStatus?: 'canonical' | 'pending_qa';
  title?: string | null;
  now: number;
}): Promise<{ snapshotHash: string }> {
  const { db, workId, chapterId, chapterIdx, revisionId, changes, words, now } = input;
  const finalStatus = input.finalStatus ?? 'canonical';

  const snapshotHash = await db.transaction(async (tx) => {
    const txDb = tx as unknown as AppDb;
    const ops = await applyChangesInTransaction(txDb, { workId, chapterIdx, changes, now });

    // 先把章节置为最终状态，再物化快照：快照只计入 canonical，顺序不能反。
    await txDb
      .update(chapters)
      .set({
        status: finalStatus,
        canonicalRevisionId: revisionId,
        currentRevisionId: revisionId,
        wordCount: words,
        landedAt: now,
        qaPassedAt: finalStatus === 'canonical' ? now : null,
      })
      .where(eq(chapters.id, chapterId));

    // pending_qa 也要刷新快照：正文虽未采用，快照仍需物化到上一正式章（as_of 不前进），
    // 否则下游读不到任何基线事实。persistSnapshot 只计入 canonical 章节。
    const snapshot = await persistSnapshot(txDb, { workId, chapterId, chapterIdx, now });

    await txDb.insert(changeSets).values({
      id: newId('cs'),
      chapterId,
      revisionId,
      payloadJson: JSON.stringify(changes),
      appliedOpsJson: JSON.stringify(ops),
      status: finalStatus === 'canonical' ? 'applied' : 'pending',
      appliedAt: now,
    });

    if (finalStatus === 'canonical') {
      await saveChapterDigest(txDb, {
        workId,
        chapterId,
        chapterIdx,
        title: input.title,
        ops,
        changes,
        now,
      });
    }
    return snapshot?.hash ?? '';
  });

  if (finalStatus === 'canonical') {
    try {
      await indexChapterSemantics(db, {
        workId,
        chapterId,
        chapterIdx,
        title: input.title,
      });
    } catch {
      // 语义索引是可重建缓存，失败不能回滚已通过门禁的正文。
    }
  }

  return { snapshotHash };
}

export { parseChapterOutput };
