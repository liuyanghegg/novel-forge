import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { entities } from '@/db/schema';
import { defineTool } from '../registry';

const ProfileFields = {
  desire: z.string().max(200).optional(),
  fear: z.string().max(200).optional(),
  voice: z.string().max(200).optional(),
  appearance: z.string().max(300).optional(),
};

function parseProfile(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * 对话里修改人物档案。空字符串表示删除该字段；
 * 只改传入的字段，其余保留，避免把用户之前填的设定冲掉。
 */
export const updateEntityProfileTool = defineTool({
  name: 'update_entity_profile',
  description:
    '修改角色/势力的档案字段（欲望、恐惧、口吻、外貌）。只改传入的字段；传空字符串表示删除该字段。',
  inputSchema: z.object({
    entity_id: z.string().min(1),
    ...ProfileFields,
  }),
  isWrite: true,
  defaultPolicy: 'ask',
  async execute(input, ctx) {
    const rows = await ctx.db
      .select({ id: entities.id, name: entities.name, profileJson: entities.profileJson })
      .from(entities)
      .where(and(eq(entities.workId, ctx.workId), eq(entities.id, input.entity_id)))
      .limit(1);
    const entity = rows[0];
    if (!entity) throw new Error(`实体不存在: ${input.entity_id}`);

    const next = parseProfile(entity.profileJson);
    const changed: string[] = [];
    for (const key of ['desire', 'fear', 'voice', 'appearance'] as const) {
      const value = input[key];
      if (value === undefined) continue;
      if (value.trim()) {
        next[key] = value.trim();
        changed.push(key);
      } else if (key in next) {
        delete next[key];
        changed.push(key);
      }
    }

    if (changed.length === 0) {
      return { entity_id: entity.id, name: entity.name, changed: [], note: '没有需要修改的字段' };
    }

    await ctx.db
      .update(entities)
      .set({ profileJson: JSON.stringify(next) })
      .where(eq(entities.id, entity.id));

    return { entity_id: entity.id, name: entity.name, changed, profile: next };
  },
});