import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { chapterRevisions, chapters } from '@/db/schema';
import { defineTool } from '../registry';

export const readChapterRevisionTool = defineTool({
  name: 'read_chapter_revision',
  description: '读取指定正文版本；省略 revision_id 时取本章当前版本。返回值包含 AI 味命中数。',
  inputSchema: z.object({
    revision_id: z.string().min(1).optional(),
  }),
  isWrite: false,
  defaultPolicy: 'allow',
  async execute(input, ctx) {
    if (!ctx.chapterId) throw new Error('缺少当前章节上下文');

    let revisionId = input.revision_id;
    if (!revisionId) {
      const rows = await ctx.db
        .select({ current: chapters.currentRevisionId, canonical: chapters.canonicalRevisionId })
        .from(chapters)
        .where(eq(chapters.id, ctx.chapterId))
        .limit(1);
      // 没传 revision_id 时，优先当前草稿版本，其次已落地版本。
      revisionId = rows[0]?.current ?? rows[0]?.canonical ?? undefined;
    }
    if (!revisionId) throw new Error('本章还没有正文版本');

    const rows = await ctx.db
      .select({
        id: chapterRevisions.id,
        version: chapterRevisions.version,
        content: chapterRevisions.content,
        aiFlavorHits: chapterRevisions.aiFlavorHits,
        changesJson: chapterRevisions.changesJson,
      })
      .from(chapterRevisions)
      .where(eq(chapterRevisions.id, revisionId))
      .limit(1);

    const row = rows[0];
    if (!row) throw new Error(`正文版本不存在: ${revisionId}`);

    return {
      revision_id: row.id,
      version: row.version,
      content: row.content,
      ai_flavor_hits: row.aiFlavorHits,
      changes_json: row.changesJson,
    };
  },
});