import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Provider } from '@/agent/providers/types';
import { registerCoreTools } from '@/agent/tools/defs';
import { runPlanner } from '@/domain/pipeline/planner';
import { chapterBlueprints, chapters, works } from '@/db/schema';
import { createTestDb } from './helpers/testDb';

function scriptedProvider(): { provider: Provider; systems: string[] } {
  const systems: string[] = [];
  let call = 0;
  return {
    systems,
    provider: {
      kind: 'compatible',
      async *stream(request) {
        systems.push(request.system ?? '');
        call += 1;
        if (call === 1) {
          yield {
            type: 'tool_call' as const,
            id: 'call_bp',
            name: 'write_blueprint',
            argsRaw: JSON.stringify({
              goal: '张三在渡口接下摆渡的活',
              scene_beats: [{ beat: '雨中到渡口' }, { beat: '接下摆渡活' }, { beat: '夜里听见旧案传闻' }],
              target_words: 1200,
              must_appear: [],
            }),
          };
          yield { type: 'done' as const, finishReason: 'tool_calls' as const };
          return;
        }
        yield { type: 'text' as const, delta: '蓝图已写入' };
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
    title: '渡口纪事',
    genre: '古风',
    premise: '落第书生在渡口讨生活。',
    hardRulesJson: '["没有修真元素"]',
    targetWordsPerChapter: 1200,
    createdAt: 1,
    updatedAt: 1,
  });
  await db.insert(chapters).values({ id: 'ch_1', workId: 'w_1', idx: 1, title: '第1章' });
  return db;
}

describe('runPlanner', () => {
  it('模型调用 write_blueprint 后落库，返回版本号', async () => {
    const db = await setup();
    const { provider, systems } = scriptedProvider();

    const result = await runPlanner({
      db,
      workId: 'w_1',
      chapterId: 'ch_1',
      provider,
      providerConfig: { apiKey: 'test' },
      model: 'scripted',
      ask: async () => true,
    });

    expect(result.note).toBe('ok');
    expect(result.version).toBe(1);
    expect(result.blueprintId).not.toBeNull();

    const rows = await db
      .select()
      .from(chapterBlueprints)
      .where(and(eq(chapterBlueprints.chapterId, 'ch_1'), eq(chapterBlueprints.isActive, 1)));
    expect(rows).toHaveLength(1);
    expect(rows[0].goal).toBe('张三在渡口接下摆渡的活');
    expect(rows[0].targetWords).toBe(1200);
    expect(JSON.parse(rows[0].sceneBeatsJson ?? '[]')).toHaveLength(3);
  });

  it('提示词里带上了作品设定与章节序号', async () => {
    const db = await setup();
    const { provider, systems } = scriptedProvider();

    await runPlanner({
      db,
      workId: 'w_1',
      chapterId: 'ch_1',
      provider,
      providerConfig: { apiKey: 'test' },
      model: 'scripted',
      ask: async () => true,
    });

    expect(systems[0]).toContain('渡口纪事');
    expect(systems[0]).toContain('没有修真元素');
    expect(systems[0]).toContain('章节序号: 1');
  });

  it('模型不产出工具调用时返回 no_blueprint', async () => {
    const db = await setup();
    const provider: Provider = {
      kind: 'compatible',
      async *stream() {
        yield { type: 'text' as const, delta: '我想了想，不写了。' };
        yield { type: 'done' as const, finishReason: 'stop' as const };
      },
    };

    const result = await runPlanner({
      db,
      workId: 'w_1',
      chapterId: 'ch_1',
      provider,
      providerConfig: { apiKey: 'test' },
      model: 'scripted',
      ask: async () => true,
    });

    expect(result.blueprintId).toBeNull();
    expect(result.note).toBe('no_blueprint');
    expect(await db.select().from(chapterBlueprints)).toHaveLength(0);
  });
});