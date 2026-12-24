import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { chapters } from '@/db/schema';
import { loadDigestChain } from '@/domain/services/digest';
import { defineTool } from '../registry';

export const readDigestChainTool = defineTool({
  name: 'read_digest_chain',
  description:
    '读取最近几章的章摘要。摘要由每章落地的 CHANGES 拼装，不含模型回忆，用于跨卷回忆与伏笔检查。',
  inputSchema: z.object({
    limit: z.number().int().min(1).max(10).optional().describe('读取最近多少章，默认 3'),
    as_of: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe('指定截止章节序号；省略则取当前章之前'),
  }),
  isWrite: false,
  defaultPolicy: 'allow',
  async execute(input, ctx) {
    let chapterIdx = input.as_of;
    if (chapterIdx === undefined) {
      if (!ctx.chapterId) throw new Error('缺少当前章节上下文');
      const current = await ctx.db
        .select({ idx: chapters.idx })
        .from(chapters)
        .where(eq(chapters.id, ctx.chapterId))
        .limit(1);
      chapterIdx = current[0]?.idx;
      if (chapterIdx === undefined) throw new Error(`章节不存在: ${ctx.chapterId}`);
    }

    const digests = await loadDigestChain(ctx.db, ctx.workId, chapterIdx, input.limit ?? 3);
    return { as_of: chapterIdx, digests };
  },
});