import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Provider } from '../src/agent/providers/types';
import type { AppDb } from '../src/db/client';
import { chapterBlueprints, chapters, entities, volumes, works } from '../src/db/schema';
import { countQueuedJobs, processQueue } from '../src/domain/gates/qaQueue';
import { runChapterPipeline } from '../src/domain/pipeline/chapterPipeline';
import { loadLatestSnapshot } from '../src/domain/services/snapshot';
import { RULEBOOK } from '../src/domain/rules/rulebook';
import { createTestDb } from './helpers/testDb';

const CLEAN = '张三踏进渡口，雨还没停。他摸了摸袖中的玉佩。'.repeat(20);
const DIRTY = '他缓缓抬头，眼中闪过一丝寒意。'.repeat(18);

function output(chapterId: string, content: string): string {
  return `${content}\n---CHANGES---\n${JSON.stringify({
    chapter_id: chapterId,
    fact_updates: [],
    foreshadow_actions: [],
    new_entities: [],
    conflict_updates: [],
    time_advance: {},
  })}`;
}

function providerOf(content: string, chapterId: string): Provider {
  return {
    kind: 'compatible',
    async *stream() {
      yield { type: 'text', delta: output(chapterId, content) };
      yield { type: 'done', finishReason: 'stop' };
    },
  };
}

async function setup(): Promise<AppDb> {
  const { db } = await createTestDb();
  await db.insert(works).values({ id: 'w_1', title: '测试书', targetWordsPerChapter: 300, createdAt: 1, updatedAt: 1 });
  await db.insert(volumes).values({ id: 'v_1', workId: 'w_1', idx: 1 });
  for (const idx of [1, 2, 3]) {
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
      mustAppearJson: '[]',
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
  deferHeavy: true,
  now: () => 1000,
};

describe('两级落地', () => {
  it('pending_qa 不进快照，队列通过后升级为 canonical', async () => {
    const db = await setup();
    const outcome = await runChapterPipeline({
      ...base,
      db,
      chapterId: 'ch_1',
      provider: providerOf(CLEAN, 'ch_1'),
    });
    expect(outcome.status).toBe('pending_qa');

    const pending = (await db.select().from(chapters).where(eq(chapters.id, 'ch_1')))[0];
    expect(pending.status).toBe('pending_qa');

    const beforeQueue = await loadLatestSnapshot(db, 'w_1');
    expect(beforeQueue.asOf).toBe(0);

    const result = await processQueue(db, { workId: 'w_1', rulebook: RULEBOOK });
    expect(result).toMatchObject({ processed: 1, passed: 1, failed: 0 });

    const after = (await db.select().from(chapters).where(eq(chapters.id, 'ch_1')))[0];
    expect(after.status).toBe('canonical');

    const afterQueue = await loadLatestSnapshot(db, 'w_1');
    expect(afterQueue.asOf).toBe(1);
  });

  it('countQueuedJobs 反映待处理数量', async () => {
    const db = await setup();
    await runChapterPipeline({
      ...base,
      db,
      chapterId: 'ch_1',
      provider: providerOf(CLEAN, 'ch_1'),
    });

    expect(await countQueuedJobs(db, 'w_1')).toBe(1);
    await processQueue(db, { workId: 'w_1', rulebook: RULEBOOK });
    expect(await countQueuedJobs(db, 'w_1')).toBe(0);
  });

  it('重量门禁失败：降级 blocked，仍不进快照', async () => {
    const db = await setup();
    await runChapterPipeline({
      ...base,
      db,
      chapterId: 'ch_1',
      provider: providerOf(DIRTY, 'ch_1'),
    });

    const result = await processQueue(db, { workId: 'w_1', rulebook: RULEBOOK });
    expect(result.failed).toBe(1);

    const blocked = (await db.select().from(chapters).where(eq(chapters.id, 'ch_1')))[0];
    expect(blocked.status).toBe('pending_qa_blocked');

    expect((await loadLatestSnapshot(db, 'w_1')).asOf).toBe(0);
  });

  it('连续三章失败触发熔断', async () => {
    const db = await setup();
    for (const idx of [1, 2, 3]) {
      await runChapterPipeline({
        ...base,
        db,
        chapterId: `ch_${idx}`,
        provider: providerOf(DIRTY, `ch_${idx}`),
      });
      // 顺序门禁要求前一章已落地，这里模拟“落地后仍被重量门禁判死”
      await db.update(chapters).set({ status: 'canonical' }).where(eq(chapters.id, `ch_${idx}`));
    }

    const result = await processQueue(db, { workId: 'w_1', rulebook: RULEBOOK });
    expect(result.processed).toBe(3);
    expect(result.failed).toBe(3);
    expect(result.circuitOpen).toBe(true);
  });
});