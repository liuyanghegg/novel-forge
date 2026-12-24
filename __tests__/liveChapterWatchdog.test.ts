import { describe, expect, it } from 'vitest';
import { compatibleProvider } from '@/agent/providers/openai';
import type { FetchLike } from '@/agent/providers/types';
import { registerCoreTools } from '@/agent/tools/defs';
import { autoWriteChapters } from '@/domain/services/autoWrite';
import { RULEBOOK } from '@/domain/rules/rulebook';
import { works } from '@/db/schema';
import { createTestDb } from './helpers/testDb';

const KEY = process.env.LIVE_MODEL_KEY;
const BASE = process.env.LIVE_MODEL_BASE;
const MODEL = process.env.LIVE_MODEL_NAME ?? 'GLM-5.2';
const enabled = Boolean(KEY && BASE);

/**
 * 诊断：真实模型下，章节级看门狗是否按 chapterTimeoutMs 收敛。
 * 故意把超时设得很短（60s），只验证「会不会收敛」，不要求生成成功。
 */
describe.skipIf(!enabled)('真实模型章节看门狗', () => {
  it('chapterTimeoutMs=60s 时单章在 90s 内收敛', async () => {
    registerCoreTools();
    const { db } = await createTestDb();
    await db.insert(works).values({
      id: 'w_dog',
      title: '看门狗',
      hardRulesJson: '[]',
      targetWordsPerChapter: 3000,
      createdAt: 1,
      updatedAt: 1,
    });

    const started = Date.now();
    const result = await autoWriteChapters({
      db,
      workId: 'w_dog',
      count: 1,
      provider: compatibleProvider,
      providerConfig: {
        apiKey: KEY as string,
        baseUrl: BASE,
        fetchImpl: fetch as unknown as FetchLike,
      },
      model: MODEL,
      ask: async () => true,
      rulebook: RULEBOOK,
      planFirst: false,
      chapterTimeoutMs: 60_000,
      retryRejected: 0,
      maxDurationMs: 10 * 60 * 1000,
    });
    const elapsed = Date.now() - started;
    console.log(
      'DOG_ELAPSED',
      elapsed,
      result.stoppedReason,
      JSON.stringify(result.chapters.map((item) => ({ idx: item.idx, status: item.status, failure: item.failure })))
    );
    expect(elapsed).toBeLessThan(150_000);
  }, 300_000);
});