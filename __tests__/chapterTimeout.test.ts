import { describe, expect, it } from 'vitest';
import type { Provider } from '@/agent/providers/types';
import { works } from '@/db/schema';
import { autoWriteChapters } from '@/domain/services/autoWrite';
import { registerCoreTools } from '@/agent/tools/defs';
import { RULEBOOK } from '@/domain/rules/rulebook';
import { createTestDb } from './helpers/testDb';

describe('章节级硬超时', () => {
  it('模型永不返回时在 chapterTimeoutMs 内收敛为 error', async () => {
    registerCoreTools();
    const { db } = await createTestDb();
    await db.insert(works).values({
      id: 'w_hang',
      title: '挂死',
      hardRulesJson: '[]',
      targetWordsPerChapter: 300,
      createdAt: 1,
      updatedAt: 1,
    });

    const hanging: Provider = {
      kind: 'compatible',
      // 永不产出、永不结束。
      async *stream() {
        await new Promise(() => {});
      },
    };

    const started = Date.now();
    const result = await autoWriteChapters({
      db,
      workId: 'w_hang',
      count: 2,
      provider: hanging,
      providerConfig: { apiKey: 'test' },
      model: 'hung',
      ask: async () => true,
      rulebook: RULEBOOK,
      planFirst: false,
      chapterTimeoutMs: 300,
      retryRejected: 0,
    });
    const elapsed = Date.now() - started;

    expect(result.stoppedReason).toBe('error');
    expect(result.chapters.some((item) => item.failure?.includes('超时'))).toBe(true);
    expect(elapsed).toBeLessThan(5_000);
  }, 20_000);
});