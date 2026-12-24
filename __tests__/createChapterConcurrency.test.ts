import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { chapters, works } from '@/db/schema';
import { createNextChapter } from '@/db/repos/works';
import { createTestDb } from './helpers/testDb';

describe('并发建章', () => {
  it('两次并发调用得到不同序号，不撞号', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_cc', title: '并发建章', createdAt: 1, updatedAt: 1 });

    const [first, second] = await Promise.all([
      createNextChapter(db, 'w_cc'),
      createNextChapter(db, 'w_cc'),
    ]);

    expect([first.idx, second.idx].sort()).toEqual([1, 2]);

    const rows = await db.select().from(chapters).where(eq(chapters.workId, 'w_cc'));
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((row) => row.idx)).size).toBe(2);
    expect(new Set(rows.map((row) => row.id)).size).toBe(2);
  });

  it('三次并发仍然序号连续', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_cc2', title: '三并发', createdAt: 1, updatedAt: 1 });

    const created = await Promise.all([
      createNextChapter(db, 'w_cc2'),
      createNextChapter(db, 'w_cc2'),
      createNextChapter(db, 'w_cc2'),
    ]);
    expect(created.map((item) => item.idx).sort()).toEqual([1, 2, 3]);
  });
});