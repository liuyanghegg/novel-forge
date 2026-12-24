import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { chapterBlueprints } from '@/db/schema';
import { defineTool } from '../registry';

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export const readBlueprintTool = defineTool({
  name: 'read_blueprint',
  description: '读取本章生效的蓝图：目标、场景节拍、必须出场实体、视角角色、禁用内容与目标字数。',
  inputSchema: z.object({}),
  isWrite: false,
  defaultPolicy: 'allow',
  async execute(_input, ctx) {
    if (!ctx.chapterId) throw new Error('缺少当前章节上下文');
    const rows = await ctx.db
      .select()
      .from(chapterBlueprints)
      .where(and(eq(chapterBlueprints.chapterId, ctx.chapterId), eq(chapterBlueprints.isActive, 1)))
      .orderBy(desc(chapterBlueprints.version))
      .limit(1);

    const blueprint = rows[0];
    if (!blueprint) throw new Error(`第 ${ctx.chapterId} 章还没有生效的蓝图`);

    return {
      blueprint_id: blueprint.id,
      version: blueprint.version,
      goal: blueprint.goal,
      scene_beats: parseJson<unknown[]>(blueprint.sceneBeatsJson, []),
      must_appear: parseJson<string[]>(blueprint.mustAppearJson, []),
      pov_entity_id: blueprint.povEntityId,
      forbidden: parseJson<string[]>(blueprint.forbiddenJson, []),
      target_words: blueprint.targetWords,
    };
  },
});