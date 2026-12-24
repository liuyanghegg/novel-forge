import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { newId } from '@/db/ids';
import { chapters, entities, entityStates } from '@/db/schema';
import { CHANGE_DIMS } from '@/domain/protocol/changes';
import { defineTool } from '../registry';

const ValueSchema = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);

export const updateFactTool = defineTool({
  name: 'update_fact',
  description: '把一条状态变更写入事实层，按章节追加版本。写入前需确认该实体存在。',
  inputSchema: z.object({
    entity_id: z.string().min(1),
    dim: z.enum(CHANGE_DIMS),
    field: z.string().min(1).max(64),
    value: ValueSchema,
    reason: z.string().min(1).max(300),
  }),
  isWrite: true,
  defaultPolicy: 'ask',
  async execute(input, ctx) {
    if (!ctx.chapterId) throw new Error('缺少当前章节上下文');
    const chapterRows = await ctx.db
      .select({ idx: chapters.idx })
      .from(chapters)
      .where(eq(chapters.id, ctx.chapterId))
      .limit(1);
    const chapterIdx = chapterRows[0]?.idx;
    if (chapterIdx === undefined) throw new Error('章节不存在');

    // description 承诺「写入前确认实体存在」，这里补上：避免写入指向不存在实体的孤儿状态。
    const entityRows = await ctx.db
      .select({ id: entities.id })
      .from(entities)
      .where(and(eq(entities.id, input.entity_id), eq(entities.workId, ctx.workId)))
      .limit(1);
    if (!entityRows[0]) throw new Error(`实体不存在或不属于当前作品: ${input.entity_id}`);

    const valueJson = JSON.stringify(input.value);
    await ctx.db
      .insert(entityStates)
      .values({
        id: newId('st'),
        entityId: input.entity_id,
        dim: input.dim,
        field: input.field,
        valueJson,
        chapterIdx,
        updatedAt: ctx.now(),
      })
      .onConflictDoUpdate({
        target: [
          entityStates.entityId,
          entityStates.dim,
          entityStates.field,
          entityStates.chapterIdx,
        ],
        set: { valueJson, updatedAt: ctx.now() },
      });

    const saved = await ctx.db
      .select({ id: entityStates.id })
      .from(entityStates)
      .where(
        and(
          eq(entityStates.entityId, input.entity_id),
          eq(entityStates.dim, input.dim),
          eq(entityStates.field, input.field),
          eq(entityStates.chapterIdx, chapterIdx)
        )
      )
      .limit(1);

    return { state_id: saved[0]?.id ?? null, chapter_idx: chapterIdx, field: input.field };
  },
});