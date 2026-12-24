import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Provider } from '@/agent/providers/types';
import { registerCoreTools } from '@/agent/tools/defs';
import { chapterBlueprints, chapters, works } from '@/db/schema';
import { autoWriteChapters } from '@/domain/services/autoWrite';
import { RULEBOOK } from '@/domain/rules/rulebook';
import { createTestDb } from './helpers/testDb';

const BODY = '沈舟站在渡口，雨水沿着船桨往下淌。他收起旧信，听见江心传来一声闷响。'.repeat(12);

function provider(counters: { plans: number; chapters: number }): Provider {
  return {
    kind: 'compatible',
    async *stream(request) {
      const tools = request.tools ?? [];
      const chapterId = /chapter_id:\s*(\S+)/.exec(request.system ?? '')?.[1] ?? 'ch_x';
      if (tools.some((tool) => tool.name === 'write_blueprint')) {
        const alreadyCalled = request.messages.some((message) => message.role === 'tool');
        if (alreadyCalled) {
          yield { type: 'text' as const, delta: '蓝图已写入。' };
          yield { type: 'done' as const, finishReason: 'stop' as const };
          return;
        }
        counters.plans += 1;
        const idx = Number(/章节序号:\s*(\d+)/.exec(request.system ?? '')?.[1] ?? 1);
        yield {
          type: 'tool_call' as const,
          id: `call_plan_${idx}_${counters.plans}`,
          name: 'write_blueprint',
          argsRaw: JSON.stringify({
            chapter_idx: idx,
            goal: `第${idx}章：沈舟追查旧信并付出代价`,
            scene_beats: [
              { idx: 1, beat: '沈舟回到渡口核对旧信' },
              { idx: 2, beat: '周岚阻止他进入仓库' },
              { idx: 3, beat: '沈舟用船票换来一次搜查' },
            ],
            must_appear: [],
            forbidden: [],
            target_words: 300,
          }),
        };
        yield { type: 'done' as const, finishReason: 'tool_calls' as const };
        return;
      }
      counters.chapters += 1;
      const changes = {
        chapter_id: chapterId,
        fact_updates: [],
        foreshadow_actions: [],
        new_entities: [],
        conflict_updates: [],
        time_advance: { day: counters.chapters },
      };
      yield {
        type: 'text' as const,
        delta: `${BODY}\n---CHANGES---\n${JSON.stringify(changes)}`,
      };
      yield { type: 'done' as const, finishReason: 'stop' as const };
    },
  };
}

describe('并进模式', () => {
  it('先准备五章蓝图，正文时继续预排后续蓝图', async () => {
    registerCoreTools();
    const { db } = await createTestDb();
    await db.insert(works).values({
      id: 'w_parallel_plan',
      title: '并进蓝图',
      hardRulesJson: '[]',
      targetWordsPerChapter: 300,
      createdAt: 1,
      updatedAt: 1,
    });
    const counters = { plans: 0, chapters: 0 };
    const result = await autoWriteChapters({
      db,
      workId: 'w_parallel_plan',
      count: 2,
      provider: provider(counters),
      providerConfig: { apiKey: 'test' },
      model: 'scripted',
      ask: async () => true,
      rulebook: RULEBOOK,
      planFirst: true,
      parallelPlanning: true,
      planBuffer: 5,
      maxDurationMs: 60_000,
    });
    expect(result.stoppedReason).toBe('done');
    expect(counters.chapters).toBe(2);
    expect(counters.plans).toBeGreaterThanOrEqual(7);
    const rows = await db.select().from(chapters).where(eq(chapters.workId, 'w_parallel_plan'));
    expect(rows.map((row) => row.idx).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const blueprints = await db.select().from(chapterBlueprints);
    expect(blueprints.length).toBeGreaterThanOrEqual(7);
    expect(blueprints.filter((row) => row.version >= 2).length).toBeGreaterThanOrEqual(7);
  });

  it('提前蓝图不会越过作品计划章数', async () => {
    registerCoreTools();
    const { db } = await createTestDb();
    await db.insert(works).values({
      id: 'w_parallel_cap',
      title: '并进蓝图上限',
      hardRulesJson: '[]',
      planChapters: 3,
      targetWordsPerChapter: 300,
      createdAt: 1,
      updatedAt: 1,
    });
    const counters = { plans: 0, chapters: 0 };
    const result = await autoWriteChapters({
      db,
      workId: 'w_parallel_cap',
      count: 2,
      provider: provider(counters),
      providerConfig: { apiKey: 'test' },
      model: 'scripted',
      ask: async () => true,
      rulebook: RULEBOOK,
      planFirst: true,
      parallelPlanning: true,
      planBuffer: 5,
      maxDurationMs: 60_000,
    });
    expect(result.stoppedReason).toBe('done');
    const rows = await db.select().from(chapters).where(eq(chapters.workId, 'w_parallel_cap'));
    expect(rows.map((row) => row.idx).sort((a, b) => a - b)).toEqual([1, 2, 3]);
  });
});
