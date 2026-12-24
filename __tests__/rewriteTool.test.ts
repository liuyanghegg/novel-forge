import { describe, expect, it } from 'vitest';
import { rewriteChapterTool } from '@/agent/tools/defs/rewriteChapter';
import type { ToolContext } from '@/agent/tools/registry';

const baseCtx = {
  db: {} as never,
  workId: 'w_1',
  role: 'assistant' as const,
  now: Date.now,
};

describe('rewrite_chapter 工具', () => {
  it('没有注入执行器时报错，而不是静默失败', async () => {
    await expect(
      rewriteChapterTool.execute({ chapter_idx: 3, reason: '用户要求重写' }, baseCtx as ToolContext)
    ).rejects.toThrow();
  });

  it('有执行器时把参数转交并返回结果', async () => {
    const calls: unknown[] = [];
    const ctx: ToolContext = {
      ...baseCtx,
      rewriteChapter: async (input) => {
        calls.push(input);
        return { chapterId: 'ch_3', idx: 3, status: 'canonical', words: 1200 };
      },
    };
    const result = await rewriteChapterTool.execute(
      { chapter_idx: 3, reason: '用户要求重写', replan_blueprint: true },
      ctx
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ chapterIdx: 3, replanBlueprint: true });
    expect(result.words).toBe(1200);
  });
});