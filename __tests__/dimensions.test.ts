import { describe, expect, it } from 'vitest';
import { entities, foreshadows, workStates, works } from '@/db/schema';
import {
  listForeshadowRows,
  loadDimensions,
  loadHardRules,
  loadTimeline,
} from '@/db/repos/dimensions';
import { createTestDb } from './helpers/testDb';

async function setup() {
  const { db } = await createTestDb();
  await db.insert(works).values({
    id: 'w_dim',
    title: '渡口',
    hardRulesJson: JSON.stringify(['夜里不摆渡无名客', '船不靠无灯岸']),
    createdAt: 1,
    updatedAt: 1,
  });
  await db.insert(entities).values([
    { id: 'e1', workId: 'w_dim', kind: 'character', name: '沈舟' },
    { id: 'e2', workId: 'w_dim', kind: 'location', name: '渡口' },
    { id: 'e3', workId: 'w_dim', kind: 'secret', name: '父亲死因' },
    { id: 'e4', workId: 'w_dim', kind: 'item', name: '船桨' },
  ]);
  await db.insert(foreshadows).values([
    { id: 'f1', workId: 'w_dim', code: 'FS-001', tier: 1, status: 'open', note: '船底藏物' },
    { id: 'f2', workId: 'w_dim', code: 'FS-002', tier: 2, status: 'paid' },
  ]);
  await db.insert(workStates).values({
    id: 'ws1',
    workId: 'w_dim',
    key: 'timeline',
    valueJson: JSON.stringify({ day: 3, slot: '夜' }),
    chapterIdx: 2,
    updatedAt: 2,
  });
  return db;
}

describe('维度概览', () => {
  it('按 kind 计数并给出摘要', async () => {
    const db = await setup();
    const dims = await loadDimensions(db, 'w_dim');
    const byKey = new Map(dims.map((item) => [item.key, item]));

    expect(byKey.get('character')?.count).toBe(1);
    expect(byKey.get('location')?.count).toBe(1);
    expect(byKey.get('secret')?.count).toBe(1);
    expect(byKey.get('item')?.count).toBe(1);
    expect(byKey.get('faction')?.count).toBe(0);
    expect(byKey.get('foreshadow')?.count).toBe(1);
    expect(byKey.get('foreshadow')?.summary).toContain('FS-001');
    expect(byKey.get('timeline')?.summary).toContain('第 3 天');
    expect(byKey.get('rule')?.count).toBe(2);
  });

  it('读伏笔、时间线与硬规则', async () => {
    const db = await setup();
    const rows = await listForeshadowRows(db, 'w_dim');
    expect(rows).toHaveLength(2);
    expect(rows[0].code).toBe('FS-001');

    const timeline = await loadTimeline(db, 'w_dim');
    expect(timeline?.day).toBe(3);
    expect(timeline?.slot).toBe('夜');

    const rules = await loadHardRules(db, 'w_dim');
    expect(rules).toHaveLength(2);
  });

  it('空作品不报错', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_empty', title: '空', createdAt: 1, updatedAt: 1 });
    const dims = await loadDimensions(db, 'w_empty');
    expect(dims.every((item) => item.count === 0)).toBe(true);
    expect(await loadTimeline(db, 'w_empty')).toBeNull();
    expect(await loadHardRules(db, 'w_empty')).toEqual([]);
  });
});