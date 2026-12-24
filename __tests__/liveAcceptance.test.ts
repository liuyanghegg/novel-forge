import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { compatibleProvider } from '@/agent/providers/openai';
import type { FetchLike } from '@/agent/providers/types';
import { registerCoreTools } from '@/agent/tools/defs';
import { DataStore } from '../server/store';
import { JobRunner } from '../server/jobs';
import { formatAcceptanceReport } from '@/domain/services/acceptance';

/**
 * L3 真实模型 30 章连贯性验收（默认跳过，花钱、耗时长）。
 *
 * 运行：
 *   LIVE_ACCEPTANCE=1 LIVE_CHAPTERS=30 LIVE_TARGET_WORDS=1000 npm run test:live-acceptance
 *
 * 判定：
 *   - 落地率 ≥ 90%（30 章里至少 27 章 canonical，模型波动属预期）
 *   - 一致性 N001/N002 无 error
 *   - 跨章 8 字窗口重复率不判 fail
 *   - 其余纬度允许 warn（真实模型不会像脚本模型那样完美）
 * 报告会打印完整 Markdown，可贴进 docs/reports。
 */

const API_KEY = process.env.LIVE_MODEL_KEY ?? '';
const BASE_URL = process.env.LIVE_MODEL_BASE ?? '';
const MODEL = process.env.LIVE_MODEL_NAME ?? '';
const CHAPTERS = Number(process.env.LIVE_CHAPTERS ?? 30);
const TARGET_WORDS = Number(process.env.LIVE_TARGET_WORDS ?? 1000);
const MAX_MINUTES = Number(process.env.LIVE_MAX_MINUTES ?? 90);
const ready = Boolean(API_KEY && BASE_URL && MODEL);
const suite = process.env.LIVE_ACCEPTANCE === '1' && ready ? it : it.skip;

describe('L3 真实模型长篇验收', () => {
  suite(
    `真实模型 ${CHAPTERS} 章：落地率与全纬度指标`,
    async () => {
      registerCoreTools();
      const dir = mkdtempSync(join(tmpdir(), 'nf-live-acc-'));
      const store = new DataStore(dir);
      const user = store.createUser({ username: 'live', password: 'live-password-1' });
      const runner = new JobRunner({
        store,
        provider: compatibleProvider,
        providerConfig: { apiKey: API_KEY, baseUrl: BASE_URL, fetchImpl: fetch as unknown as FetchLike },
        chapterTimeoutMs: 30 * 60 * 1000,
        maxOutputTokens: 16_384,
        contextWindow: 64_000,
        onEvent: (_userId, _jobId, event) => {
          if (event.message) console.log(`[live] ${event.message}`);
        },
      });

      try {
        const work = await runner.createWork(user.id, {
          name: '夜渡无归人',
          genre: '古风',
          premise: '摆渡人沈舟在青石渡口连遇怪客，一桩沉船旧案浮出水面。',
          model: MODEL,
          targetWords: TARGET_WORDS,
        });
        const job = runner.createJob(user.id, { workId: work.id, chapters: CHAPTERS });

        const deadline = Date.now() + MAX_MINUTES * 60 * 1000;
        const startedAt = Date.now();
        await runner.runJob(user.id, job.id).catch((error) => {
          console.log('[live] 作业中断：', error instanceof Error ? error.message : error);
        });
        void deadline;

        const elapsed = Math.round((Date.now() - startedAt) / 1000);
        const report = await runner.getAcceptance(user.id, work.id, {
          expectedChapters: CHAPTERS,
          minWords: Math.floor(TARGET_WORDS * 0.5),
          requireHeavyGates: false,
        });
        if (!report) throw new Error('验收报告为空');

        console.log(`\n[live] 用时 ${elapsed}s，落地 ${report.landedChapters}/${CHAPTERS}\n`);
        console.log(formatAcceptanceReport(report));

        const landedRate = report.landedChapters / CHAPTERS;
        expect(landedRate).toBeGreaterThanOrEqual(0.9);
        const consistencyErrors = report.consistency.filter((issue) => issue.severity === 'error');
        expect(consistencyErrors.filter((issue) => issue.code === 'N001' || issue.code === 'N002')).toHaveLength(0);
        const overlap = report.metrics.find((metric) => metric.id === 'L11-跨章重复');
        expect(overlap?.status).not.toBe('fail');
        const snapshot = report.metrics.find((metric) => metric.id === 'L5-快照');
        expect(snapshot?.status).toBe('pass');
      } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    (MAX_MINUTES + 10) * 60 * 1000
  );
});
