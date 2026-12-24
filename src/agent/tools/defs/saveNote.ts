import { z } from 'zod';
import { newId } from '@/db/ids';
import { notes } from '@/db/schema';
import { defineTool } from '../registry';

export const saveNoteTool = defineTool({
  name: 'save_note',
  description: '写一条笔记。level=brief 用于本章摘要，detailed 用于场景细节，structured 用于设定条目。',
  inputSchema: z.object({
    scope: z.enum(['book', 'volume', 'chapter']),
    ref_id: z.string().optional(),
    level: z.enum(['brief', 'detailed', 'structured']),
    content: z.string().min(1).max(2000),
    tags: z.array(z.string().max(16)).optional(),
  }),
  isWrite: true,
  defaultPolicy: 'allow',
  async execute(input, ctx) {
    const noteId = newId('note');
    await ctx.db.insert(notes).values({
      id: noteId,
      workId: ctx.workId,
      scope: input.scope,
      refId: input.ref_id ?? ctx.chapterId ?? null,
      level: input.level,
      content: input.content,
      tagsJson: JSON.stringify(input.tags ?? []),
      chapterIdx: null,
      createdAt: ctx.now(),
    });
    return { note_id: noteId, level: input.level };
  },
});