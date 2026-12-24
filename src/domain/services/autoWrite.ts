import type { Provider, ProviderConfig } from '@/agent/providers/types';
import type { AskHandler } from '@/agent/tools/executor';
import type { AppDb } from '@/db/client';
import { chapters, chapterCosts, gateReports, works } from '@/db/schema';
import { newId } from '@/db/ids';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { createNextChapter } from '@/db/repos/works';
import { processQueue } from '@/domain/gates/qaQueue';
import { runChapterPipeline, type PipelineOutcome } from '@/domain/pipeline/chapterPipeline';
import { runPlanner } from '@/domain/pipeline/planner';
import { generateOutlineWithSession } from '@/domain/pipeline/outlineCore';
import type { AntiAiRulebook } from '@/domain/rules/antiAi';
import type { CheckpointStore } from '@/domain/services/checkpoint';
import { logger } from '@/lib/logger';

export type AutoWriteChapterResult = {
  idx: number;
  chapterId: string;
  status: string;
  words?: number;
  attempts: number;
  failure?: string;
};

export type AutoWriteResult = {
  chapters: AutoWriteChapterResult[];
  stoppedReason: 'done' | 'rejected' | 'blocked' | 'error' | 'aborted' | 'timeout' | 'budget' | 'paused';
  outputTokens: number;
  outline?: { created: number; skipped: number };
  planned?: number;
};

/** outline=只出章纲；blueprint=只给待规划章节补蓝图；full=章纲→蓝图→正文。 */
export type AutoWriteScope = 'outline' | 'blueprint' | 'full';

export type AutoWriteParams = {
  db: AppDb;
  workId: string;
  count: number;
  provider: Provider;
  providerConfig: ProviderConfig;
  model: string;
  /** 角色覆盖模型；缺省角色用主模型。 */
  roleModels?: Record<string, string>;
  contextWindow?: number;
  maxOutputTokens?: number;
  ask: AskHandler;
  rulebook: AntiAiRulebook;
  bannedWords?: string[];
  /** 是否先让规划者生成蓝图；失败时回退到建章时的默认蓝图。 */
  planFirst?: boolean;
  /** 并进模式：先准备 planBuffer 章蓝图，正文时并行预排后续蓝图。 */
  parallelPlanning?: boolean;
  /** 并进模式保持的前瞻蓝图数，默认 5。 */
  planBuffer?: number;
  /** 章被门禁打回后自动重写的次数，默认 3。 */
  retryRejected?: number;
  /** 打回或重量校验失败后，自动重排并重新生成的轮数，默认 3。 */
  autoRepairRounds?: number;
  /** 单章硬超时（毫秒），默认 30 分钟。防止任何一层坐死时整段不收敛。 */
  chapterTimeoutMs?: number;
  /** 检查点存储由调用方注入（NS 环境不能 import expo-file-system）。 */
  checkpointStore?: CheckpointStore;
  /** 整轮连写的时长上限，默认 30 分钟，防止手机端长时间占资源。 */
  maxDurationMs?: number;
  /** 本轮允许的输出 token 总量，超出后停止；不传则不限制。 */
  maxOutputTokensTotal?: number;
  /** auto：一直写到完；step：每章完成后等确认。 */
  mode?: 'auto' | 'step';
  /** 本轮做什么：只出章纲 / 只补蓝图 / 章纲+蓝图+正文。默认 full。 */
  scope?: AutoWriteScope;
  /** 是否启用校验者（事实/时间线/伏笔），默认关闭，由调用方显式开启。 */
  enableCritic?: boolean;
  /** 是否启用润色者（去 AI 味），默认关闭，由调用方显式开启。 */
  enablePolisher?: boolean;
  confirmStep?: (info: { idx: number; status: string; words?: number }) => Promise<boolean>;
  authorizeCommit?: NonNullable<Parameters<typeof runChapterPipeline>[0]['authorizeCommit']>;
  onProgress?: (message: string) => void;
  signal?: AbortSignal;
};

async function chapterStatus(db: AppDb, chapterId: string): Promise<string> {
  const rows = await db
    .select({ status: chapters.status })
    .from(chapters)
    .where(eq(chapters.id, chapterId))
    .limit(1);
  return rows[0]?.status ?? 'unknown';
}

async function nextWritableChapter(
  db: AppDb,
  workId: string
): Promise<{ chapterId: string; idx: number }> {
  const pending = await db
    .select({ id: chapters.id, idx: chapters.idx })
    .from(chapters)
    .where(
      and(
        eq(chapters.workId, workId),
        // 被门禁打回的章也允许自动续跑重新进入规划/起草，避免整轮长跑停在单章。
        inArray(chapters.status, [
          'planned',
          'blueprint_ready',
          'rejected',
          'draft_ready',
          'pending_qa_blocked',
          'needs_human',
        ])
      )
    )
    .orderBy(asc(chapters.idx))
    .limit(1);
  if (pending[0]) return { chapterId: pending[0].id, idx: pending[0].idx };
  return createNextChapter(db, workId);
}

async function maxChapterIdx(db: AppDb, workId: string): Promise<number> {
  const rows = await db
    .select({ idx: chapters.idx })
    .from(chapters)
    .where(eq(chapters.workId, workId))
    .orderBy(desc(chapters.idx))
    .limit(1);
  return rows[0]?.idx ?? 0;
}

async function maxCanonicalIdx(db: AppDb, workId: string): Promise<number> {
  const rows = await db
    .select({ idx: chapters.idx })
    .from(chapters)
    .where(and(eq(chapters.workId, workId), eq(chapters.status, 'canonical')))
    .orderBy(desc(chapters.idx))
    .limit(1);
  return rows[0]?.idx ?? 0;
}

async function plannedChapterCount(db: AppDb, workId: string): Promise<number | null> {
  const rows = await db
    .select({ planChapters: works.planChapters })
    .from(works)
    .where(eq(works.id, workId))
    .limit(1);
  const planned = rows[0]?.planChapters;
  return planned && planned > 0 ? planned : null;
}

async function readHeavyFailure(db: AppDb, chapterId: string): Promise<string | undefined> {
  const rows = await db
    .select({ failuresJson: gateReports.failuresJson })
    .from(gateReports)
    .where(and(eq(gateReports.chapterId, chapterId), eq(gateReports.phase, 'heavy')))
    .orderBy(desc(gateReports.createdAt))
    .limit(1);
  if (!rows[0]?.failuresJson) return undefined;
  try {
    const failures = JSON.parse(rows[0].failuresJson) as { code: string; message: string }[];
    return failures.length > 0
      ? failures.map((item) => `${item.code}:${item.message}`).join('; ')
      : undefined;
  } catch {
    return undefined;
  }
}

async function ensureChapterAt(
  db: AppDb,
  workId: string,
  targetIdx: number
): Promise<{ chapterId: string; idx: number }> {
  while ((await maxChapterIdx(db, workId)) < targetIdx) {
    await createNextChapter(db, workId);
  }
  const rows = await db
    .select({ id: chapters.id, idx: chapters.idx })
    .from(chapters)
    .where(and(eq(chapters.workId, workId), eq(chapters.idx, targetIdx)))
    .limit(1);
  if (!rows[0]) throw new Error(`找不到第 ${targetIdx} 章`);
  return { chapterId: rows[0].id, idx: rows[0].idx };
}

async function planOneChapter(
  params: AutoWriteParams,
  chapterId: string,
  idx: number,
  signal: AbortSignal,
  repairContext?: string
): Promise<void> {
  params.onProgress?.(
    repairContext ? `第 ${idx} 章：按打回原因重排蓝图` : `第 ${idx} 章：蓝图生成中`
  );
  const plan = await runPlanner({
    db: params.db,
    workId: params.workId,
    chapterId,
    provider: params.provider,
    providerConfig: params.providerConfig,
    model: params.roleModels?.planner ?? params.model,
    contextWindow: params.contextWindow,
    maxOutputTokens: params.maxOutputTokens,
    ask: params.ask,
    signal,
    repairContext,
  });
  if (!plan.blueprintId) {
    throw new Error(plan.note || `第 ${idx} 章蓝图未生成`);
  }
  params.onProgress?.(`第 ${idx} 章：蓝图就绪`);
}

async function prepareParallelPlanBuffer(
  params: AutoWriteParams,
  signal: AbortSignal
): Promise<number> {
  const buffer = Math.max(1, Math.min(10, params.planBuffer ?? 5));
  const canonical = await maxCanonicalIdx(params.db, params.workId);
  const plannedChapters = await plannedChapterCount(params.db, params.workId);
  const target = Math.min(canonical + buffer, plannedChapters ?? Number.POSITIVE_INFINITY);
  params.onProgress?.(`并进模式：先准备第 ${canonical + 1}-${target} 章蓝图`);
  for (let idx = canonical + 1; idx <= target; idx += 1) {
    if (signal.aborted) break;
    const chapter = await ensureChapterAt(params.db, params.workId, idx);
    try {
      await planOneChapter(params, chapter.chapterId, idx, signal);
    } catch (error) {
      logger.warn('autoWrite', '并进模式初始蓝图失败，沿用已有蓝图', {
        chapterId: chapter.chapterId,
        idx,
        message: error instanceof Error ? error.message : String(error),
      });
      params.onProgress?.(`第 ${idx} 章：初始蓝图失败，沿用已有蓝图`);
    }
  }
  return buffer;
}

/**
 * 自动连写：建章 →（可选）规划 → 起草 → 门禁 → 重量校验 → 下一章。
 * 任何一章没通过就停下，避免把未认证的剧情带进后续章节。
 */
export async function autoWriteChapters(params: AutoWriteParams): Promise<AutoWriteResult> {
  const scope = params.scope ?? 'full';
  if (scope === 'outline') {
    const outline = await generateOutlineWithSession(params.db, params.workId, {
      count: params.count,
      session: {
        provider: params.provider,
        config: params.providerConfig,
        model: params.roleModels?.planner ?? params.model,
      },
    });
    params.onProgress?.(`已生成 ${outline.created} 章章纲`);
    return {
      chapters: [],
      stoppedReason: 'done',
      outputTokens: 0,
      outline: { created: outline.created, skipped: outline.skipped },
    };
  }
  if (scope === 'blueprint') {
    const pendingRows = await params.db
      .select({ id: chapters.id, idx: chapters.idx })
      .from(chapters)
      .where(and(eq(chapters.workId, params.workId), eq(chapters.status, 'planned')))
      .orderBy(chapters.idx)
      .limit(params.count);
    const results: AutoWriteChapterResult[] = [];
    let planned = 0;
    for (const row of pendingRows) {
      const plan = await runPlanner({
        db: params.db,
        workId: params.workId,
        chapterId: row.id,
        provider: params.provider,
        providerConfig: params.providerConfig,
        model: params.roleModels?.planner ?? params.model,
        contextWindow: params.contextWindow,
        maxOutputTokens: params.maxOutputTokens,
        ask: params.ask,
        signal: params.signal,
      });
      if (plan.blueprintId) {
        await params.db
          .update(chapters)
          .set({ status: 'blueprint_ready' })
          .where(eq(chapters.id, row.id));
        planned += 1;
      }
      results.push({
        idx: row.idx,
        chapterId: row.id,
        status: plan.blueprintId ? 'blueprint_ready' : 'planned',
        attempts: 1,
        failure: plan.blueprintId ? undefined : plan.note,
      });
      params.onProgress?.(`第${row.idx}章蓝图${plan.blueprintId ? '已生成' : '未生成'}`);
    }
    return { chapters: results, stoppedReason: 'done', outputTokens: 0, planned };
  }

  const result: AutoWriteResult = { chapters: [], stoppedReason: 'done', outputTokens: 0 };
  const maxDurationMs = params.maxDurationMs ?? 30 * 60 * 1000;
  const startedAt = Date.now();
  let outputTokensUsed = 0;
  const deadlineController = new AbortController();
  const deadlineTimer = setTimeout(() => deadlineController.abort(), maxDurationMs);
  const signal = params.signal
    ? AbortSignal.any([params.signal, deadlineController.signal])
    : deadlineController.signal;
  const parallelPlanning = params.parallelPlanning === true;
  const planBuffer = parallelPlanning
    ? await prepareParallelPlanBuffer(params, signal)
    : Math.max(1, params.planBuffer ?? 5);
  const plannedChapters = parallelPlanning
    ? await plannedChapterCount(params.db, params.workId)
    : null;

  for (let round = 0; round < params.count; round += 1) {
    if (params.signal?.aborted) {
      result.stoppedReason = 'aborted';
      break;
    }
    if (Date.now() - startedAt > maxDurationMs) {
      result.stoppedReason = 'timeout';
      break;
    }
    if (
      params.maxOutputTokensTotal !== undefined &&
      outputTokensUsed >= params.maxOutputTokensTotal
    ) {
      result.stoppedReason = 'budget';
      break;
    }

    const { chapterId, idx } = await nextWritableChapter(params.db, params.workId);
    params.onProgress?.(`第 ${idx} 章：${chapterId ? '已就绪' : '已建章'}`);

    if (parallelPlanning && idx > 1) {
      params.onProgress?.(`第 ${idx} 章：按最新事实校准蓝图`);
      try {
        await planOneChapter(params, chapterId, idx, signal);
      } catch (error) {
        logger.warn('autoWrite', '正文前蓝图校准失败，沿用现有蓝图', {
          chapterId,
          idx,
          message: error instanceof Error ? error.message : String(error),
        });
        params.onProgress?.(`第 ${idx} 章：蓝图校准失败，沿用现有蓝图`);
      }
    }

    if (params.planFirst && !parallelPlanning) {
      params.onProgress?.(`第 ${idx} 章：规划中`);
      try {
        const plan = await runPlanner({
          db: params.db,
          workId: params.workId,
          chapterId,
          provider: params.provider,
          providerConfig: params.providerConfig,
          model: params.model,
          contextWindow: params.contextWindow,
          maxOutputTokens: params.maxOutputTokens,
          ask: params.ask,
          signal,
        });
        if (!plan.blueprintId) {
          logger.warn('autoWrite', '规划未产出蓝图，沿用默认蓝图', { chapterId, note: plan.note });
        }
      } catch (error) {
        logger.warn('autoWrite', '规划失败，沿用默认蓝图', {
          chapterId,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    let aheadPlan: Promise<void> | null = null;
    if (parallelPlanning && idx + planBuffer <= (plannedChapters ?? Number.POSITIVE_INFINITY)) {
      const aheadIdx = idx + planBuffer;
      aheadPlan = ensureChapterAt(params.db, params.workId, aheadIdx)
        .then((ahead) => planOneChapter(params, ahead.chapterId, ahead.idx, signal))
        .catch((error) => {
          logger.warn('autoWrite', '并进模式预排蓝图失败', {
            idx: aheadIdx,
            message: error instanceof Error ? error.message : String(error),
          });
          params.onProgress?.(`第 ${aheadIdx} 章：预排蓝图失败，后续补排`);
        });
    }

    params.onProgress?.(`第 ${idx} 章：起草中`);
    const chapterStartedAt = Date.now();
    const chapterUsage = { input: 0, output: 0 };
    const chapterTimeoutMs = params.chapterTimeoutMs ?? 30 * 60 * 1000;

    const writeOnce = (
      chapterSignal: AbortSignal,
      options: {
        generationMode?: 'normal' | 'strict' | 'minimal';
        maxAttempts?: number;
      } = {}
    ) =>
      runChapterPipeline({
        db: params.db,
        workId: params.workId,
        chapterId,
        provider: params.provider,
        providerConfig: params.providerConfig,
        model: params.model,
        roleModels: params.roleModels,
        contextWindow: params.contextWindow,
        maxOutputTokens: params.maxOutputTokens,
        ask: params.ask,
        checkpointStore: params.checkpointStore,
        enableCritic: params.enableCritic === true,
        enablePolisher: params.enablePolisher === true,
        deferHeavy: true,
        bannedWords: params.bannedWords ?? [],
        maxAttempts: options.maxAttempts ?? 3,
        generationMode: options.generationMode,
        signal: chapterSignal,
        authorizeCommit: params.authorizeCommit,
        onUsage: (usage) => {
          chapterUsage.input += usage.inputTokens;
          chapterUsage.output += usage.outputTokens;
          outputTokensUsed += usage.outputTokens;
        },
      });

    // 单次尝试：看门狗 + 独立 AbortController（重写时不能复用已中止的 signal）。
    const runAttempt = async (options?: {
      generationMode?: 'normal' | 'strict' | 'minimal';
      maxAttempts?: number;
    }): Promise<PipelineOutcome> => {
      const controller = new AbortController();
      const chapterSignal = AbortSignal.any([signal, controller.signal]);
      try {
        return await withTimeout(writeOnce(chapterSignal, options), chapterTimeoutMs, () => {
          params.onProgress?.(`第 ${idx} 章：超时中止`);
          controller.abort();
        });
      } catch (error) {
        return {
          status: 'error',
          chapterId,
          message: error instanceof Error ? error.message : String(error),
          attempts: 1,
        };
      }
    };

    let outcome = await runAttempt();
    // 单章内先按“正常 → 收紧 → 最小可行章”生成；这里只处理生成器或供应层异常后的再生成。
    const retryRejected = Math.max(1, params.retryRejected ?? 3);
    for (let retry = 0; retry < retryRejected; retry += 1) {
      const retriable = outcome.status === 'rejected' || outcome.status === 'error';
      if (!retriable) break;
      if (outcome.status === 'error' && outcome.message.includes('超时')) break;
      params.onProgress?.(
        `第 ${idx} 章：${outcome.status === 'rejected' ? '被打回' : '生成失败'}，自动重写（${retry + 1}/${retryRejected}）`
      );
      if (outcome.status === 'rejected' && (params.planFirst || params.parallelPlanning)) {
        try {
          const reason =
            outcome.failures.map((item) => `${item.code}:${item.message}`).join('; ') ||
            '上一版未通过生成契约';
          await planOneChapter(params, chapterId, idx, signal, reason);
          params.onProgress?.(`第 ${idx} 章：已根据打回结果自动重排蓝图`);
        } catch (error) {
          logger.warn('autoWrite', '打回后重排蓝图失败，沿用原蓝图', {
            chapterId,
            idx,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
      outcome = await runAttempt({
        generationMode: retry >= 1 ? 'minimal' : 'strict',
        maxAttempts: 1,
      });
    }

    if (outcome.status === 'pending_qa') {
      params.onProgress?.(`第 ${idx} 章：重量校验中`);
      await processQueue(params.db, { workId: params.workId, rulebook: params.rulebook, limit: 1 });
    }
    if (aheadPlan) await aheadPlan;

    let heavyFailure = await readHeavyFailure(params.db, chapterId);
    let status = await chapterStatus(params.db, chapterId);

    // 重量门禁失败或生成契约连续失败时，项目自己重排蓝图并换最小可行章，不把章节留给人处理。
    const repairRounds = Math.max(0, params.autoRepairRounds ?? 3);
    for (let repair = 0; status !== 'canonical' && repair < repairRounds; repair += 1) {
      if (params.signal?.aborted) break;
      if (outcome.status === 'error' && outcome.message.includes('超时')) break;
      if (status === 'pending_qa_blocked') {
        await params.db
          .update(chapters)
          .set({ status: 'rejected' })
          .where(and(eq(chapters.id, chapterId), eq(chapters.status, 'pending_qa_blocked')));
      }
      const reason =
        heavyFailure ??
        (outcome.status === 'rejected'
          ? outcome.failures.map((item) => `${item.code}:${item.message}`).join('; ')
          : outcome.status === 'error'
            ? outcome.message
            : '上一版没有达到生成契约');
      params.onProgress?.(
        `第 ${idx} 章：自动收敛 ${repair + 1}/${repairRounds}，换最小可行章`
      );
      try {
        await planOneChapter(params, chapterId, idx, signal, reason);
      } catch (error) {
        logger.warn('autoWrite', '自动收敛阶段重排蓝图失败，沿用现有蓝图', {
          chapterId,
          idx,
          message: error instanceof Error ? error.message : String(error),
        });
      }
      outcome = await runAttempt({ generationMode: 'minimal', maxAttempts: 1 });
      if (outcome.status === 'pending_qa') {
        await processQueue(params.db, { workId: params.workId, rulebook: params.rulebook, limit: 1 });
      }
      heavyFailure = await readHeavyFailure(params.db, chapterId);
      status = await chapterStatus(params.db, chapterId);
    }
    // 上游 usage 上报不可靠（部分响应不带 usage 或只报极少）：中文正文约 1 字≈1 token，
    // 用最终字数兜底估算并标记，避免成本报告被 0 值污染。
    const chapterWords = 'words' in outcome ? (outcome.words ?? 0) : 0;
    let outputTokens = chapterUsage.output;
    let tokensEstimated = 0;
    if (chapterWords > 0 && outputTokens < chapterWords * 0.6) {
      outputTokens = Math.round(chapterWords * 1.1);
      tokensEstimated = 1;
    }
    // 每章成本落库：tokens / 耗时 / 生成本数，供 estimateCost 汇总。
    await params.db.insert(chapterCosts).values({
      id: newId('cost'),
      workId: params.workId,
      chapterId,
      chapterIdx: idx,
      inputTokens: chapterUsage.input,
      outputTokens,
      attempts: outcome.attempts,
      durationMs: Date.now() - chapterStartedAt,
      tokensEstimated,
      createdAt: Date.now(),
    });
    const entry: AutoWriteChapterResult = {
      idx,
      chapterId,
      status,
      attempts: outcome.attempts,
      words: 'words' in outcome ? outcome.words : undefined,
      failure:
        outcome.status === 'rejected'
          ? outcome.failures.map((item) => `${item.code}:${item.message}`).join('; ')
          : outcome.status === 'error'
            ? outcome.message
            : heavyFailure,
    };
    result.chapters.push(entry);
    params.onProgress?.(`第 ${idx} 章：${status}`);

    if (status !== 'canonical') {
      // 未落地的章（打回/被拦/报错）会让顺序门禁拒绝后续章节，直接停下并保留该章。
      if (status === 'pending_qa_blocked') {
        result.stoppedReason = 'blocked';
      } else if (outcome.status === 'error') {
        result.stoppedReason = 'error';
      } else {
        result.stoppedReason = 'rejected';
      }
      break;
    }

    if (params.mode === 'step' && round < params.count - 1) {
      const go = params.confirmStep ? await params.confirmStep(entry) : true;
      if (!go) {
        result.stoppedReason = 'paused';
        break;
      }
    }
  }

  result.outputTokens = outputTokensUsed;
  clearTimeout(deadlineTimer);
  return result;
}

/**
 * 单章硬超时：不依赖内部可中断点。任何一层（provider / DB / 门禁）坐死时，
 * 调用方都会在 ms 后得到错误，而不是永远卡住。超时时先调 onTimeout 尝试中止底层。
 */
async function withTimeout<T>(promise: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout();
      reject(new Error(`章节生成超时（${Math.round(ms / 1000)}s）`));
    }, ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
