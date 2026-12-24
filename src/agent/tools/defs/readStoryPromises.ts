import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { storyPromises } from '@/db/schema';
import { defineTool } from '../registry';

export const readStoryPromisesTool = defineTool({
  name: 'read_story_promises',
  description: '读取本书的主线、终局、人物弧线、秘密和伏笔承诺，以及兑现状态与正文证据。',
  inputSchema: z.object({
    status: z.enum(['open', 'fulfilled', 'open_ended', 'dropped', 'all']).optional(),
  }),
  isWrite: false,
  defaultPolicy: 'allow',
  async execute(input, ctx) {
    const rows = await ctx.db
      .select()
      .from(storyPromises)
      .where(eq(storyPromises.workId, ctx.workId));
    const filtered =
      input.status && input.status !== 'all'
        ? rows.filter((row) => row.status === input.status)
        : rows;
    return {
      total: filtered.length,
      promises: filtered.map((row) => ({
        id: row.id,
        kind: row.kind,
        title: row.title,
        description: row.description,
        targetChapter: row.targetChapter,
        status: row.status,
        evidence: row.evidenceJson ? JSON.parse(row.evidenceJson) : [],
      })),
    };
  },
});
