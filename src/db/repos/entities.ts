import { and, asc, eq } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { newId } from '@/db/ids';
import { entities } from '@/db/schema';

export type CharacterProfilePatch = {
  desire?: string;
  fear?: string;
  voice?: string;
  appearance?: string;
};

function parseProfile(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function listCharacters(db: AppDb, workId: string) {
  return db
    .select()
    .from(entities)
    .where(and(eq(entities.workId, workId), eq(entities.kind, 'character')))
    .orderBy(asc(entities.name));
}

/**
 * 档案是静态设定，快照投影时作为默认值、被章节状态覆盖。
 * 空字符串表示删除该字段。
 */
export async function updateEntityProfile(
  db: AppDb,
  workId: string,
  entityId: string,
  patch: CharacterProfilePatch
): Promise<void> {
  const rows = await db
    .select({ profileJson: entities.profileJson })
    .from(entities)
    .where(and(eq(entities.workId, workId), eq(entities.id, entityId)))
    .limit(1);
  if (!rows[0]) throw new Error('角色不存在或不属于当前作品');

  const next = parseProfile(rows[0].profileJson);
  for (const [key, value] of Object.entries(patch)) {
    if (typeof value === 'string' && value.trim()) {
      next[key] = value.trim();
    } else {
      delete next[key];
    }
  }

  await db.update(entities).set({ profileJson: JSON.stringify(next) }).where(eq(entities.id, entityId));
}

export async function createCharacter(db: AppDb, workId: string, name: string): Promise<string> {
  const id = newId('ent');
  await db.insert(entities).values({
    id,
    workId,
    kind: 'character',
    name: name.trim(),
    aliasesJson: '[]',
    profileJson: '{}',
    status: 'active',
    isCanonical: 1,
  });
  return id;
}