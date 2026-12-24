import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { foreshadows } from '@/db/schema';
import { defineTool } from '../registry';

/**
 * 伏笔清单。不传 status 时默认只给未回收的，规划器据此决定本章要不要推进。
 */
export const listForeshadowsTool = defineTool({
  name: 'list_foreshadows',
  description:
    '列出伏笔：code、层级、状态（open/paid/dropped）、埋设与回收章节。默认只返回未回收（open）的伏笔。',
  inputSchema: z.object({
    status: z.enum(['open', 'paid', 'dropped', 'all']).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  }),
  isWrite: false,
  defaultPolicy: 'allow',
  async execute(input, ctx) {
    const status = input.status ?? 'open';
    const rows =
      status === 'all'
        ? await ctx.db
            .select()
            .from(foreshadows)
            .where(eq(foreshadows.workId, ctx.workId))
            .orderBy(asc(foreshadows.tier), asc(foreshadows.code))
            .limit(input.limit ?? 50)
        : await ctx.db
            .select()
            .from(foreshadows)
            .where(and(eq(foreshadows.workId, ctx.workId), eq(foreshadows.status, status)))
            .orderBy(asc(foreshadows.tier), asc(foreshadows.code))
            .limit(input.limit ?? 50);

    return {
      status,
      total: rows.length,
      foreshadows: rows.map((row) => ({
        code: row.code,
        tier: row.tier,
        status: row.status,
        setup_chapter_idx: row.setupChapterIdx,
        payoff_chapter_idx: row.payoffChapterIdx,
        note: row.note,
      })),
    };
  },
});