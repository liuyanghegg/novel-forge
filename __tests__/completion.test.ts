import { describe, expect, it } from 'vitest';
import { chapters, foreshadows, storyPromises, works } from '@/db/schema';
import { evaluateCompletion } from '@/domain/creation/completion';
import { createTestDb } from './helpers/testDb';

async function setup() {
  const { db } = await createTestDb();
  const now = Date.now();
  await db.insert(works).values({ id: 'w_end', title: '完本测试', createdAt: now, updatedAt: now });
  return db;
}

describe('完本判定', () => {
  it('章数足够但承诺未兑现不能完本', async () => {
    const db = await setup();
    const now = Date.now();
    await db.insert(chapters).values({
      id: 'ch_end',
      workId: 'w_end',
      idx: 100,
      title: '终章',
      status: 'canonical',
    });
    await db.insert(storyPromises).values({
      id: 'p_main',
      workId: 'w_end',
      kind: 'mainline',
      title: '主线',
      description: '找到真相',
      status: 'open',
      createdAt: now,
      updatedAt: now,
    });
    const report = await evaluateCompletion(db, 'w_end');
    expect(report.ready).toBe(false);
    expect(report.blockers.some((item) => item.code === 'C002')).toBe(true);
  });

  it('承诺与伏笔有正文证据后才能通过', async () => {
    const db = await setup();
    const now = Date.now();
    await db.insert(chapters).values({
      id: 'ch_end',
      workId: 'w_end',
      idx: 100,
      title: '终章',
      status: 'canonical',
    });
    await db.insert(storyPromises).values({
      id: 'p_main',
      workId: 'w_end',
      kind: 'mainline',
      title: '主线',
      description: '找到真相',
      status: 'fulfilled',
      evidenceJson: JSON.stringify([{ chapterIdx: 100, quote: '他终于打开了那扇门。' }]),
      createdAt: now,
      updatedAt: now,
    });
    const report = await evaluateCompletion(db, 'w_end');
    expect(report.ready).toBe(true);
  });

  it('放弃线索和未处理伏笔阻断完本', async () => {
    const db = await setup();
    const now = Date.now();
    await db.insert(storyPromises).values({
      id: 'p_main',
      workId: 'w_end',
      kind: 'mainline',
      title: '主线',
      description: '找到真相',
      status: 'dropped',
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(foreshadows).values({
      id: 'fs_1',
      workId: 'w_end',
      code: 'FS-钥匙',
      status: 'open',
      setupChapterIdx: 3,
    });
    const report = await evaluateCompletion(db, 'w_end');
    expect(report.ready).toBe(false);
    expect(report.blockers.map((item) => item.code)).toEqual(expect.arrayContaining(['C003', 'C007']));
  });
});
