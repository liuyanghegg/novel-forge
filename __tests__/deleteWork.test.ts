import { describe, expect, it } from 'vitest';
import { chapters, entities, entityStates, works } from '@/db/schema';
import { createWork, deleteWork, getWork, listWorks } from '@/db/repos/works';
import { createTestDb } from './helpers/testDb';

describe('删除作品', () => {
  it('删除后作品与章节、人物、状态都不再存在', async () => {
    const { db } = await createTestDb();
    const created = await createWork(db, { title: '待删作品', protagonist: '张三' });

    await db.insert(entities).values({
      id: 'ent_del',
      workId: created.workId,
      kind: 'character',
      name: '张三',
    });
    await db.insert(entityStates).values({
      id: 'st_del',
      entityId: 'ent_del',
      dim: 'state',
      field: 'location',
      valueJson: '"码头"',
      chapterIdx: 1,
      updatedAt: 1,
    });

    await deleteWork(db, created.workId);

    expect(await listWorks(db)).toHaveLength(0);
    expect(await getWork(db, created.workId)).toBeNull();
    expect(await db.select().from(chapters)).toHaveLength(0);
    expect(await db.select().from(entities)).toHaveLength(0);
    expect(await db.select().from(entityStates)).toHaveLength(0);
    expect(await db.select().from(works)).toHaveLength(0);
  });

  it('只删指定作品，不影响其他作品', async () => {
    const { db } = await createTestDb();
    const first = await createWork(db, { title: '保留' });
    const second = await createWork(db, { title: '删除' });

    await deleteWork(db, second.workId);

    const remaining = await listWorks(db);
    expect(remaining).toHaveLength(1);
    expect(remaining[0].id).toBe(first.workId);
  });
});