import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { entities, entityStates } from '@/db/schema';
import { defineTool } from '../registry';

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * 角色/势力/道具的档案与当前状态。状态取每个 (dim, field) 的最新一条，
 * 再附最近若干条原始记录，便于规划器判断变化趋势。
 */
export const readEntityTool = defineTool({
  name: 'read_entity',
  description:
    '按 entity_id 或名称读取实体档案与最新状态（欲望、恐惧、位置、关系等）。名称重复时返回 is_canonical 的那条。',
  inputSchema: z.object({
    entity_id: z.string().optional(),
    name: z.string().optional(),
    history_limit: z.number().int().min(1).max(50).optional(),
  }),
  isWrite: false,
  defaultPolicy: 'allow',
  async execute(input, ctx) {
    if (!input.entity_id && !input.name) {
      throw new Error('entity_id 与 name 至少提供一个');
    }

    const rows = input.entity_id
      ? await ctx.db
          .select()
          .from(entities)
          .where(and(eq(entities.workId, ctx.workId), eq(entities.id, input.entity_id)))
          .limit(1)
      : await ctx.db
          .select()
          .from(entities)
          .where(and(eq(entities.workId, ctx.workId), eq(entities.name, input.name as string)))
          .orderBy(desc(entities.isCanonical))
          .limit(1);

    const entity = rows[0];
    if (!entity) throw new Error(`实体不存在: ${input.entity_id ?? input.name}`);

    const stateRows = await ctx.db
      .select()
      .from(entityStates)
      .where(eq(entityStates.entityId, entity.id))
      .orderBy(desc(entityStates.chapterIdx), desc(entityStates.updatedAt))
      .limit(input.history_limit ?? 20);

    const latest = new Map<string, { dim: string; field: string; value: unknown; chapter_idx: number }>();
    for (const row of stateRows) {
      const key = `${row.dim}:${row.field}`;
      if (latest.has(key)) continue;
      latest.set(key, {
        dim: row.dim,
        field: row.field,
        value: parseJson<unknown>(row.valueJson, row.valueJson),
        chapter_idx: row.chapterIdx,
      });
    }

    return {
      id: entity.id,
      kind: entity.kind,
      name: entity.name,
      aliases: parseJson<string[]>(entity.aliasesJson, []),
      profile: parseJson<Record<string, unknown>>(entity.profileJson, {}),
      status: entity.status,
      first_chapter_idx: entity.firstChapterIdx,
      states: [...latest.values()],
      history: stateRows.map((row) => ({
        dim: row.dim,
        field: row.field,
        value: parseJson<unknown>(row.valueJson, row.valueJson),
        chapter_idx: row.chapterIdx,
        updated_by: row.updatedBy,
      })),
    };
  },
});