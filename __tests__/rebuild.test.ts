import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Provider } from '../src/agent/providers/types';
import type { AppDb } from '../src/db/client';
import { chapterBlueprints, chapters, changeSets, entities, entityStates, volumes, works } from '../src/db/schema';
import { runChapterPipeline } from '../src/domain/pipeline/chapterPipeline';
import { rebuildSnapshots } from '../src/domain/services/rebuild';
import { createTestDb } from './helpers/testDb';
import type { Changes } from '../src/domain/protocol/changes';

const BODY = '张三踏进渡口，雨还没停。他摸了摸袖中的玉佩，裂纹比昨日更长。'.repeat(14);

function output(chapterId: string, patch: Partial<Changes> = {}): string {
  const changes: Changes = {
    chapter_id: chapterId,
    fact_updates: [],
    foreshadow_actions: [],
    new_entities: [],
    conflict_updates: [],
    time_advance: {},
    ...patch,
  };
  return `${BODY}\n---CHANGES---\n${JSON.stringify(changes)}`;
}

function providerOf(outputs: string[]): Provider {
  let index = 0;
  return {
    kind: 'compatible',
    async *stream() {
      const value = outputs[Math.min(index, outputs.length - 1)];
      index += 1;
      yield { type: 'text', delta: value };
      yield { type: 'done', finishReason: 'stop' };
    },
  };
}

async function setup(): Promise<AppDb> {
  const { db } = await createTestDb();
  await db.insert(works).values({ id: 'w_1', title: '测试书', targetWordsPerChapter: 300, createdAt: 1, updatedAt: 1 });
  await db.insert(volumes).values({ id: 'v_1', workId: 'w_1', idx: 1, title: '第一卷' });
  for (const idx of [1, 2]) {
    await db.insert(chapters).values({
      id: `ch_${idx}`,
      workId: 'w_1',
      volumeId: 'v_1',
      idx,
      title: `第${idx}章`,
    });
    await db.insert(chapterBlueprints).values({
      id: `bp_${idx}`,
      chapterId: `ch_${idx}`,
      version: 1,
      goal: '推进',
      sceneBeatsJson: '[]',
      targetWords: 300,
      createdAt: 1,
      isActive: 1,
    });
  }
  await db.insert(entities).values({
    id: 'ent_zhang',
    workId: 'w_1',
    kind: 'character',
    name: '张三',
    isCanonical: 1,
  });
  return db;
}

const base = {
  workId: 'w_1',
  providerConfig: { apiKey: 'test' },
  model: 'test-model',
  ask: async () => true,
  maxAttempts: 1,
  now: () => 1000,
};

describe('快照重建与落地幂等', () => {
  it('rebuild 结果与增量写入的哈希一致', async () => {
    const db = await setup();
    const provider = providerOf([
      output('ch_1', {
        fact_updates: [{ entity_id: 'ent_zhang', dim: 'state', field: 'realm', value: '筑基', reason: '开篇' }],
      }),
      output('ch_2', {
        fact_updates: [{ entity_id: 'ent_zhang', dim: 'state', field: 'realm', value: '金丹', reason: '破境' }],
        time_advance: { day: 3 },
      }),
    ]);

    const first = await runChapterPipeline({ ...base, db, chapterId: 'ch_1', provider });
    expect(first.status).toBe('canonical');
    const second = await runChapterPipeline({ ...base, db, chapterId: 'ch_2', provider });
    expect(second.status).toBe('canonical');

    const rebuilt = await rebuildSnapshots(db, 'w_1');
    expect(rebuilt.rebuilt).toHaveLength(2);
    expect(rebuilt.rebuilt[0].hash).toBe(first.status === 'canonical' ? first.snapshotHash : '');
    expect(rebuilt.rebuilt[1].hash).toBe(second.status === 'canonical' ? second.snapshotHash : '');
  });

  it('同一字段重复落地不产生重复状态行', async () => {
    const db = await setup();
    const provider = providerOf([
      output('ch_1', {
        fact_updates: [{ entity_id: 'ent_zhang', dim: 'state', field: 'realm', value: '筑基', reason: 'a' }],
      }),
      output('ch_1', {
        fact_updates: [{ entity_id: 'ent_zhang', dim: 'state', field: 'realm', value: '筑基', reason: 'b' }],
      }),
    ]);

    const first = await runChapterPipeline({ ...base, db, chapterId: 'ch_1', provider });
    expect(first.status).toBe('canonical');
    const second = await runChapterPipeline({ ...base, db, chapterId: 'ch_1', provider });
    expect(second.status).toBe('canonical');

    const states = await db
      .select()
      .from(entityStates)
      .where(eq(entityStates.entityId, 'ent_zhang'));
    expect(states).toHaveLength(1);
    expect(JSON.parse(states[0].valueJson)).toBe('筑基');

    const sets = await db.select().from(changeSets);
    expect(sets).toHaveLength(2);
    expect(sets.every((row) => row.appliedOpsJson !== null)).toBe(true);
  });

  it('按 upto 只重建指定范围内的章节', async () => {
    const db = await setup();
    const provider = providerOf([
      output('ch_1', {
        fact_updates: [{ entity_id: 'ent_zhang', dim: 'state', field: 'realm', value: '筑基', reason: 'a' }],
      }),
      output('ch_2', {
        fact_updates: [{ entity_id: 'ent_zhang', dim: 'state', field: 'realm', value: '金丹', reason: 'b' }],
      }),
    ]);
    await runChapterPipeline({ ...base, db, chapterId: 'ch_1', provider });
    await runChapterPipeline({ ...base, db, chapterId: 'ch_2', provider });

    const rebuilt = await rebuildSnapshots(db, 'w_1', { upto: 1 });
    expect(rebuilt.rebuilt.map((row) => row.idx)).toEqual([1]);
  });
});