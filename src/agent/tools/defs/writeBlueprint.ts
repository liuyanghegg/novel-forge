import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { newId } from '@/db/ids';
import { chapterBlueprints, chapters, entities } from '@/db/schema';
import { findExistingEntityMatch } from '@/domain/services/entityResolution';
import { defineTool } from '../registry';

function parseAliases(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value) ? value.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

/**
 * 规划者唯一写入口。每次写入都是新版本，旧版本置 is_active=0，
 * 保证 read_blueprint 永远拿到最新一条且可回溯。
 */
export const writeBlueprintTool = defineTool({
  name: 'write_blueprint',
  description:
    '写入本章蓝图：目标、3-6 个场景节拍、本章出场的人物/地点/组织及其变化（entity_plan）、必须出场实体、视角角色、禁用内容与目标字数。每次调用生成新版本。',
  inputSchema: z.object({
    /** 目标章节序号；不给则用当前会话章节。章节尚不存在时自动建 planned 章节。 */
    chapter_idx: z.number().int().min(1).max(5000).optional(),
    goal: z.string().min(1).max(300),
    scene_beats: z
      .array(
        z.object({
          idx: z.number().int().min(1).max(20).optional(),
          beat: z.string().min(1).max(200),
        })
      )
      .min(1)
      .max(8),
    entity_plan: z
      .array(
        z.object({
          name: z.string().min(1).max(32),
          kind: z
            .enum(['character', 'location', 'faction', 'item', 'secret', 'conflict', 'event', 'oath'])
            .optional(),
          role: z.string().max(60).optional(),
          change: z.string().max(120).optional(),
          /** 人物/地点等首次建档时补充的专业字段，如外貌、性格、欲望、缺陷、说话方式。 */
          profile: z.record(z.string(), z.unknown()).optional(),
        })
      )
      .max(12)
      .optional(),
    must_appear: z.array(z.string()).max(12).optional(),
    forbidden: z.array(z.string()).max(12).optional(),
    pov_entity_id: z.string().optional(),
    target_words: z.number().int().min(100).max(20_000).optional(),
  }),
  isWrite: true,
  defaultPolicy: 'ask',
  async execute(input, ctx) {
    // 全书蓝图可以在第一章写出来之前就规划好：按 chapter_idx 找章节，
    // 找不到就建一个 planned 章节作为蓝图容器（正文仍为空，不影响门禁）。
    const targetIdx = input.chapter_idx;
    let chapterId = ctx.chapterId;

    if (targetIdx !== undefined) {
      const byIdx = await ctx.db
        .select({ id: chapters.id })
        .from(chapters)
        .where(and(eq(chapters.workId, ctx.workId), eq(chapters.idx, targetIdx)))
        .limit(1);
      if (byIdx[0]) {
        chapterId = byIdx[0].id;
      } else {
        const created = newId('ch');
        await ctx.db.insert(chapters).values({
          id: created,
          workId: ctx.workId,
          idx: targetIdx,
          title: null,
          status: 'planned',
          wordCount: 0,
        });
        chapterId = created;
      }
    }

    if (!chapterId) {
      throw new Error(
        '缺少章节上下文：请传 chapter_idx（例如 1）指定要写蓝图的是第几章；章节不存在时会自动创建。'
      );
    }

    const chapterRows = await ctx.db
      .select({ id: chapters.id })
      .from(chapters)
      .where(and(eq(chapters.id, chapterId), eq(chapters.workId, ctx.workId)))
      .limit(1);
    if (!chapterRows[0]) throw new Error(`章节不存在或不属于当前作品: ${chapterId}`);

    const referenced = [...new Set([...(input.must_appear ?? []), ...(input.pov_entity_id ? [input.pov_entity_id] : [])])];
    const entityRows = await ctx.db
      .select({
        id: entities.id,
        kind: entities.kind,
        name: entities.name,
        aliasesJson: entities.aliasesJson,
        profileJson: entities.profileJson,
      })
      .from(entities)
      .where(eq(entities.workId, ctx.workId));
    const idSet = new Set(entityRows.map((row) => row.id));
    const nameMap = new Map(entityRows.map((row) => [row.name.trim().toLowerCase(), row.id]));
    const matchKnownEntity = (item: { name: string; kind?: string }): string | undefined => {
      const rawName = item.name.trim();
      if (idSet.has(rawName)) return rawName;
      const exact = nameMap.get(rawName.toLowerCase());
      if (exact) return exact;
      return findExistingEntityMatch(entityRows, { kind: item.kind, name: rawName }) ?? undefined;
    };
    const droppedMustAppear: string[] = [];

    // 规划者会在 entity_plan 里首次引入物件/地点/势力。蓝图是前置规划，
    // 这里直接为尚未登记的 entity_plan 项建实体，避免「先建实体才能写蓝图」死锁。
    for (const item of input.entity_plan ?? []) {
      const existingId = matchKnownEntity(item);
      if (existingId) {
        // 已登记实体只补缺的档案字段，不拿规划稿覆盖作者已确认或正文已写出的设定。
        if (item.profile && Object.keys(item.profile).length) {
          const existing = entityRows.find((row) => row.id === existingId);
          let current: Record<string, unknown> = {};
          try {
            current = existing?.profileJson ? (JSON.parse(existing.profileJson) as Record<string, unknown>) : {};
          } catch {
            current = {};
          }
          const merged = { ...current };
          let changed = false;
          for (const [key, value] of Object.entries(item.profile)) {
            const empty = merged[key] === undefined || merged[key] === null || merged[key] === '';
            const incoming = value !== undefined && value !== null && value !== '';
            if (empty && incoming) {
              merged[key] = value;
              changed = true;
            }
          }
          if (changed) {
            await ctx.db
              .update(entities)
              .set({ profileJson: JSON.stringify(merged) })
              .where(eq(entities.id, existingId));
            if (existing) existing.profileJson = JSON.stringify(merged);
          }
        }
        {
          const existing = entityRows.find((row) => row.id === existingId);
          const alias = item.name.trim();
          if (existing && alias && alias.toLowerCase() !== existing.name.trim().toLowerCase()) {
            const aliases = new Set(parseAliases(existing.aliasesJson));
            aliases.add(alias);
            const aliasesJson = JSON.stringify([...aliases].slice(0, 20));
            await ctx.db
              .update(entities)
              .set({ aliasesJson })
              .where(eq(entities.id, existingId));
            existing.aliasesJson = aliasesJson;
          }
        }
        continue;
      }
      const entityId = newId('ent');
      await ctx.db.insert(entities).values({
        id: entityId,
        workId: ctx.workId,
        kind: item.kind ?? 'character',
        name: item.name,
        aliasesJson: '[]',
        profileJson: JSON.stringify({
          summary: item.role ?? '',
          plannedChange: item.change ?? '',
          ...(item.profile ?? {}),
        }),
        status: 'active',
        firstChapterIdx: targetIdx ?? null,
        isCanonical: 1,
      });
      idSet.add(entityId);
      nameMap.set(item.name.trim().toLowerCase(), entityId);
    }
    // 模型常直接写名字而不是 entity_id，能唯一匹配就自动换成 ID。
    const resolveRef = (ref: string): string | undefined =>
      idSet.has(ref) ? ref : nameMap.get(ref.trim().toLowerCase()) ?? matchKnownEntity({ name: ref });

    if (referenced.length > 0) {
      const missing = referenced.filter((ref) => resolveRef(ref) === undefined);
      if (missing.length > 0) {
        droppedMustAppear.push(...missing);
      }
    }

    const resolvedMustAppear = (input.must_appear ?? [])
      .map((ref) => resolveRef(ref))
      .filter((id): id is string => typeof id === 'string');
    const resolvedPov = input.pov_entity_id ? resolveRef(input.pov_entity_id) : undefined;
    const resolvedEntityPlan = (input.entity_plan ?? []).map((item) => ({
      entityId: resolveRef(item.name) ?? null,
      name: item.name,
      kind: item.kind ?? 'character',
      role: item.role ?? '',
      change: item.change ?? '',
      profile: item.profile ?? null,
    }));

    const latest = await ctx.db
      .select({ version: chapterBlueprints.version })
      .from(chapterBlueprints)
      .where(eq(chapterBlueprints.chapterId, chapterId))
      .orderBy(desc(chapterBlueprints.version))
      .limit(1);
    const version = (latest[0]?.version ?? 0) + 1;
    const id = newId('bp');
    const now = ctx.now();

    await ctx.db.transaction(async (tx) => {
      await tx
        .update(chapterBlueprints)
        .set({ isActive: 0 })
        .where(eq(chapterBlueprints.chapterId, chapterId));
      await tx.insert(chapterBlueprints).values({
        id,
        chapterId,
        version,
        goal: input.goal,
        sceneBeatsJson: JSON.stringify(
          input.scene_beats.map((beat, index) => ({ idx: beat.idx ?? index + 1, beat: beat.beat }))
        ),
        mustAppearJson: JSON.stringify(resolvedMustAppear),
        entitiesJson: JSON.stringify(resolvedEntityPlan),
        forbiddenJson: JSON.stringify(input.forbidden ?? []),
        povEntityId: resolvedPov ?? null,
        targetWords: input.target_words ?? null,
        createdAt: now,
        isActive: 1,
      });
    });

    return {
      blueprint_id: id,
      chapter_id: chapterId,
      version,
      scene_beats: input.scene_beats.length,
      target_words: input.target_words ?? null,
      dropped_must_appear: droppedMustAppear,
    };
  },
});
