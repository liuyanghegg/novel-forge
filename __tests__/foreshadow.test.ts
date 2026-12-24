import { describe, expect, it } from 'vitest';
import { applyChanges, ForeshadowOverflowError, ForeshadowReferenceError } from '@/domain/services/changesApply';
import { chapters, foreshadows, works } from '@/db/schema';
import { createTestDb } from './helpers/testDb';

function changes(actions: { code: string; action: string }[]) {
  return {
    chapter_id: 'ch_1',
    fact_updates: [],
    foreshadow_actions: actions.map((a) => ({ ...a, note: 'x' })),
    new_entities: [],
    conflict_updates: [],
    time_advance: { day: 1 },
  } as never;
}

async function setup() {
  const { db } = await createTestDb();
  await db.insert(works).values({ id: 'w', title: 't', hardRulesJson: '[]', targetWordsPerChapter: 300, createdAt: 1, updatedAt: 1 });
  await db.insert(chapters).values({ id: 'ch_1', workId: 'w', idx: 1, title: '第1章', status: 'draft' });
  return db;
}

describe('伏笔账本约束', () => {
  it('单章新埋超过 2 条 → 抛 ForeshadowOverflowError', async () => {
    const db = await setup();
    await expect(
      applyChanges(db, { workId: 'w', chapterIdx: 1, now: Date.now(), changes: changes([
        { code: 'FS-a', action: 'setup' },
        { code: 'FS-b', action: 'setup' },
        { code: 'FS-c', action: 'setup' },
      ]) })
    ).rejects.toBeInstanceOf(ForeshadowOverflowError);
  });

  it('payoff 引用未埋设的 code → 抛 ForeshadowReferenceError', async () => {
    const db = await setup();
    await expect(
      applyChanges(db, { workId: 'w', chapterIdx: 1, now: Date.now(), changes: changes([
        { code: 'FS-不存在', action: 'payoff' },
      ]) })
    ).rejects.toBeInstanceOf(ForeshadowReferenceError);
  });

  it('先埋后收 → 状态变 paid，记录回收章', async () => {
    const db = await setup();
    await applyChanges(db, { workId: 'w', chapterIdx: 1, now: Date.now(), changes: changes([{ code: 'FS-旧照片', action: 'setup' }]) });
    await applyChanges(db, { workId: 'w', chapterIdx: 2, now: Date.now() + 1000, changes: changes([{ code: 'FS-旧照片', action: 'payoff' }]) });
    const rows = await db.select().from(foreshadows);
    expect(rows[0].status).toBe('paid');
    expect(rows[0].payoffChapterIdx).toBe(2);
  });
});
