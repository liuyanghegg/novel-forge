import { and, eq } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { newId } from '@/db/ids';
import { entities, entityStates, foreshadows, workStates, works } from '@/db/schema';

export type EntityPatch = {
  name?: string;
  aliases?: string[];
  profile?: Record<string, string>;
};

/** 改实体档案：名字、别名、档案字段。档案是静态设定，快照投影时作为默认值。 */
export async function saveEntityProfile(
  db: AppDb,
  workId: string,
  entityId: string,
  patch: EntityPatch
): Promise<void> {
  const rows = await db
    .select({ id: entities.id, profileJson: entities.profileJson })
    .from(entities)
    .where(and(eq(entities.workId, workId), eq(entities.id, entityId)))
    .limit(1);
  if (!rows[0]) throw new Error('实体不存在或不属于当前作品');

  let profile: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(rows[0].profileJson ?? '{}');
    if (parsed && typeof parsed === 'object') profile = parsed as Record<string, unknown>;
  } catch {
    profile = {};
  }
  if (patch.profile) {
    for (const [key, value] of Object.entries(patch.profile)) {
      if (value.trim()) profile[key] = value.trim();
      else delete profile[key];
    }
  }

  await db
    .update(entities)
    .set({
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(patch.aliases !== undefined ? { aliasesJson: JSON.stringify(patch.aliases) } : {}),
      ...(patch.profile !== undefined ? { profileJson: JSON.stringify(profile) } : {}),
    })
    .where(eq(entities.id, entityId));
}

/** 追加一条状态：按章节版本化，下一章读最新一条。 */
export async function saveEntityState(
  db: AppDb,
  input: {
    workId: string;
    entityId: string;
    dim: string;
    field: string;
    value: unknown;
    chapterIdx: number;
    reason: string;
  }
): Promise<void> {
  const rows = await db
    .select({ id: entities.id })
    .from(entities)
    .where(and(eq(entities.workId, input.workId), eq(entities.id, input.entityId)))
    .limit(1);
  if (!rows[0]) throw new Error('实体不存在或不属于当前作品');

  await db.insert(entityStates).values({
    id: newId('st'),
    entityId: input.entityId,
    dim: input.dim,
    field: input.field,
    valueJson: JSON.stringify(input.value),
    chapterIdx: input.chapterIdx,
    updatedAt: Date.now(),
  });
}

export async function saveHardRules(db: AppDb, workId: string, rules: string[]): Promise<void> {
  await db
    .update(works)
    .set({ hardRulesJson: JSON.stringify(rules), updatedAt: Date.now() })
    .where(eq(works.id, workId));
}

export async function saveForeshadowStatus(
  db: AppDb,
  workId: string,
  code: string,
  status: string,
  note?: string
): Promise<void> {
  await db
    .update(foreshadows)
    .set({ status, ...(note !== undefined ? { note } : {}) })
    .where(and(eq(foreshadows.workId, workId), eq(foreshadows.code, code)));
}

/** 时间线按章节追加：写入一条 work_states，下一章读最新一条。 */
export async function saveTimeline(
  db: AppDb,
  input: { workId: string; day: number; slot?: string; chapterIdx: number }
): Promise<void> {
  await db.insert(workStates).values({
    id: newId('ws'),
    workId: input.workId,
    key: 'timeline',
    valueJson: JSON.stringify({ day: input.day, slot: input.slot }),
    chapterIdx: input.chapterIdx,
    updatedAt: Date.now(),
  });
}