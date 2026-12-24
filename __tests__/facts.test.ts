import { describe, expect, it } from 'vitest';
import { loadWorkFacts } from '@/db/repos/facts';
import { entities, entityStates, works } from '@/db/schema';
import { createTestDb } from './helpers/testDb';

async function setup() {
  const { db } = await createTestDb();
  await db.insert(works).values({ id: 'w_1', title: '测试书', createdAt: 1, updatedAt: 1 });
  await db.insert(entities).values([
    { id: 'ent_a', workId: 'w_1', kind: 'character', name: '张三' },
    { id: 'ent_b', workId: 'w_1', kind: 'item', name: '玉佩' },
  ]);
  await db.insert(entityStates).values([
    {
      id: 's_1',
      entityId: 'ent_a',
      dim: 'state',
      field: 'location',
      valueJson: '"码头"',
      chapterIdx: 1,
      updatedAt: 1,
    },
    {
      id: 's_2',
      entityId: 'ent_a',
      dim: 'state',
      field: 'location',
      valueJson: '"渡口茶棚"',
      chapterIdx: 3,
      updatedAt: 3,
    },
    {
      id: 's_3',
      entityId: 'ent_a',
      dim: 'character',
      field: 'desire',
      valueJson: '"赎回家宅"',
      chapterIdx: 1,
      updatedAt: 1,
    },
    {
      id: 's_4',
      entityId: 'ent_b',
      dim: 'item',
      field: 'holder',
      valueJson: '"ent_a"',
      chapterIdx: 2,
      updatedAt: 2,
    },
  ]);
  return db;
}

describe('loadWorkFacts', () => {
  it('按实体分组，latest 取每个字段的最新一章', async () => {
    const db = await setup();
    const groups = await loadWorkFacts(db, 'w_1');

    const zhang = groups.find((group) => group.entityId === 'ent_a');
    expect(zhang?.latest).toHaveLength(2);
    expect(zhang?.latest.find((row) => row.field === 'location')?.value).toBe('渡口茶棚');
    expect(zhang?.latest.find((row) => row.field === 'location')?.chapterIdx).toBe(3);
    expect(zhang?.history).toHaveLength(3);

    const jade = groups.find((group) => group.entityId === 'ent_b');
    expect(jade?.latest[0]).toMatchObject({ field: 'holder', value: 'ent_a', chapterIdx: 2 });
  });

  it('没有状态记录的实体也返回，history 为空', async () => {
    const db = await setup();
    await db.insert(entities).values({ id: 'ent_c', workId: 'w_1', kind: 'faction', name: '漕帮' });

    const groups = await loadWorkFacts(db, 'w_1');
    const faction = groups.find((group) => group.entityId === 'ent_c');
    expect(faction?.history).toHaveLength(0);
    expect(faction?.latest).toHaveLength(0);
  });

  it('只返回当前作品的实体', async () => {
    const db = await setup();
    await db.insert(works).values({ id: 'w_2', title: '另一本', createdAt: 2, updatedAt: 2 });
    await db.insert(entities).values({ id: 'ent_x', workId: 'w_2', kind: 'character', name: '李四' });

    const groups = await loadWorkFacts(db, 'w_1');
    expect(groups.map((group) => group.entityId)).not.toContain('ent_x');
  });
});