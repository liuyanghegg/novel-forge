import { and, desc, eq } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { entities, entityStates } from '@/db/schema';

export type FactStateRow = {
  dim: string;
  field: string;
  value: unknown;
  chapterIdx: number;
  updatedBy: string | null;
};

export type WorkFactGroup = {
  entityId: string;
  name: string;
  kind: string;
  latest: FactStateRow[];
  history: FactStateRow[];
};

function parseValue(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function show(value: unknown): string {
  if (value === null || value === undefined) return '空';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/**
 * 一次查出作品下所有实体状态，在内存里按实体分组：
 * latest 是每个 (dim, field) 的最新值，history 是全量倒序，供事实面板展开。
 */
export async function loadWorkFacts(db: AppDb, workId: string, historyLimit = 50): Promise<WorkFactGroup[]> {
  const entityRows = await db
    .select({ id: entities.id, name: entities.name, kind: entities.kind })
    .from(entities)
    .where(eq(entities.workId, workId));

  if (entityRows.length === 0) return [];

  const stateRows = await db
    .select({
      entityId: entityStates.entityId,
      dim: entityStates.dim,
      field: entityStates.field,
      valueJson: entityStates.valueJson,
      chapterIdx: entityStates.chapterIdx,
      updatedBy: entityStates.updatedBy,
    })
    .from(entityStates)
    .innerJoin(entities, eq(entityStates.entityId, entities.id))
    .where(and(eq(entities.workId, workId)))
    .orderBy(desc(entityStates.chapterIdx), desc(entityStates.updatedAt))
    .limit(historyLimit * 20);

  const grouped = new Map<string, FactStateRow[]>();
  for (const row of stateRows) {
    const list = grouped.get(row.entityId) ?? [];
    list.push({
      dim: row.dim,
      field: row.field,
      value: parseValue(row.valueJson),
      chapterIdx: row.chapterIdx,
      updatedBy: row.updatedBy,
    });
    grouped.set(row.entityId, list);
  }

  return entityRows
    .map((entity) => {
      const history = grouped.get(entity.id) ?? [];
      const latest = new Map<string, FactStateRow>();
      for (const row of history) {
        const key = `${row.dim}:${row.field}`;
        if (!latest.has(key)) latest.set(key, row);
      }
      return {
        entityId: entity.id,
        name: entity.name,
        kind: entity.kind,
        latest: [...latest.values()],
        history,
      };
    })
    .sort((a, b) => b.history.length - a.history.length);
}

export function formatFactValue(value: unknown): string {
  return show(value);
}