import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { chapterRevisions, chapters, works } from '@/db/schema';
import {
  createNextChapter,
  getLatestChapter,
  getRevisionContent,
  latestCanonicalRevisionId,
  listChapterRevisions,
  listChapters,
} from '@/db/repos/works';
import { createTestDb } from './helpers/testDb';

async function seed(db: Awaited<ReturnType<typeof createTestDb>>['db'], workId: string) {
  await db.insert(works).values({ id: workId, title: `书-${workId}`, createdAt: 1, updatedAt: 1 });
}

describe('章节递增与查询', () => {
  it('同作品连续建章序号递增，不同作品互不影响', async () => {
    const { db } = await createTestDb();
    await seed(db, 'w_a');
    await seed(db, 'w_b');

    const a1 = await createNextChapter(db, 'w_a');
    const a2 = await createNextChapter(db, 'w_a');
    const b1 = await createNextChapter(db, 'w_b');

    expect(a1.idx).toBe(1);
    expect(a2.idx).toBe(2);
    expect(b1.idx).toBe(1);

    const rows = await listChapters(db, 'w_a');
    expect(rows.map((row) => row.idx)).toEqual([1, 2]);
  });

  it('getLatestChapter 取序号最大的章节', async () => {
    const { db } = await createTestDb();
    await seed(db, 'w_l');
    await createNextChapter(db, 'w_l');
    const second = await createNextChapter(db, 'w_l');
    const latest = await getLatestChapter(db, 'w_l');
    expect(latest?.id).toBe(second.chapterId);
  });

  it('没有 canonical 修订时返回 null', async () => {
    const { db } = await createTestDb();
    await seed(db, 'w_c');
    const created = await createNextChapter(db, 'w_c');
    const revision = await latestCanonicalRevisionId(db, created.chapterId);
    expect(revision).toBeNull();

    const rows = await db.select().from(chapters).where(eq(chapters.id, created.chapterId));
    expect(rows[0].status).not.toBe('canonical');
  });

  it('有 canonical 修订时返回其 id，修订列表按版本降序', async () => {
    const { db } = await createTestDb();
    await seed(db, 'w_cr');
    const created = await createNextChapter(db, 'w_cr');
    await db.insert(chapterRevisions).values([
      {
        id: 'rev_cr1',
        chapterId: created.chapterId,
        version: 1,
        content: '第一版',
        contentHash: 'h1',
        source: 'draft',
        createdAt: 1,
      },
      {
        id: 'rev_cr2',
        chapterId: created.chapterId,
        version: 2,
        content: '第二版',
        contentHash: 'h2',
        source: 'polisher',
        createdAt: 2,
      },
    ]);
    await db
      .update(chapters)
      .set({ canonicalRevisionId: 'rev_cr2', currentRevisionId: 'rev_cr2', status: 'canonical' })
      .where(eq(chapters.id, created.chapterId));

    expect(await latestCanonicalRevisionId(db, created.chapterId)).toBe('rev_cr2');
    expect(await getRevisionContent(db, 'rev_cr1')).toBe('第一版');
    expect(await getRevisionContent(db, 'rev_missing')).toBeNull();

    const revisions = await listChapterRevisions(db, created.chapterId);
    expect(revisions.map((row) => row.version)).toEqual([2, 1]);
  });
});