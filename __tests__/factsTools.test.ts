import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { chapters, entities, entityStates, foreshadows, works } from '@/db/schema';
import { registerCoreTools } from '@/agent/tools/defs';
import { getTool } from '@/agent/tools/registry';
import { createTestDb } from './helpers/testDb';

async function setup() {
  const { db } = await createTestDb();
  await db.insert(works).values({ id: 'w_tl', title: '工具', createdAt: 1, updatedAt: 1 });
  await db.insert(chapters).values({ id: 'c_tl', workId: 'w_tl', idx: 3, status: 'planned' });
  await db.insert(entities).values({ id: 'ent_tl', workId: 'w_tl', kind: 'character', name: '沈舟' });
  registerCoreTools();
  return db;
}

const ctx = (db: unknown) =>
  ({ db, workId: 'w_tl', chapterId: 'c_tl', role: 'writer', now: () => 5_000 }) as never;

describe('状态与伏笔工具', () => {
  it('update_fact 追加一条状态并带上章节号', async () => {
    const db = await setup();
    const tool = getTool('update_fact')!;
    await tool.execute(
      {
        entity_id: 'ent_tl',
        dim: 'state',
        field: '处境',
        value: '摆渡为生',
        reason: '接替父亲',
      },
      ctx(db)
    );

    const rows = await db.select().from(entityStates).where(eq(entityStates.entityId, 'ent_tl'));
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows[0].field).toBe('处境');
    expect(rows[0].chapterIdx).toBe(3);
  });

  it('update_fact 对不存在的实体报错且不落库', async () => {
    const db = await setup();
    const tool = getTool('update_fact')!;
    await expect(
      tool.execute(
        { entity_id: 'ent_missing', dim: 'state', field: '处境', value: 'x', reason: 'y' },
        ctx(db)
      )
    ).rejects.toBeTruthy();
    const rows = await db.select().from(entityStates);
    expect(rows).toHaveLength(0);
  });

  it('set_foreshadow setup 后可查，未埋设的 payoff 被拒', async () => {
    const db = await setup();
    const tool = getTool('set_foreshadow')!;
    await tool.execute({ code: 'F1', action: 'setup', tier: 1, note: '玉佩裂纹' }, ctx(db));

    const rows = await db.select().from(foreshadows).where(eq(foreshadows.workId, 'w_tl'));
    expect(rows.some((row) => row.code === 'F1')).toBe(true);

    await expect(
      tool.execute({ code: 'F9', action: 'payoff' }, ctx(db))
    ).rejects.toBeTruthy();
  });
});