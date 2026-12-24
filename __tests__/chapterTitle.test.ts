import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { chapters, works } from '@/db/schema';
import { updateChapterTitle } from '@/db/repos/works';
import { createTestDb } from './helpers/testDb';

describe('章节标题编辑', () => {
  it('保存标题并支持清空回落到默认', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_t', title: '夜渡', createdAt: 1, updatedAt: 1 });
    await db.insert(chapters).values({ id: 'c_t', workId: 'w_t', idx: 1, status: 'planned' });

    await updateChapterTitle(db, 'c_t', '  夜船初渡  ');
    let rows = await db.select().from(chapters).where(eq(chapters.id, 'c_t'));
    expect(rows[0].title).toBe('夜船初渡');

    await updateChapterTitle(db, 'c_t', '   ');
    rows = await db.select().from(chapters).where(eq(chapters.id, 'c_t'));
    expect(rows[0].title).toBeNull();
  });
});