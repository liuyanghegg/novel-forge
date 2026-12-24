import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { and, asc, desc, eq, ne } from 'drizzle-orm';
import { anthropicProvider } from '@/agent/providers/anthropic';
import { geminiProvider } from '@/agent/providers/gemini';
import { compatibleProvider, openAIProvider } from '@/agent/providers/openai';
import type { FetchLike, Provider, ProviderKind } from '@/agent/providers/types';
import { registerCoreTools } from '@/agent/tools/defs';
import { createFsCheckpointStore } from './checkpointStore';
import { runChapterPipeline, type PipelineOutcome } from '@/domain/pipeline/chapterPipeline';
import { processQueue } from '@/domain/gates/qaQueue';
import { RULEBOOK } from '@/domain/rules/rulebook';
import { chapterBlueprints, chapterCosts, chapters, gateReports, works } from '@/db/schema';
import { newId } from '@/db/ids';
import type { AppDb } from '@/db/client';
import { openWorkDb, type PipelineDb } from './db';
import { DataStore } from './store';

/**
 * 正文续写驱动（CLI）：对「已有蓝图、还没正文」的作品逐章写下去。
 *
 * 与 autoWrite 的区别：
 * - autoWrite 会自己建章；这个驱动**沿用已有蓝图**（blueprint_ready），不建新章；
 * - 支持 `--until N` 只写到第 N 章，`--max-minutes` 到时优雅停下，可反复续跑；
 * - 每章落库后写一份 `progress.json`，便于长跑监控与断点判断；
 * - 逐章执行轻门禁 → 落地 → 重门禁（deferHeavy + processQueue），失败自动重写。
 *
 * 用法：
 *   node --import ./server/register.mjs dist-server/server/write.js \
 *     --data-dir /tmp/bp500 --work-id w_xxx --until 100 --max-minutes 180
 */

export type WriteArgs = {
  dataDir: string;
  workId: string;
  /** 写到第几章（含），默认全书 */
  until?: number;
  /** 本次最多跑多少分钟，到时停下（可续跑） */
  maxMinutes: number;
  /** 单章硬超时 */
  chapterTimeoutMs: number;
  /** 被门禁打回后的重写次数 */
  retryRejected: number;
  model: string;
  protocol: ProviderKind;
  baseUrl?: string;
  apiKey: string;
  contextWindow: number;
  maxOutputTokens: number;
  /** 每章结束后写进度文件（默认 <data-dir>/write-progress.json） */
  progressFile?: string;
  /** 覆盖作品每章目标字数（不传则用作品设置） */
  targetWords?: number;
};

export type WriteProgress = {
  workId: string;
  workTitle: string;
  targetChapters: number;
  done: number;
  canonical: number;
  failed: number;
  lastIdx: number;
  totalOutputTokens: number;
  startedAt: number;
  updatedAt: number;
  elapsedSec: number;
  chapters: {
    idx: number;
    status: string;
    words?: number;
    attempts: number;
    failure?: string;
    durationMs: number;
  }[];
};

function providerFor(protocol: ProviderKind): Provider {
  switch (protocol) {
    case 'anthropic':
      return anthropicProvider;
    case 'openai':
      return openAIProvider;
    case 'gemini':
      return geminiProvider;
    default:
      return compatibleProvider;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout();
      reject(new Error(`章节生成超时（${ms}ms）`));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

async function chapterStatus(db: AppDb, chapterId: string): Promise<string> {
  const rows = await db
    .select({ status: chapters.status })
    .from(chapters)
    .where(eq(chapters.id, chapterId))
    .limit(1);
  return rows[0]?.status ?? 'unknown';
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

export async function writeChapters(args: WriteArgs): Promise<WriteProgress> {
  registerCoreTools();
  const store = new DataStore(args.dataDir);
  let db: PipelineDb | null = null;
  try {
    const user = store.listUsers().find((item) =>
      existsSync(join(store.userRoot(item.id), 'works', args.workId, 'novel.db'))
    );
    if (!user) throw new Error(`找不到作品 ${args.workId} 所属账号`);
    const dbPath = join(store.userRoot(user.id), 'works', args.workId, 'novel.db');
    db = openWorkDb({ path: dbPath });

    const workRows = await db.db.select().from(works).where(eq(works.id, args.workId)).limit(1);
    const work = workRows[0];
    if (!work) throw new Error('作品不存在');

    // 可选：覆盖每章目标字数。
    // 注意：流水线取 `blueprint.targetWords ?? work.targetWords`，只改 works 不会生效，
    // 必须同步改未落地章节的蓝图，否则算出来的区间与模型实际写的字数对不上。
    if (args.targetWords && args.targetWords !== work.targetWordsPerChapter) {
      await db.db
        .update(works)
        .set({ targetWordsPerChapter: args.targetWords })
        .where(eq(works.id, args.workId));
      const pending = await db.db
        .select({ id: chapters.id })
        .from(chapters)
        .where(and(eq(chapters.workId, args.workId), ne(chapters.status, 'canonical')));
      for (const row of pending) {
        await db.db
          .update(chapterBlueprints)
          .set({ targetWords: args.targetWords })
          .where(eq(chapterBlueprints.chapterId, row.id));
      }
      console.log(
        `[write] 目标字数 ${work.targetWordsPerChapter} → ${args.targetWords}（同步更新 ${pending.length} 章蓝图）`
      );
    }

    const allChapters = await db.db
      .select({ id: chapters.id, idx: chapters.idx, title: chapters.title, status: chapters.status })
      .from(chapters)
      .where(eq(chapters.workId, args.workId))
      .orderBy(asc(chapters.idx));
    if (allChapters.length === 0) throw new Error('作品没有章节蓝图');

    const until = args.until ?? allChapters.length;
    const startIdx = Math.min(
      until,
      // 从第一个非 canonical 开始（续跑）
      (allChapters.find((row) => row.status !== 'canonical')?.idx ?? until + 1)
    );

    const progress: WriteProgress = {
      workId: args.workId,
      workTitle: work.title,
      targetChapters: until,
      done: 0,
      canonical: 0,
      failed: 0,
      lastIdx: startIdx - 1,
      totalOutputTokens: 0,
      startedAt: Date.now(),
      updatedAt: Date.now(),
      elapsedSec: 0,
      chapters: [],
    };
    const progressFile = args.progressFile ?? join(args.dataDir, `write-progress-${args.workId}.json`);
    const flush = () => {
      progress.updatedAt = Date.now();
      progress.elapsedSec = Math.round((progress.updatedAt - progress.startedAt) / 1000);
      mkdirSync(resolve(progressFile, '..'), { recursive: true });
      writeFileSync(progressFile, JSON.stringify(progress, null, 2), 'utf8');
    };

    console.log(
      `[write] 《${progress.workTitle}》共 ${allChapters.length} 章蓝图，本次目标写到第 ${until} 章，从第 ${startIdx} 章开始`
    );

    const provider = providerFor(args.protocol);
    const config = { apiKey: args.apiKey, baseUrl: args.baseUrl, fetchImpl: fetch as unknown as FetchLike };
    const checkpointStore = createFsCheckpointStore(join(store.userRoot(user.id), 'works', args.workId, 'checkpoints'));
    const deadline = Date.now() + args.maxMinutes * 60 * 1000;

    for (let idx = startIdx; idx <= until; idx += 1) {
      if (Date.now() > deadline) {
        console.log(`[write] 到达时间上限（${args.maxMinutes} 分钟），停在写第 ${idx} 章之前`);
        break;
      }
      const target = allChapters.find((row) => row.idx === idx);
      if (!target) {
        console.log(`[write] 缺少第 ${idx} 章蓝图，停止`);
        break;
      }
      if (target.status === 'canonical') {
        progress.canonical += 1;
        progress.done += 1;
        continue;
      }

      const chapterStartedAt = Date.now();
      const usage = { input: 0, output: 0 };
      const writeOnce = (
        signal: AbortSignal,
        options: {
          generationMode?: 'normal' | 'strict' | 'minimal';
          maxAttempts?: number;
        } = {}
      ): Promise<PipelineOutcome> =>
        runChapterPipeline({
          db: db!.db,
          workId: args.workId,
          chapterId: target.id,
          provider,
          providerConfig: config,
          model: args.model,
          contextWindow: args.contextWindow,
          maxOutputTokens: args.maxOutputTokens,
          ask: async () => true,
          checkpointStore,
          deferHeavy: true,
          bannedWords: [],
          signal,
          maxAttempts: options.maxAttempts ?? 3,
          generationMode: options.generationMode,
          onUsage: (item) => {
            usage.input += item.inputTokens;
            usage.output += item.outputTokens;
          },
        });

      const runAttempt = async (options?: {
        generationMode?: 'normal' | 'strict' | 'minimal';
        maxAttempts?: number;
      }): Promise<PipelineOutcome> => {
        const controller = new AbortController();
        try {
          return await withTimeout(
            writeOnce(controller.signal, options),
            args.chapterTimeoutMs,
            () => controller.abort()
          );
        } catch (error) {
          return {
            status: 'error',
            chapterId: target.id,
            message: error instanceof Error ? error.message : String(error),
            attempts: 1,
          };
        }
      };

      let outcome = await runAttempt();
      for (let retry = 0; retry < args.retryRejected; retry += 1) {
        if (outcome.status !== 'rejected' && outcome.status !== 'error') break;
        if (outcome.status === 'error' && outcome.message.includes('超时')) break;
        outcome = await runAttempt({
          generationMode: retry >= 1 ? 'minimal' : 'strict',
          maxAttempts: 1,
        });
      }

      // 瞬时错误（503/连接断开/网络）单独退避重试：长跑里上游抖动很常见，不该一章失败就整轮停
      for (let backoff = 1; outcome.status === 'error' && isTransient(outcome.message) && backoff <= 3; backoff += 1) {
        const waitMs = backoff * 20_000;
        console.log(`[write] 第 ${idx} 章上游抖动（${outcome.message.slice(0, 60)}），${waitMs / 1000}s 后重试 ${backoff}/3`);
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        if (Date.now() > deadline) break;
        outcome = await runAttempt();
      }

      if (outcome.status === 'pending_qa') {
        await processQueue(db.db, { workId: args.workId, rulebook: RULEBOOK, limit: 1 });
      }

      // 重门禁失败原因
      let heavyFailure = await readHeavyFailure(db.db, target.id);
      let status = await chapterStatus(db.db, target.id);
      for (let repair = 0; status !== 'canonical' && repair < 3; repair += 1) {
        if (Date.now() > deadline) break;
        if (outcome.status === 'error' && outcome.message.includes('超时')) break;
        if (status === 'pending_qa_blocked') {
          await db.db
            .update(chapters)
            .set({ status: 'rejected' })
            .where(and(eq(chapters.id, target.id), eq(chapters.status, 'pending_qa_blocked')));
        }
        console.log(`[write] 第 ${idx} 章自动收敛 ${repair + 1}/3：${heavyFailure ?? status}`);
        outcome = await runAttempt({ generationMode: 'minimal', maxAttempts: 1 });
        if (outcome.status === 'pending_qa') {
          await processQueue(db.db, { workId: args.workId, rulebook: RULEBOOK, limit: 1 });
        }
        heavyFailure = await readHeavyFailure(db.db, target.id);
        status = await chapterStatus(db.db, target.id);
      }
      const words = 'words' in outcome ? outcome.words : undefined;
      let outputTokens = usage.output;
      let tokensEstimated = 0;
      if (words && outputTokens < words * 0.6) {
        outputTokens = Math.round(words * 1.1);
        tokensEstimated = 1;
      }
      await db.db.insert(chapterCosts).values({
        id: newId('cost'),
        workId: args.workId,
        chapterId: target.id,
        chapterIdx: idx,
        inputTokens: usage.input,
        outputTokens,
        attempts: outcome.attempts,
        durationMs: Date.now() - chapterStartedAt,
        tokensEstimated,
        createdAt: Date.now(),
      });

      const failure =
        outcome.status === 'rejected'
          ? outcome.failures.map((f) => `${f.code}:${f.message}`).join('; ')
          : outcome.status === 'error'
            ? outcome.message
            : heavyFailure;

      progress.chapters.push({
        idx,
        status,
        words,
        attempts: outcome.attempts,
        failure,
        durationMs: Date.now() - chapterStartedAt,
      });
      progress.done += 1;
      progress.lastIdx = idx;
      progress.totalOutputTokens += outputTokens;
      if (status === 'canonical') progress.canonical += 1;
      else progress.failed += 1;
      flush();

      console.log(
        `[${idx}/${until}] ${status}${words ? ` ${words}字` : ''} ${Math.round((Date.now() - chapterStartedAt) / 1000)}s` +
          `${failure ? ` · ${failure.slice(0, 80)}` : ''}`
      );

      if (status !== 'canonical') {
        console.log(`[write] 第 ${idx} 章本轮未落地（${status}），保留候选；下一次任务自动接续`);
        break;
      }
    }

    flush();
    console.log(
      `[write] 完成：${progress.canonical}/${progress.done} 章 canonical，` +
        `累计 ${progress.totalOutputTokens} 输出 tokens，用时 ${progress.elapsedSec}s`
    );
    console.log(`[write] 进度文件：${progressFile}`);
    return progress;
  } finally {
    db?.close();
    store.close();
  }
}

/** 上游抖动：503/504/连接断开/网络重置，值得退避重试。 */
function isTransient(message: string): boolean {
  return /503|502|504|ECONN|terminated|fetch failed|socket hang up|连接已断开|网络/i.test(message);
}

function parseArgs(argv: string[]): WriteArgs {
  const get = (name: string, fallback?: string): string | undefined => {
    const index = argv.indexOf(`--${name}`);
    return index >= 0 ? argv[index + 1] : fallback;
  };
  const apiKey = get('api-key') ?? process.env.MODEL_API_KEY;
  const workId = get('work-id');
  if (!apiKey) throw new Error('缺少 --api-key 或 MODEL_API_KEY');
  if (!workId) throw new Error('缺少 --work-id');
  return {
    dataDir: resolve(get('data-dir') ?? process.env.DATA_DIR ?? './data'),
    workId,
    until: get('until') ? Number(get('until')) : undefined,
    maxMinutes: Number(get('max-minutes') ?? 120),
    chapterTimeoutMs: Number(get('chapter-timeout-ms') ?? 30 * 60 * 1000),
    retryRejected: Number(get('retry-rejected') ?? 3),
    model: get('model') ?? process.env.MODEL_NAME ?? '',
    protocol: (get('protocol') ?? process.env.MODEL_PROTOCOL ?? 'compatible') as ProviderKind,
    baseUrl: get('base-url') ?? process.env.MODEL_BASE_URL,
    apiKey,
    contextWindow: Number(get('context-window') ?? 64_000),
    maxOutputTokens: Number(get('max-output') ?? 16_384),
    progressFile: get('progress-file'),
    targetWords: get('target-words') ? Number(get('target-words')) : undefined,
  };
}

const isEntry = process.argv[1]?.endsWith('dist-server/server/write.js');
if (isEntry) {
  try {
    void writeChapters(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(`[fatal] ${(error as Error).message}`);
    process.exit(1);
  }
}
