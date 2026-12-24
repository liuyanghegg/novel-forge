import { z } from 'zod';
import { defineTool } from '../registry';

/**
 * 助手主动重写正文：由会话页注入执行器。
 * 用户说“重写第 3 章”时，助手直接调用，不需要用户去写作台手动操作。
 */
export const rewriteChapterTool = defineTool({
  name: 'rewrite_chapter',
  description:
    '重写某一章正文。可选先重规划蓝图，再跑完整流水线（规划→起草→门禁→落地）并重建事实快照。用户要求重写某章时直接调用，不要让用户手动。',
  inputSchema: z.object({
    chapter_idx: z.number().int().min(1).max(5000).optional(),
    chapter_id: z.string().optional(),
    replan_blueprint: z.boolean().optional(),
    reason: z.string().min(1).max(200),
  }),
  isWrite: true,
  defaultPolicy: 'ask',
  async execute(input, ctx) {
    if (!ctx.rewriteChapter) {
      throw new Error('当前会话没有启用重写执行器，请在作品页对话中使用');
    }
    return ctx.rewriteChapter({
      chapterIdx: input.chapter_idx,
      chapterId: input.chapter_id,
      replanBlueprint: input.replan_blueprint,
    });
  },
});