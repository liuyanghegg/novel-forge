import { describe, expect, it } from 'vitest';
import type { ChatRequest, Provider } from '@/agent/providers/types';
import { registerCoreTools } from '@/agent/tools/defs';
import { runChapterPipeline } from '@/domain/pipeline/chapterPipeline';
import { getActiveProvider, saveActiveProvider } from '@/db/repos/providers';
import { chapterBlueprints, chapters, entities, works } from '@/db/schema';
import { createTestDb } from './helpers/testDb';

const BODY = '张三踏进渡口，雨还没停。他摸了摸袖中的玉佩，裂纹比昨日更长。'.repeat(14);

function capturingProvider(): { provider: Provider; seen: ChatRequest[] } {
  const seen: ChatRequest[] = [];
  return {
    seen,
    provider: {
      kind: 'compatible',
      async *stream(request) {
        seen.push(request);
        const chapterId = /chapter_id: (\S+)/.exec(request.system ?? '')?.[1] ?? 'ch_1';
        yield {
          type: 'text' as const,
          delta: `${BODY}\n---CHANGES---\n${JSON.stringify({
            chapter_id: chapterId,
            fact_updates: [],
            foreshadow_actions: [],
            new_entities: [],
            conflict_updates: [],
            time_advance: {},
          })}`,
        };
        yield { type: 'done' as const, finishReason: 'stop' as const };
      },
    },
  };
}

async function setup() {
  registerCoreTools();
  const { db } = await createTestDb();
  await db.insert(works).values({
    id: 'w_1',
    title: '测试书',
    targetWordsPerChapter: 400,
    createdAt: 1,
    updatedAt: 1,
  });
  await db.insert(chapters).values({ id: 'ch_1', workId: 'w_1', idx: 1, title: '第1章' });
  await db.insert(chapterBlueprints).values({
    id: 'bp_1',
    chapterId: 'ch_1',
    version: 1,
    goal: '推进',
    sceneBeatsJson: '[]',
    mustAppearJson: '[]',
    targetWords: 400,
    createdAt: 1,
    isActive: 1,
  });
  await db.insert(entities).values({
    id: 'ent_zhang',
    workId: 'w_1',
    kind: 'character',
    name: '张三',
    isCanonical: 1,
  });
  return db;
}

describe('角色模型路由', () => {
  it('保存并读回写作模型覆盖', async () => {
    const { db } = await createTestDb();
    await saveActiveProvider(db, {
      name: '测试',
      kind: 'compatible',
      model: 'main-model',
      roleModels: { writer: 'writer-model' },
    });

    const row = await getActiveProvider(db);
    expect(JSON.parse(row?.roleModelsJson ?? '{}')).toEqual({ writer: 'writer-model' });
  });

  it('写手使用覆盖模型，其它角色仍用主模型', async () => {
    const db = await setup();
    const { provider, seen } = capturingProvider();

    const outcome = await runChapterPipeline({
      db,
      workId: 'w_1',
      chapterId: 'ch_1',
      provider,
      providerConfig: { apiKey: 'test' },
      model: 'main-model',
      roleModels: { writer: 'writer-model' },
      ask: async () => true,
      maxAttempts: 1,
      now: () => 1_000,
    });

    expect(outcome.status).toBe('canonical');
    expect(seen[0].model).toBe('writer-model');
  });
});