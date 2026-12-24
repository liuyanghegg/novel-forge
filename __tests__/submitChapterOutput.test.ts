import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Provider } from '@/agent/providers/types';
import { registerCoreTools } from '@/agent/tools/defs';
import { runChapterPipeline } from '@/domain/pipeline/chapterPipeline';
import { chapterBlueprints, chapters, entities, entityStates, works } from '@/db/schema';
import { createTestDb } from './helpers/testDb';

const BODY = '张三踏进渡口，雨还没停。他摸了摸袖中的玉佩，裂纹比昨日更长。'.repeat(14);

function toolCallProvider(): Provider {
  let call = 0;
  return {
    kind: 'compatible',
    async *stream() {
      call += 1;
      if (call === 1) {
        yield {
          type: 'tool_call' as const,
          id: 'call_submit',
          name: 'submit_chapter_output',
          argsRaw: JSON.stringify({
            content: BODY,
            changes: {
              chapter_id: 'ch_1',
              fact_updates: [
                {
                  entity_id: 'ent_zhang',
                  dim: 'state',
                  field: 'location',
                  value: '渡口',
                  reason: '正文结尾停在渡口',
                },
              ],
              foreshadow_actions: [],
              new_entities: [],
              conflict_updates: [],
              time_advance: { day: 1 },
            },
          }),
        };
        yield { type: 'done' as const, finishReason: 'tool_calls' as const };
        return;
      }
      yield { type: 'done' as const, finishReason: 'stop' as const };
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
    goal: '推进渡口线',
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

describe('submit_chapter_output 提交路径', () => {
  it('模型只调用工具、不输出文本时，pipeline 仍能落地', async () => {
    const db = await setup();

    const outcome = await runChapterPipeline({
      db,
      workId: 'w_1',
      chapterId: 'ch_1',
      provider: toolCallProvider(),
      providerConfig: { apiKey: 'test' },
      model: 'scripted',
      ask: async () => true,
      maxAttempts: 1,
      now: () => 1_000,
    });

    expect(outcome.status).toBe('canonical');

    const states = await db.select().from(entityStates).where(eq(entityStates.entityId, 'ent_zhang'));
    expect(states.map((row) => row.field)).toContain('location');
    expect(JSON.parse(states[0].valueJson)).toBe('渡口');
  });

  it('首次提交引用未登记实体会被工具现场打回，改对后同一回合落地', async () => {
    const db = await setup();
    let call = 0;
    const provider: Provider = {
      kind: 'compatible',
      async *stream() {
        call += 1;
        if (call > 2) {
          yield { type: 'done' as const, finishReason: 'stop' as const };
          return;
        }
        const entityId = call === 1 ? 'ent_missing' : 'ent_zhang';
        yield {
          type: 'tool_call' as const,
          id: `call_${call}`,
          name: 'submit_chapter_output',
          argsRaw: JSON.stringify({
            content: BODY,
            changes: {
              chapter_id: 'ch_1',
              fact_updates: [
                {
                  entity_id: entityId,
                  dim: 'state',
                  field: 'location',
                  value: '渡口',
                  reason: '正文结尾停在渡口',
                },
              ],
              foreshadow_actions: [],
              new_entities: [],
              conflict_updates: [],
              time_advance: { day: 1 },
            },
          }),
        };
        yield { type: 'done' as const, finishReason: 'tool_calls' as const };
      },
    };

    const outcome = await runChapterPipeline({
      db,
      workId: 'w_1',
      chapterId: 'ch_1',
      provider,
      providerConfig: { apiKey: 'test' },
      model: 'scripted',
      ask: async () => true,
      maxAttempts: 1,
      now: () => 1_000,
    });

    expect(call).toBeGreaterThanOrEqual(2);
    expect(outcome.status).toBe('canonical');
  });
});
