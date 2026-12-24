import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { AppDb } from '../src/db/client';
import { chapters, entities, entityStates, volumes, works } from '../src/db/schema';
import {
  createCheckpoint,
  listCheckpoints,
  restoreCheckpoint,
  type CheckpointStore,
} from '../src/domain/services/checkpoint';
import { createTestDb } from './helpers/testDb';

function memoryStore(): CheckpointStore & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    files,
    async write(id, json) {
      const uri = `mem://${id}`;
      files.set(uri, json);
      return { uri, size: json.length };
    },
    async read(uri) {
      const content = files.get(uri);
      if (content === undefined) throw new Error(`检查点文件不存在: ${uri}`);
      return content;
    },
    async remove(uri) {
      files.delete(uri);
    },
  };
}

async function seed(db: AppDb): Promise<void> {
  await db.insert(works).values({ id: 'w_1', title: '测试书', createdAt: 1, updatedAt: 1 });
  await db.insert(volumes).values({ id: 'v_1', workId: 'w_1', idx: 1, title: '第一卷' });
  await db.insert(chapters).values({
    id: 'ch_1',
    workId: 'w_1',
    volumeId: 'v_1',
    idx: 1,
    title: '第1章',
    status: 'canonical',
    wordCount: 1200,
  });
  await db.insert(entities).values({
    id: 'ent_1',
    workId: 'w_1',
    kind: 'character',
    name: '张三',
    isCanonical: 1,
  });
  await db.insert(entityStates).values({
    id: 'st_1',
    entityId: 'ent_1',
    dim: 'state',
    field: 'realm',
    valueJson: '"筑基后期"',
    chapterIdx: 1,
    updatedAt: 1,
  });
}

describe('checkpoint', () => {
  it('回滚后状态、实体、章节与打点时一致', async () => {
    const { db } = await createTestDb();
    const store = memoryStore();
    await seed(db);

    const created = await createCheckpoint(db, store, {
      workId: 'w_1',
      chapterId: 'ch_1',
      chapterIdx: 1,
      kind: 'pre_generate',
      now: 100,
    });
    expect(created.rowCounts.chapters).toBe(1);
    expect(created.rowCounts.entityStates).toBe(1);

    await db
      .update(entityStates)
      .set({ valueJson: '"金丹初期"' })
      .where(eq(entityStates.id, 'st_1'));
    await db.insert(entities).values({
      id: 'ent_2',
      workId: 'w_1',
      kind: 'character',
      name: '李四',
      isCanonical: 1,
    });
    await db.update(chapters).set({ status: 'rejected', wordCount: 0 }).where(eq(chapters.id, 'ch_1'));

    const result = await restoreCheckpoint(db, store, created.checkpointId);
    expect(result.workId).toBe('w_1');

    const states = await db.select().from(entityStates);
    expect(states).toHaveLength(1);
    expect(JSON.parse(states[0].valueJson)).toBe('筑基后期');

    const entityRows = await db.select().from(entities);
    expect(entityRows.map((row) => row.id)).toEqual(['ent_1']);

    const chapterRows = await db.select().from(chapters);
    expect(chapterRows[0].status).toBe('canonical');
    expect(chapterRows[0].wordCount).toBe(1200);
  });

  it('检查点文件缺失时拒绝回滚且不改库', async () => {
    const { db } = await createTestDb();
    const store = memoryStore();
    await seed(db);

    const created = await createCheckpoint(db, store, {
      workId: 'w_1',
      chapterId: 'ch_1',
      kind: 'manual',
      now: 100,
    });
    store.files.clear();

    await expect(restoreCheckpoint(db, store, created.checkpointId)).rejects.toThrow();

    const chapterRows = await db.select().from(chapters);
    expect(chapterRows).toHaveLength(1);
    expect(chapterRows[0].status).toBe('canonical');
  });

  it('只保留最近 20 个检查点，卷里程碑永久保留', async () => {
    const { db } = await createTestDb();
    const store = memoryStore();
    await seed(db);

    for (let i = 0; i < 24; i += 1) {
      await createCheckpoint(db, store, { workId: 'w_1', kind: 'pre_generate', now: 1000 + i });
    }
    await createCheckpoint(db, store, { workId: 'w_1', kind: 'volume_milestone', now: 2000 });

    const rows = await listCheckpoints(db, 'w_1');
    expect(rows).toHaveLength(21);
    expect(rows.filter((row) => row.kind === 'volume_milestone')).toHaveLength(1);
    expect(store.files.size).toBe(21);
  });
});