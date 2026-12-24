import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { newId } from '@/db/ids';
import { entities } from '@/db/schema';
import { ENTITY_KINDS } from '@/domain/protocol/changes';
import { defineTool } from '../registry';

export const upsertEntityTool = defineTool({
  name: 'upsert_entity',
  description: '登记一个新实体；同名同类型已存在时复用原 ID，不重复创建。',
  inputSchema: z.object({
    kind: z.enum(ENTITY_KINDS),
    name: z.string().min(1).max(32),
    aliases: z.array(z.string().max(32)).optional(),
    profile: z.record(z.string(), z.unknown()).optional(),
  }),
  isWrite: true,
  defaultPolicy: 'ask',
  async execute(input, ctx) {
    const existing = await ctx.db
      .select({ id: entities.id })
      .from(entities)
      .where(
        and(
          eq(entities.workId, ctx.workId),
          eq(entities.kind, input.kind),
          eq(entities.name, input.name)
        )
      )
      .limit(1);

    if (existing[0]) {
      return { entity_id: existing[0].id, created: false };
    }

    const entityId = newId('ent');
    await ctx.db.insert(entities).values({
      id: entityId,
      workId: ctx.workId,
      kind: input.kind,
      name: input.name,
      aliasesJson: JSON.stringify(input.aliases ?? []),
      profileJson: input.profile ? JSON.stringify(input.profile) : null,
      status: 'active',
      isCanonical: 1,
    });

    return { entity_id: entityId, created: true };
  },
});