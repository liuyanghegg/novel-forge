import { and, eq } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { entities, foreshadows, workStates, works } from '@/db/schema';

export type DimensionKey =
  | 'character'
  | 'location'
  | 'faction'
  | 'item'
  | 'secret'
  | 'conflict'
  | 'event'
  | 'oath'
  | 'foreshadow'
  | 'timeline'
  | 'rule';

export type Dimension = {
  key: DimensionKey;
  label: string;
  count: number;
  summary: string;
};

const KIND_META: { key: DimensionKey; label: string }[] = [
  { key: 'character', label: '人物' },
  { key: 'location', label: '地点' },
  { key: 'faction', label: '组织' },
  { key: 'item', label: '物品' },
  { key: 'secret', label: '秘密' },
  { key: 'conflict', label: '冲突' },
  { key: 'event', label: '剧情节点' },
  { key: 'oath', label: '誓约' },
];

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** 作品详情页的维度概览：天命 15 维里能在库中直接取数的部分。 */
export async function loadDimensions(db: AppDb, workId: string): Promise<Dimension[]> {
  const entityRows = await db
    .select({ kind: entities.kind })
    .from(entities)
    .where(eq(entities.workId, workId));
  const counts = new Map<string, number>();
  for (const row of entityRows) {
    counts.set(row.kind, (counts.get(row.kind) ?? 0) + 1);
  }

  const foreshadowRows = await db
    .select({ code: foreshadows.code, status: foreshadows.status })
    .from(foreshadows)
    .where(eq(foreshadows.workId, workId));
  const openCount = foreshadowRows.filter((row) => row.status === 'open' || row.status === 'setup')
    .length;
  const firstOpen = foreshadowRows.find((row) => row.status === 'open' || row.status === 'setup');

  const timelineRows = await db
    .select({ valueJson: workStates.valueJson })
    .from(workStates)
    .where(and(eq(workStates.workId, workId), eq(workStates.key, 'timeline')))
    .orderBy(workStates.chapterIdx)
    .limit(1);
  const timeline = parseJson<{ day?: number; slot?: string }>(timelineRows[0]?.valueJson ?? null, {});

  const workRows = await db
    .select({ hardRulesJson: works.hardRulesJson })
    .from(works)
    .where(eq(works.id, workId))
    .limit(1);
  const rules = parseJson<string[]>(workRows[0]?.hardRulesJson ?? null, []);

  const dimensions: Dimension[] = KIND_META.map((meta) => {
    const count = counts.get(meta.key) ?? 0;
    return {
      key: meta.key,
      label: meta.label,
      count,
      summary: count > 0 ? `${count} 项` : '暂无',
    };
  });

  dimensions.push({
    key: 'foreshadow',
    label: '伏笔',
    count: openCount,
    summary: openCount > 0 ? `${openCount} 条未回收${firstOpen ? `（${firstOpen.code}）` : ''}` : '暂无',
  });
  dimensions.push({
    key: 'timeline',
    label: '时间线',
    count: timeline.day ? 1 : 0,
    summary: timeline.day ? `第 ${timeline.day} 天${timeline.slot ? ` · ${timeline.slot}` : ''}` : '暂无',
  });
  dimensions.push({
    key: 'rule',
    label: '规则',
    count: rules.length,
    summary: rules.length > 0 ? `${rules.length} 条硬规则` : '暂无',
  });

  return dimensions;
}

export function dimensionToFactsKind(key: DimensionKey): string | null {
  const map: Partial<Record<DimensionKey, string>> = {
    character: 'character',
    location: 'location',
    faction: 'faction',
    item: 'item',
    secret: 'secret',
    conflict: 'conflict',
    event: 'event',
    oath: 'oath',
  };
  return map[key] ?? null;
}

export type ForeshadowRow = { code: string; tier: number; status: string; note: string | null };

export async function listForeshadowRows(db: AppDb, workId: string): Promise<ForeshadowRow[]> {
  const rows = await db
    .select({
      code: foreshadows.code,
      tier: foreshadows.tier,
      status: foreshadows.status,
      note: foreshadows.note,
    })
    .from(foreshadows)
    .where(eq(foreshadows.workId, workId))
    .orderBy(foreshadows.code);
  return rows.map((row) => ({
    code: row.code,
    tier: row.tier ?? 2,
    status: row.status,
    note: row.note ?? null,
  }));
}

export async function loadTimeline(
  db: AppDb,
  workId: string
): Promise<{ day: number; slot?: string; elapsed?: string } | null> {
  const rows = await db
    .select({ valueJson: workStates.valueJson, chapterIdx: workStates.chapterIdx })
    .from(workStates)
    .where(and(eq(workStates.workId, workId), eq(workStates.key, 'timeline')))
    .orderBy(workStates.chapterIdx)
    .limit(1);
  if (!rows[0]) return null;
  const value = parseJson<{ day?: number; slot?: string; elapsed?: string }>(rows[0].valueJson, {});
  if (!value.day) return null;
  return { day: value.day, slot: value.slot, elapsed: value.elapsed };
}

export async function loadHardRules(db: AppDb, workId: string): Promise<string[]> {
  const rows = await db
    .select({ hardRulesJson: works.hardRulesJson })
    .from(works)
    .where(eq(works.id, workId))
    .limit(1);
  return parseJson<string[]>(rows[0]?.hardRulesJson ?? null, []);
}