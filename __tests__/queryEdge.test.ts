import { describe, expect, it } from 'vitest';
import { getChapter, getWork, listChapterRevisions, listChapters } from '@/db/repos/works';
import { createTestDb } from './helpers/testDb';

describe('查询边界', () => {
  it('作品与章节不存在时返回 null', async () => {
    const { db } = await createTestDb();
    expect(await getWork(db, 'w_missing')).toBeNull();
    expect(await getChapter(db, 'c_missing')).toBeNull();
  });

  it('空作品的章节列表为空数组', async () => {
    const { db } = await createTestDb();
    expect(await listChapters(db, 'w_none')).toEqual([]);
  });

  it('空章节的修订列表为空数组', async () => {
    const { db } = await createTestDb();
    expect(await listChapterRevisions(db, 'c_none')).toEqual([]);
  });
});