import { describe, expect, it } from 'vitest';
import type { Provider } from '@/agent/providers/types';
import type { AppDb } from '@/db/client';
import { chapterBlueprints, chapters, entities, works } from '@/db/schema';
import { runChapterPipeline } from '@/domain/pipeline/chapterPipeline';
import type { Changes } from '@/domain/protocol/changes';
import { createTestDb } from './helpers/testDb';

const BODY = [
  '沈舟踏进渡口时，雨正下得急。',
  '他把船绳在桩上绕了三圈，指节发白。',
  '江面浮着碎灯，像谁打翻了一盏旧事。',
  '父亲留下的桨靠在墙角，木纹里嵌着黑泥。',
  '岸上茶棚还亮着灯，老板探出头来招呼。',
].join('');

function changesFor(): Changes {
  return {
    chapter_id: 'c_mt',
    fact_updates: [],
    foreshadow_actions: [],
    new_entities: [],
    conflict_updates: [],
    time_advance: {},
  };
}

/** 记录 writer 请求的 maxTokens，返回一段够过门禁的正文。 */
function recordingProvider(sink: { maxTokens?: number }): Provider {
  return {
    kind: 'compatible',
    async *stream(request) {
      sink.maxTokens = request.maxTokens;
      yield { type: 'text' as const, delta: `${BODY.repeat(20)}\n---CHANGES---\n${JSON.stringify(changesFor())}` };
      yield { type: 'done' as const, finishReason: 'stop' as const };
    },
  };
}

async function setup(targetWords: number): Promise<AppDb> {
  const { db } = await createTestDb();
  await db.insert(works).values({
    id: 'w_mt',
    title: '上限',
    hardRulesJson: '[]',
    targetWordsPerChapter: targetWords,
    createdAt: 1,
    updatedAt: 1,
  });
  await db.insert(chapters).values({ id: 'c_mt', workId: 'w_mt', idx: 1, status: 'planned' });
  await db.insert(chapterBlueprints).values({
    id: 'bp_mt',
    chapterId: 'c_mt',
    version: 1,
    goal: '推进',
    sceneBeatsJson: JSON.stringify(['渡口遇袭']),
    targetWords,
    isActive: 1,
    createdAt: 1,
  });
  await db.insert(entities).values({ id: 'ent_mt', workId: 'w_mt', kind: 'character', name: '沈舟' });
  return db;
}

describe('writer 输出上限', () => {
  it('3000 字目标会拿到远高于 4096 的预算', async () => {
    const db = await setup(3000);
    const sink: { maxTokens?: number } = {};
    await runChapterPipeline({
      db,
      workId: 'w_mt',
      chapterId: 'c_mt',
      provider: recordingProvider(sink),
      providerConfig: { apiKey: 'test' },
      model: 'test',
      ask: async () => true,
      maxAttempts: 1,
      maxOutputTokens: 1_048_576,
      now: () => 1_000,
    });
    expect(sink.maxTokens).toBe(3000 * 1.6 + 2048);
  });

  it('配置上限更小时以配置为准', async () => {
    const db = await setup(3000);
    const sink: { maxTokens?: number } = {};
    await runChapterPipeline({
      db,
      workId: 'w_mt',
      chapterId: 'c_mt',
      provider: recordingProvider(sink),
      providerConfig: { apiKey: 'test' },
      model: 'test',
      ask: async () => true,
      maxAttempts: 1,
      maxOutputTokens: 4_000,
      now: () => 1_000,
    });
    expect(sink.maxTokens).toBe(4_000);
  });

  it('1000 字目标按需计算', async () => {
    const db = await setup(1000);
    const sink: { maxTokens?: number } = {};
    await runChapterPipeline({
      db,
      workId: 'w_mt',
      chapterId: 'c_mt',
      provider: recordingProvider(sink),
      providerConfig: { apiKey: 'test' },
      model: 'test',
      ask: async () => true,
      maxAttempts: 1,
      maxOutputTokens: 1_048_576,
      now: () => 1_000,
    });
    expect(sink.maxTokens).toBe(1000 * 1.6 + 2048);
  });
});