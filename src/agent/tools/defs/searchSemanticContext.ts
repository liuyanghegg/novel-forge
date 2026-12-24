import { z } from 'zod';
import { defineTool } from '../registry';
import { searchSemanticChunks } from '@/domain/retrieval/semanticIndex';

export const searchSemanticContextTool = defineTool({
  name: 'search_semantic_context',
  description: '按语义检索历史正文、摘要和已采用计划。返回的是核对线索，不是事实证明。',
  inputSchema: z.object({
    query: z.string().min(1).max(200),
    maxChapterIdx: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).max(10).optional(),
  }),
  isWrite: false,
  defaultPolicy: 'allow',
  async execute(input, ctx) {
    return searchSemanticChunks(ctx.db, {
      workId: ctx.workId,
      query: input.query,
      scope: 'story',
      maxChapterIdx: input.maxChapterIdx,
      limit: input.limit ?? 5,
      minScore: 0.2,
      embedding: { timeoutMs: 1500 },
    });
  },
});
