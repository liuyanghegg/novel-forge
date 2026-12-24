import { describe, expect, it } from 'vitest';
import { chapters, entities, entityStates, works } from '@/db/schema';
import { materializeSnapshot } from '@/domain/services/snapshotWriter';
import { createTestDb } from './helpers/testDb';

describe('快照覆盖地点与秘密', () => {
  it('location 与 secret 实体会进入快照', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({
      id: 'w_snap',
      title: '渡口',
      hardRulesJson: '[]',
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert(chapters).values({
      id: 'ch_1',
      workId: 'w_snap',
      idx: 1,
      title: '第1章',
      status: 'canonical',
    });
    await db.insert(entities).values([
      { id: 'loc_1', workId: 'w_snap', kind: 'location', name: '渡口' },
      { id: 'sec_1', workId: 'w_snap', kind: 'secret', name: '父亲的死因' },
    ]);
    await db.insert(entityStates).values([
      {
        id: 'st_1',
        entityId: 'loc_1',
        dim: 'state',
        field: 'state',
        valueJson: '"夜里封渡"',
        chapterIdx: 1,
        updatedAt: 1,
      },
      {
        id: 'st_2',
        entityId: 'loc_1',
        dim: 'state',
        field: 'features',
        valueJson: '"石阶湿滑，岸边有旧灯"',
        chapterIdx: 1,
        updatedAt: 1,
      },
      {
        id: 'st_3',
        entityId: 'sec_1',
        dim: 'state',
        field: 'status',
        valueJson: '"已埋线"',
        chapterIdx: 1,
        updatedAt: 1,
      },
    ]);

    const { payload } = await materializeSnapshot(db, 'w_snap', 1);
    expect(payload.locations).toHaveLength(1);
    expect(payload.locations[0].name).toBe('渡口');
    expect(payload.locations[0].state).toBe('夜里封渡');
    expect(payload.locations[0].features).toContain('石阶');
    expect(payload.locations[0].details).toMatchObject({ state: '夜里封渡' });
    expect(payload.registry.find((item) => item.id === 'loc_1')?.name).toBe('渡口');
    expect(payload.secrets).toHaveLength(1);
    expect(payload.secrets[0].status).toBe('已埋线');
  });

  it('地点、物品、事件与誓约的专业档案会进入快照详情', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_profile', title: '档案测试', hardRulesJson: '[]', createdAt: 1, updatedAt: 1 });
    await db.insert(chapters).values({ id: 'ch_1', workId: 'w_profile', idx: 1, title: '第1章', status: 'canonical' });
    await db.insert(entities).values([
      { id: 'loc_1', workId: 'w_profile', kind: 'location', name: '旧码头', profileJson: JSON.stringify({ atmosphere: '潮湿阴冷', landmark: '断桥' }) },
      { id: 'item_1', workId: 'w_profile', kind: 'item', name: '铜钥匙', profileJson: JSON.stringify({ appearance: '齿口磨圆', owner: '老周' }) },
      { id: 'evt_1', workId: 'w_profile', kind: 'event', name: '封渡', profileJson: JSON.stringify({ cause: '洪水', result: '渡船停摆' }) },
      { id: 'oath_1', workId: 'w_profile', kind: 'oath', name: '守船之约', profileJson: JSON.stringify({ parties: '师徒', cost: '十年不得离开渡口' }) },
    ]);
    const { payload } = await materializeSnapshot(db, 'w_profile', 1);
    expect(payload.locations[0].details).toMatchObject({ atmosphere: '潮湿阴冷', landmark: '断桥' });
    expect(payload.items[0]).toMatchObject({ name: '铜钥匙' });
    expect(payload.items[0].details).toMatchObject({ appearance: '齿口磨圆', owner: '老周' });
    expect(payload.events[0].details).toMatchObject({ cause: '洪水', result: '渡船停摆' });
    expect(payload.oaths[0].details).toMatchObject({ parties: '师徒', cost: '十年不得离开渡口' });
  });
});
