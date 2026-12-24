import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Provider } from '@/agent/providers/types';
import { registerCoreTools } from '@/agent/tools/defs';
import { delegateSubagentTool } from '@/agent/tools/defs/delegateSubagent';
import { runPlanner } from '@/domain/pipeline/planner';
import { chapterBlueprints, chapters, works } from '@/db/schema';
import { createTestDb } from './helpers/testDb';

function delegatingProvider(): Provider {
  let mainCalls = 0;
  return {
    kind: 'compatible',
    async *stream(request) {
      const isSub = (request.system ?? '').includes('# 子任务');
      if (isSub) {
        yield { type: 'text' as const, delta: '子代理结论：旧案是县衙库银失窃。' };
        yield { type: 'done' as const, finishReason: 'stop' as const };
        return;
      }

      mainCalls += 1;
      if (mainCalls === 1) {
        yield {
          type: 'tool_call' as const,
          id: 'call_delegate',
          name: 'delegate_subagent',
          argsRaw: JSON.stringify({ role: 'critic', task: '查一下旧案背景', word_limit: 100 }),
        };
        yield { type: 'done' as const, finishReason: 'tool_calls' as const };
        return;
      }
      if (mainCalls === 2) {
        yield {
          type: 'tool_call' as const,
          id: 'call_bp',
          name: 'write_blueprint',
          argsRaw: JSON.stringify({
            goal: '推进旧案',
            scene_beats: [{ beat: '张三查问旧案' }],
            target_words: 400,
          }),
        };
        yield { type: 'done' as const, finishReason: 'tool_calls' as const };
        return;
      }
      yield { type: 'text' as const, delta: '蓝图已写好' };
      yield { type: 'done' as const, finishReason: 'stop' as const };
    },
  };
}

async function setup() {
  registerCoreTools();
  const { db } = await createTestDb();
  await db.insert(works).values({
    id: 'w_1',
    title: '渡口纪事',
    hardRulesJson: '[]',
    targetWordsPerChapter: 400,
    createdAt: 1,
    updatedAt: 1,
  });
  await db.insert(chapters).values({ id: 'ch_1', workId: 'w_1', idx: 1, title: '第1章' });
  return db;
}

describe('delegate_subagent', () => {
  it('没有运行时注入时直接报错', async () => {
    const db = await setup();
    await expect(
      delegateSubagentTool.execute(
        { role: 'critic', task: '查旧案' },
        { db, workId: 'w_1', chapterId: 'ch_1', role: 'planner', now: () => 1 }
      )
    ).rejects.toThrow(/不支持子代理委派/);
  });

  it('规划器委派后仍能写入蓝图', async () => {
    const db = await setup();

    const result = await runPlanner({
      db,
      workId: 'w_1',
      chapterId: 'ch_1',
      provider: delegatingProvider(),
      providerConfig: { apiKey: 'test' },
      model: 'scripted',
      ask: async () => true,
    });

    expect(result.note).toBe('ok');
    expect(result.blueprintId).not.toBeNull();

    const rows = await db
      .select()
      .from(chapterBlueprints)
      .where(and(eq(chapterBlueprints.chapterId, 'ch_1'), eq(chapterBlueprints.isActive, 1)));
    expect(rows).toHaveLength(1);
    expect(rows[0].goal).toBe('推进旧案');
  });
});