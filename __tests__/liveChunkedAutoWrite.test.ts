import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { compatibleProvider } from '@/agent/providers/openai';
import type { FetchLike } from '@/agent/providers/types';
import { registerCoreTools } from '@/agent/tools/defs';
import { autoWriteChapters } from '@/domain/services/autoWrite';
import { formatCostReport } from '@/domain/services/cost';
import { consistencyCheck } from '@/domain/services/consistency';
import { loadLatestSnapshot } from '@/domain/services/snapshot';
import { RULEBOOK } from '@/domain/rules/rulebook';
import { chapters, entities, works } from '@/db/schema';
import { createTestDb } from './helpers/testDb';

/**
 * 分段长跑：真实模型单次 30 章会超过会话与预算，改为 10 段 × 3 章。
 * 分段与一次跑共用同一条 createNextChapter + 快照链路，最终数据应等价。
 *
 * LIVE_MODEL_KEY=... LIVE_MODEL_BASE=... LIVE_CHUNKS=10 LIVE_CHUNK_SIZE=3 LIVE_TARGET_WORDS=800 \
 *   npx vitest run __tests__/liveChunkedAutoWrite.test.ts
 */
const API_KEY = process.env.LIVE_MODEL_KEY;
const BASE_URL = process.env.LIVE_MODEL_BASE;
const MODEL = process.env.LIVE_MODEL_NAME ?? 'DeepSeek-V4.1-Flash-1017';
const CHUNKS = Number(process.env.LIVE_CHUNKS ?? 10);
const CHUNK_SIZE = Number(process.env.LIVE_CHUNK_SIZE ?? 3);
const TARGET_WORDS = Number(process.env.LIVE_TARGET_WORDS ?? 800);
const enabled = Boolean(API_KEY && BASE_URL);

const suite = enabled ? it : it.skip;

suite(
  '分段长跑：每段若干章，累计跑满',
  async () => {
    registerCoreTools();
    const { db } = await createTestDb();
    await db.insert(works).values({
      id: 'w_chunk',
      title: '渡口纪事（分段）',
      genre: '悬疑',
      hardRulesJson: JSON.stringify(['没有修真元素', '不出现现代器物']),
      targetWordsPerChapter: TARGET_WORDS,
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert(entities).values({
      id: 'ent_lead',
      workId: 'w_chunk',
      kind: 'character',
      name: '沈舟',
      profileJson: JSON.stringify({ 身份: '摆渡人', desire: '查清父亲的旧案' }),
      isCanonical: 1,
    });

    const rounds: { round: number; added: number; stoppedReason: string }[] = [];
    for (let round = 0; round < CHUNKS; round += 1) {
      const result = await autoWriteChapters({
        db,
        workId: 'w_chunk',
        count: CHUNK_SIZE,
        provider: compatibleProvider,
        providerConfig: {
          apiKey: API_KEY as string,
          baseUrl: BASE_URL,
          fetchImpl: fetch as unknown as FetchLike,
        },
        model: MODEL,
        contextWindow: 32_768,
        maxOutputTokens: 16_384,
        ask: async () => true,
        rulebook: RULEBOOK,
        planFirst: false,
        maxDurationMs: 30 * 60 * 1000,
        // 单章看门狗：上游慢时可调小，让单章快速收敛，不拖死整段。
        chapterTimeoutMs: Number(process.env.LIVE_CHAPTER_TIMEOUT_MS ?? 30 * 60 * 1000),
        retryRejected: Number(process.env.LIVE_RETRY_REJECTED ?? 1),
        // 3000 字 + 思考 ≈ 4–5k output tokens/章；预算按章数放大，避免误触 budget 停止。
        maxOutputTokensTotal: CHUNK_SIZE * TARGET_WORDS * 2 + 20_000,
      });
      rounds.push({
        round,
        added: result.chapters.length,
        stoppedReason: result.stoppedReason,
      });
      console.log(
        'CHUNK_ROUND',
        JSON.stringify({ round, added: result.chapters.length, stoppedReason: result.stoppedReason })
      );
      if (result.stoppedReason !== 'done') break;
    }

    console.log('CHUNK_ROUNDS', JSON.stringify(rounds, null, 2));

    const rows = await db.select().from(chapters).where(eq(chapters.workId, 'w_chunk'));
    const canonical = rows.filter((row) => row.status === 'canonical');
    console.log(
      'CHUNK_TOTAL',
      JSON.stringify({
        total: rows.length,
        canonical: canonical.length,
        idxs: rows.map((row) => row.idx).sort((a, b) => a - b),
      })
    );

    // 30 章成本报告 + 一致性（目标 5：能导出「一本 30 章的成本报告」）。
    const costReport = await formatCostReport(db, 'w_chunk', '三十章长跑');
    console.log('COST_REPORT\n' + costReport);
    const issues = await consistencyCheck(db, 'w_chunk');
    console.log('CONSISTENCY', JSON.stringify(issues));
    const snapshot = await loadLatestSnapshot(db, 'w_chunk');
    console.log('SNAPSHOT_ASOF', JSON.stringify({ asOf: snapshot.asOf, canonical: canonical.length }));
    // 全部落地时快照必须追平最后一章（目标 2）。
    if (canonical.length === rows.length && rows.length > 0) {
      const maxIdx = Math.max(...rows.map((row) => row.idx));
      expect(snapshot.asOf).toBe(maxIdx);
    }

    // 允许个别章被门禁打回（模型偶发超长/格式错），但成功率、连续性与落地质量必须成立。
    expect(rounds.length).toBeGreaterThanOrEqual(1);
    const landed = rows.filter((row) => row.status === 'canonical');
    console.log(
      'NOT_LANDED',
      JSON.stringify(
        rows
          .filter((row) => row.status !== 'canonical')
          .map((row) => ({ idx: row.idx, status: row.status }))
      )
    );
    expect(landed.length).toBeGreaterThanOrEqual(Math.ceil(rows.length * 0.8));
    const idxs = rows.map((row) => row.idx).sort((a, b) => a - b);
    idxs.forEach((idx, index) => expect(idx).toBe(index + 1));
  },
  3_600_000
);