import { z } from 'zod';
import { loadLatestSnapshot, loadSnapshotAt } from '@/domain/services/snapshot';
import { defineTool } from '../registry';

export const readFactSnapshotTool = defineTool({
  name: 'read_fact_snapshot',
  description:
    '读取截止上一章落地后的事实快照（角色状态/欲望/恐惧、伏笔、冲突、时间线、物品、实体注册表）。正文与 CHANGES 只能依据这里返回的值，不得凭记忆。',
  inputSchema: z.object({
    as_of: z.number().int().min(0).optional().describe('指定章节序号；省略则取最近已落地章节'),
  }),
  isWrite: false,
  defaultPolicy: 'allow',
  async execute(input, ctx) {
    const loaded =
      input.as_of === undefined
        ? await loadLatestSnapshot(ctx.db, ctx.workId)
        : await loadSnapshotAt(ctx.db, ctx.workId, input.as_of);
    return {
      as_of: loaded.asOf,
      found: loaded.found,
      snapshot: loaded.payload,
    };
  },
});