import { z } from 'zod';
import { defineTool } from '../registry';
import {
  loadReferenceRules,
  type ReferenceDimension,
} from '@/domain/references/analysis';

export const readReferenceRulesTool = defineTool({
  name: 'read_reference_rules',
  description: '读取已启用的参考写法与原文短证据；只可借鉴方法，不得复制来源人物和具体情节。',
  inputSchema: z.object({
    dimensions: z
      .array(z.enum(['plot', 'narrative', 'dialogue', 'character', 'pacing']))
      .optional(),
    limit: z.number().int().min(1).max(20).optional(),
  }),
  isWrite: false,
  defaultPolicy: 'allow',
  async execute(input, ctx) {
    const dimensions = (input.dimensions?.length
      ? input.dimensions
      : ['plot', 'narrative', 'dialogue', 'character', 'pacing']) as ReferenceDimension[];
    return {
      rules: await loadReferenceRules(ctx.db, ctx.workId, dimensions, input.limit ?? 10),
    };
  },
});
