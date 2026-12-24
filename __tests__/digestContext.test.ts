import { describe, expect, it } from 'vitest';
import { chapters, works } from '@/db/schema';
import { buildChapterContext } from '@/domain/services/chapterContext';
import { saveChapterDigest } from '@/domain/services/digest';
import { createTestDb } from './helpers/testDb';

describe('章后总结进入下一章前情', () => {
  it('digest 写入后第 2 章上下文包含前情', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_dg', title: '渡口纪事', createdAt: 1, updatedAt: 1 });
    await db.insert(chapters).values([
      { id: 'c1_dg', workId: 'w_dg', idx: 1, status: 'canonical' },
      { id: 'c2_dg', workId: 'w_dg', idx: 2, status: 'planned' },
    ]);

    await saveChapterDigest(db, {
      workId: 'w_dg',
      chapterId: 'c1_dg',
      chapterIdx: 1,
      title: '夜船初渡',
      ops: { states: [], foreshadows: [] } as never,
      changes: { new_entities: [] } as never,
      now: 1,
    });

    const result = await buildChapterContext({
      db,
      workId: 'w_dg',
      chapterId: 'c2_dg',
      chapterIdx: 2,
      targetWords: 800,
      contextWindow: 32_000,
    });

    expect(result.text).toContain('前情摘要');
    expect(result.text).toContain('第1章');
  });
});