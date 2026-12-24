import { describe, expect, it } from 'vitest';
import {
  chapterRevisions,
  chapters,
  entities,
  entityStates,
  factSnapshots,
  foreshadows,
  works,
  workStates,
} from '@/db/schema';
import { consistencyCheck } from '@/domain/services/consistency';
import { createTestDb } from './helpers/testDb';

async function seedWork(db: Awaited<ReturnType<typeof createTestDb>>['db'], id: string) {
  await db.insert(works).values({
    id,
    title: '一致性',
    protagonist: '沈舟',
    createdAt: 1,
    updatedAt: 1,
  });
}

async function addChapter(
  db: Awaited<ReturnType<typeof createTestDb>>['db'],
  workId: string,
  idx: number,
  content: string
) {
  const chapterId = `${workId}_c${idx}`;
  const revisionId = `${workId}_r${idx}`;
  await db.insert(chapters).values({
    id: chapterId,
    workId,
    idx,
    status: 'canonical',
    canonicalRevisionId: revisionId,
    currentRevisionId: revisionId,
  });
  await db.insert(chapterRevisions).values({
    id: revisionId,
    chapterId,
    version: 1,
    content,
    contentHash: `h${idx}`,
    source: 'draft',
    createdAt: idx,
  });
  return { chapterId, revisionId };
}

describe('跨章一致性检查', () => {
  it('合规作品返回空数组', async () => {
    const { db } = await createTestDb();
    await seedWork(db, 'w_ok');
    await addChapter(db, 'w_ok', 1, '沈舟接手渡口。');
    await addChapter(db, 'w_ok', 2, '沈舟遇见夜客。');
    await db.insert(workStates).values([
      { id: 'ws1', workId: 'w_ok', key: 'timeline', valueJson: '{"day":1}', chapterIdx: 1, updatedAt: 1 },
      { id: 'ws2', workId: 'w_ok', key: 'timeline', valueJson: '{"day":2}', chapterIdx: 2, updatedAt: 2 },
    ]);

    expect(await consistencyCheck(db, 'w_ok')).toEqual([]);
  });

  it('N001：某章正文缺主角名', async () => {
    const { db } = await createTestDb();
    await seedWork(db, 'w_n1');
    await addChapter(db, 'w_n1', 1, '沈舟接手渡口。');
    await addChapter(db, 'w_n1', 2, '渡口下了一夜雨。');
    const issues = await consistencyCheck(db, 'w_n1');
    expect(issues.some((item) => item.code === 'N001' && item.chapterIdx === 2)).toBe(true);
  });

  it('N002：时间线 day 倒退', async () => {
    const { db } = await createTestDb();
    await seedWork(db, 'w_n2');
    await addChapter(db, 'w_n2', 1, '沈舟。');
    await addChapter(db, 'w_n2', 2, '沈舟。');
    await db.insert(workStates).values([
      { id: 'ws1', workId: 'w_n2', key: 'timeline', valueJson: '{"day":3}', chapterIdx: 1, updatedAt: 1 },
      { id: 'ws2', workId: 'w_n2', key: 'timeline', valueJson: '{"day":2}', chapterIdx: 2, updatedAt: 2 },
    ]);
    const issues = await consistencyCheck(db, 'w_n2');
    expect(issues.some((item) => item.code === 'N002' && item.severity === 'error')).toBe(true);
  });

  it('N003/N004：伏笔回收缺 setup、逾期未收', async () => {
    const { db } = await createTestDb();
    await seedWork(db, 'w_n3');
    for (let idx = 1; idx <= 12; idx += 1) {
      await addChapter(db, 'w_n3', idx, '沈舟。');
    }
    await db.insert(foreshadows).values([
      { id: 'fs1', workId: 'w_n3', code: 'F_BAD', status: 'payoff', setupChapterIdx: null },
      { id: 'fs2', workId: 'w_n3', code: 'F_OLD', status: 'setup', setupChapterIdx: 1 },
    ]);
    const issues = await consistencyCheck(db, 'w_n3');
    expect(issues.some((item) => item.code === 'N003')).toBe(true);
    expect(issues.some((item) => item.code === 'N004')).toBe(true);
  });

  it('N005：快照 asOf 超过已落地章 / 引用不存在实体', async () => {
    const { db } = await createTestDb();
    await seedWork(db, 'w_n5');
    await addChapter(db, 'w_n5', 1, '沈舟。');
    await db.insert(factSnapshots).values({
      id: 'snap1',
      workId: 'w_n5',
      asOfChapterIdx: 5,
      payloadJson: JSON.stringify({ characters: [{ id: 'ent_missing' }] }),
      payloadHash: 'h',
      createdAt: 1,
    });
    const issues = await consistencyCheck(db, 'w_n5');
    const n5 = issues.filter((item) => item.code === 'N005');
    expect(n5.some((item) => item.message.includes('超过最大已落地章'))).toBe(true);
    expect(n5.some((item) => item.message.includes('不存在的实体'))).toBe(true);
  });
});