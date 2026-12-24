import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { chapterBlueprints, chapters, volumes, works } from '@/db/schema';
import { createWork, getWork, listWorks } from '@/db/repos/works';
import { createTestDb } from './helpers/testDb';

describe('作品创建与列表', () => {
  it('一次建出作品/卷/首章/蓝图并带默认值', async () => {
    const { db } = await createTestDb();
    const created = await createWork(db, { title: '夜渡无归人', genre: '悬疑', custom: undefined } as never);

    const work = await getWork(db, created.workId);
    expect(work?.title).toBe('夜渡无归人');
    expect(work?.genre).toBe('悬疑');
    expect(work?.narrativePerson).toBe('third');
    expect(work?.narrativeVoice).toBe('limited');
    expect(work?.targetWordsPerChapter).toBe(3000);
    expect(work?.isShort).toBe(0);

    const volumeRows = await db.select().from(volumes).where(eq(volumes.workId, created.workId));
    expect(volumeRows).toHaveLength(1);
    expect(volumeRows[0].title).toBe('第一卷');

    const chapterRows = await db.select().from(chapters).where(eq(chapters.workId, created.workId));
    expect(chapterRows).toHaveLength(1);
    expect(chapterRows[0].idx).toBe(1);

    const blueprintRows = await db
      .select()
      .from(chapterBlueprints)
      .where(eq(chapterBlueprints.chapterId, chapterRows[0].id));
    expect(blueprintRows.length).toBeGreaterThanOrEqual(1);
  });

  it('listWorks 按更新时间倒序', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values([
      { id: 'w_a', title: '甲', createdAt: 1, updatedAt: 10 },
      { id: 'w_b', title: '乙', createdAt: 2, updatedAt: 30 },
      { id: 'w_c', title: '丙', createdAt: 3, updatedAt: 20 },
    ]);
    const list = await listWorks(db);
    expect(list.map((item) => item.id)).toEqual(['w_b', 'w_c', 'w_a']);
  });
});