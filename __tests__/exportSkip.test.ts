import { describe, expect, it } from 'vitest';
import { chapterRevisions, chapters, works } from '@/db/schema';
import { exportWork, loadExportBook } from '@/domain/export/exportWork';
import { createTestDb } from './helpers/testDb';

describe('导出时跳过空章', () => {
  it('没有正文的章节不进入导出', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_skip', title: '跳章', createdAt: 1, updatedAt: 1 });
    await db.insert(chapters).values([
      { id: 'c1', workId: 'w_skip', idx: 1, title: '有正文', status: 'canonical', currentRevisionId: 'r1' },
      { id: 'c2', workId: 'w_skip', idx: 2, title: '空章', status: 'planned' },
      { id: 'c3', workId: 'w_skip', idx: 3, title: '空白', status: 'planned', currentRevisionId: 'r3' },
    ]);
    await db.insert(chapterRevisions).values([
      {
        id: 'r1',
        chapterId: 'c1',
        version: 1,
        content: '第一章正文。',
        contentHash: 'h1',
        source: 'draft',
        createdAt: 1,
      },
      {
        id: 'r3',
        chapterId: 'c3',
        version: 1,
        content: '   ',
        contentHash: 'h3',
        source: 'draft',
        createdAt: 2,
      },
    ]);

    const book = await loadExportBook(db, 'w_skip');
    expect(book.chapters.map((chapter) => chapter.idx)).toEqual([1]);

    const txt = await exportWork(db, 'w_skip', 'txt');
    expect(txt.text).toContain('第一章正文');
    expect(txt.text).not.toContain('空章');
    expect(txt.text).not.toContain('空白');
  });
});