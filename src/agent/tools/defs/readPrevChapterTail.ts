import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { chapterRevisions, chapters } from '@/db/schema';
import { tailByChars } from '@/lib/text';
import { defineTool } from '../registry';

export const readPrevChapterTailTool = defineTool({
  name: 'read_prev_chapter_tail',
  description: '读取上一章已落地正文的结尾片段，用于衔接语气与场景，不要复述其中的情节。',
  inputSchema: z.object({
    chars: z.number().int().min(100).max(3000).optional().describe('取末尾多少字符，默认 800'),
  }),
  isWrite: false,
  defaultPolicy: 'allow',
  async execute(input, ctx) {
    if (!ctx.chapterId) throw new Error('缺少当前章节上下文');
    const current = await ctx.db
      .select({ idx: chapters.idx })
      .from(chapters)
      .where(eq(chapters.id, ctx.chapterId))
      .limit(1);

    const currentIdx = current[0]?.idx;
    if (currentIdx === undefined) throw new Error(`章节不存在: ${ctx.chapterId}`);
    if (currentIdx <= 1) return { text: '', chapter_idx: null };

    const prevRows = await ctx.db
      .select({ id: chapters.id, idx: chapters.idx, revisionId: chapters.canonicalRevisionId })
      .from(chapters)
      .where(and(eq(chapters.workId, ctx.workId), eq(chapters.idx, currentIdx - 1)))
      .limit(1);

    const prev = prevRows[0];
    if (!prev) return { text: '', chapter_idx: null };

    const revisionRows = await ctx.db
      .select({ content: chapterRevisions.content })
      .from(chapterRevisions)
      .where(
        prev.revisionId
          ? eq(chapterRevisions.id, prev.revisionId)
          : eq(chapterRevisions.chapterId, prev.id)
      )
      .orderBy(desc(chapterRevisions.version))
      .limit(1);

    const content = revisionRows[0]?.content ?? '';
    return {
      text: tailByChars(content, input.chars ?? 800),
      chapter_idx: prev.idx,
    };
  },
});