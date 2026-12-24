import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { newId } from '@/db/ids';
import { chapters, foreshadows } from '@/db/schema';
import { defineTool } from '../registry';

export const setForeshadowTool = defineTool({
  name: 'set_foreshadow',
  description: '登记伏笔动作：setup 埋设、payoff 回收、drop 放弃。payoff 前必须已埋设。',
  inputSchema: z.object({
    code: z.string().min(1).max(64),
    action: z.enum(['setup', 'payoff', 'drop']),
    tier: z.number().int().min(1).max(3).optional(),
    note: z.string().max(300).optional(),
  }),
  isWrite: true,
  defaultPolicy: 'ask',
  async execute(input, ctx) {
    if (!ctx.chapterId) throw new Error('缺少当前章节上下文');
    const chapterRows = await ctx.db
      .select({ idx: chapters.idx })
      .from(chapters)
      .where(eq(chapters.id, ctx.chapterId))
      .limit(1);
    const chapterIdx = chapterRows[0]?.idx ?? 0;

    const existing = await ctx.db
      .select({ status: foreshadows.status })
      .from(foreshadows)
      .where(and(eq(foreshadows.workId, ctx.workId), eq(foreshadows.code, input.code)))
      .limit(1);
    const before = existing[0]?.status ?? null;

    if (input.action === 'setup') {
      await ctx.db
        .insert(foreshadows)
        .values({
          id: newId('fs'),
          workId: ctx.workId,
          code: input.code,
          tier: input.tier ?? 2,
          setupChapterIdx: chapterIdx,
          status: 'open',
          note: input.note ?? null,
        })
        .onConflictDoUpdate({
          target: [foreshadows.workId, foreshadows.code],
          set: { status: 'open', tier: input.tier ?? 2, note: input.note ?? null },
        });
      return { code: input.code, before, after: 'open' };
    }

    if (!before) throw new Error(`伏笔 ${input.code} 尚未埋设，无法 ${input.action}`);

    const after = input.action === 'payoff' ? 'paid' : 'dropped';
    await ctx.db
      .update(foreshadows)
      .set({
        status: after,
        payoffChapterIdx: input.action === 'payoff' ? chapterIdx : null,
      })
      .where(and(eq(foreshadows.workId, ctx.workId), eq(foreshadows.code, input.code)));

    return { code: input.code, before, after };
  },
});