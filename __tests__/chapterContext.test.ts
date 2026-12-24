import { describe, expect, it } from 'vitest';
import { chapters, entities, works } from '@/db/schema';
import { buildChapterContext } from '@/domain/services/chapterContext';
import { createTestDb } from './helpers/testDb';

async function seedWork(id: string, extra: Record<string, unknown> = {}) {
  const { db } = await createTestDb();
  await db.insert(works).values({ id, title: '渡口纪事', createdAt: 1, updatedAt: 1, ...extra });
  await db.insert(chapters).values({ id: `${id}_c1`, workId: id, idx: 1, status: 'planned' });
  return db;
}

describe('章节上下文的题材规范', () => {
  it('选中题材包后注入题材规范', async () => {
    const db = await seedWork('w_pack', { genrePackId: 'genre-悬疑' });
    const result = await buildChapterContext({
      db,
      workId: 'w_pack',
      chapterId: 'w_pack_c1',
      chapterIdx: 1,
      targetWords: 800,
      contextWindow: 32_000,
    });
    expect(result.text).toContain('题材规范（悬疑）');
    expect(result.text).toContain('【题材锚点】');
  });

  it('未选题材包时不注入', async () => {
    const db = await seedWork('w_plain');
    const result = await buildChapterContext({
      db,
      workId: 'w_plain',
      chapterId: 'w_plain_c1',
      chapterIdx: 1,
      targetWords: 800,
      contextWindow: 32_000,
    });
    expect(result.text).not.toContain('题材规范');
  });

  it('无蓝图时用占位文本，不崩溃', async () => {
    const db = await seedWork('w_nb');
    const result = await buildChapterContext({
      db,
      workId: 'w_nb',
      chapterId: 'w_nb_c1',
      chapterIdx: 1,
      targetWords: 800,
      contextWindow: 32_000,
    });
    expect(result.text).toContain('（未指定）');
    expect(result.text).toContain('本章生成契约（起草前先锁定）');
  });

  it('作品不存在时返回空骨架而不抛错', async () => {
    const { db } = await createTestDb();
    const result = await buildChapterContext({
      db,
      workId: 'missing',
      chapterId: 'c_missing',
      chapterIdx: 1,
      targetWords: 800,
      contextWindow: 32_000,
    });
    expect(result.text).toContain('世界硬规则（不可违反）');
  });

  it('超长实体名不破坏组装', async () => {
    const db = await seedWork('w_long');
    await db.insert(entities).values({
      id: 'ent_long',
      workId: 'w_long',
      kind: 'character',
      name: '沈'.repeat(200),
    });
    const result = await buildChapterContext({
      db,
      workId: 'w_long',
      chapterId: 'w_long_c1',
      chapterIdx: 1,
      targetWords: 800,
      contextWindow: 32_000,
    });
    expect(result.text.length).toBeGreaterThan(0);
    expect(result.text).toContain('上一章结尾（只用于语气衔接）');
  });
});
