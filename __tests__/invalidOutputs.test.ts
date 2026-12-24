import { describe, expect, it } from 'vitest';
import type { Provider } from '@/agent/providers/types';
import type { AppDb } from '@/db/client';
import { chapterBlueprints, chapters, entities, works } from '@/db/schema';
import { runChapterPipeline, type PipelineOutcome } from '@/domain/pipeline/chapterPipeline';
import { createTestDb } from './helpers/testDb';

const BODY = '沈舟踏进渡口时，雨正下得急。他把船绳在桩上绕了三圈，指节发白。'.repeat(6);

function providerOf(raw: string): Provider {
  return {
    kind: 'compatible',
    async *stream() {
      yield { type: 'text' as const, delta: raw };
      yield { type: 'done' as const, finishReason: 'stop' as const };
    },
  };
}

async function setup(): Promise<AppDb> {
  const { db } = await createTestDb();
  await db.insert(works).values({
    id: 'w_bad',
    title: '非法输出',
    hardRulesJson: '[]',
    targetWordsPerChapter: 300,
    createdAt: 1,
    updatedAt: 1,
  });
  await db.insert(chapters).values({ id: 'c_bad', workId: 'w_bad', idx: 1, status: 'planned' });
  await db.insert(chapterBlueprints).values({
    id: 'bp_bad',
    chapterId: 'c_bad',
    version: 1,
    goal: '推进',
    sceneBeatsJson: JSON.stringify(['渡口遇袭']),
    targetWords: 300,
    isActive: 1,
    createdAt: 1,
  });
  await db.insert(entities).values({ id: 'ent_bad', workId: 'w_bad', kind: 'character', name: '沈舟' });
  return db;
}

async function run(raw: string) {
  const db = await setup();
  return runChapterPipeline({
    db,
    workId: 'w_bad',
    chapterId: 'c_bad',
    provider: providerOf(raw),
    providerConfig: { apiKey: 'test' },
    model: 'scripted',
    ask: async () => true,
    maxAttempts: 1,
    now: () => 1_000,
  });
}

function codes(outcome: PipelineOutcome): string[] {
  if (outcome.status !== 'rejected') return [];
  return outcome.failures.map((item) => item.code);
}

describe('非法输出拦截层', () => {
  it('残缺 JSON：解析失败 → G002/G003（变更声明不可落地）', async () => {
    const outcome = await run(`${BODY}\n---CHANGES---\n{"chapter_id":"c_bad","fact_upda`);
    const list = codes(outcome as never);
    expect(list.some((code) => code === 'G002' || code === 'G003')).toBe(true);
  });

  it('chapter_id 不匹配 → G004', async () => {
    const changes = {
      chapter_id: 'c_other',
      fact_updates: [],
      foreshadow_actions: [],
      new_entities: [],
      conflict_updates: [],
      time_advance: {},
    };
    const outcome = await run(`${BODY}\n---CHANGES---\n${JSON.stringify(changes)}`);
    expect(codes(outcome as never)).toContain('G004');
  });

  it('正文为空（只给变更声明）→ G008 或 G003', async () => {
    const changes = {
      chapter_id: 'c_bad',
      fact_updates: [],
      foreshadow_actions: [],
      new_entities: [],
      conflict_updates: [],
      time_advance: {},
    };
    const outcome = await run(`已完成。\n---CHANGES---\n${JSON.stringify(changes)}`);
    const list = codes(outcome as never);
    expect(list.some((code) => code === 'G008' || code === 'G003' || code === 'G006')).toBe(true);
  });
});