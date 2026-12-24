import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { chapterRevisions, chapters, qaJobs, works } from '@/db/schema';
import { reviveRevision } from '@/domain/services/revive';
import { createTestDb } from './helpers/testDb';

describe('版本回滚（重过门禁）', () => {
  it('旧版本复制成新修订并排队校验', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_rv', title: '夜渡', createdAt: 1, updatedAt: 1 });
    await db.insert(chapters).values({
      id: 'c_rv',
      workId: 'w_rv',
      idx: 1,
      status: 'canonical',
      currentRevisionId: 'rev_v2',
    });
    await db.insert(chapterRevisions).values([
      {
        id: 'rev_v1',
        chapterId: 'c_rv',
        version: 1,
        content: '沈舟接手渡口。',
        contentHash: 'h1',
        source: 'draft',
        createdAt: 1,
      },
      {
        id: 'rev_v2',
        chapterId: 'c_rv',
        version: 2,
        content: '沈舟接手渡口，夜里听见水声。',
        contentHash: 'h2',
        source: 'draft',
        createdAt: 2,
      },
    ]);

    const result = await reviveRevision(db, 'c_rv', 'rev_v1');
    expect(result.words).toBe(6);

    const rows = await db.select().from(chapterRevisions).where(eq(chapterRevisions.chapterId, 'c_rv'));
    const created = rows.find((row) => row.id === result.revisionId);
    expect(created?.source).toBe('rollback');
    expect(created?.parentRevisionId).toBe('rev_v1');
    expect(created?.version).toBe(3);
    expect(created?.content).toBe('沈舟接手渡口。');

    const chapterRows = await db.select().from(chapters).where(eq(chapters.id, 'c_rv'));
    expect(chapterRows[0].currentRevisionId).toBe(result.revisionId);
    expect(chapterRows[0].status).toBe('pending_qa');

    const jobs = await db.select().from(qaJobs).where(eq(qaJobs.chapterId, 'c_rv'));
    expect(jobs.length).toBeGreaterThanOrEqual(1);
  });

  it('空版本拒绝', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_rv2', title: '夜渡', createdAt: 1, updatedAt: 1 });
    await db.insert(chapters).values({ id: 'c_rv2', workId: 'w_rv2', idx: 1, status: 'planned' });
    await db.insert(chapterRevisions).values({
      id: 'rev_empty',
      chapterId: 'c_rv2',
      version: 1,
      content: '   ',
      contentHash: 'h',
      source: 'draft',
      createdAt: 1,
    });
    await expect(reviveRevision(db, 'c_rv2', 'rev_empty')).rejects.toThrow('没有正文');
  });
});