import { and, desc, eq, lte } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import {
  chapters,
  entities,
  entityStates,
  factSnapshots,
  foreshadows,
  works,
  workStates,
} from '@/db/schema';
import { newId } from '@/db/ids';
import { hashText } from '@/lib/hash';
import { emptySnapshot, type SnapshotPayload } from './snapshot';
import { pickContextForeshadows } from './foreshadowLedger';

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** 快照必须可复现：对象键与数组元素都按稳定规则排序后再算哈希。 */
function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, stableValue((value as Record<string, unknown>)[key])])
    );
  }
  return value;
}

function sortById<T extends { id: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * 从 entity_states / foreshadows / work_states 物化第 chapterIdx 章之后的快照。
 * 快照是投影：无论重算多少次，同一输入必得同一 hash。
 * 只计入 canonical 章节：pending_qa / rejected 的章节还没获得权威资格。
 */
export async function materializeSnapshot(
  db: AppDb,
  workId: string,
  chapterIdx: number
): Promise<{ payload: SnapshotPayload; hash: string }> {
  const canonicalRows = await db
    .select({ idx: chapters.idx })
    .from(chapters)
    .where(
      and(
        eq(chapters.workId, workId),
        lte(chapters.idx, chapterIdx),
        eq(chapters.status, 'canonical')
      )
    );
  const canonicalIdx = new Set(canonicalRows.map((row) => row.idx));

  const entityRows = await db
    .select()
    .from(entities)
    .where(and(eq(entities.workId, workId), eq(entities.isCanonical, 1)));

  const stateRows = await db
    .select({
      entityId: entityStates.entityId,
      field: entityStates.field,
      chapterIdx: entityStates.chapterIdx,
      valueJson: entityStates.valueJson,
    })
    .from(entityStates)
    .innerJoin(entities, eq(entityStates.entityId, entities.id))
    .where(and(eq(entities.workId, workId), lte(entityStates.chapterIdx, chapterIdx)))
    .orderBy(desc(entityStates.chapterIdx));

  const stateByEntity = new Map<string, Record<string, unknown>>();
  for (const row of stateRows) {
    if (!canonicalIdx.has(row.chapterIdx)) continue;
    const bag = stateByEntity.get(row.entityId) ?? {};
    // 已按 chapter_idx 倒序，先到的是离本章最近的一版
    if (!(row.field in bag)) bag[row.field] = parseJson<unknown>(row.valueJson, null);
    stateByEntity.set(row.entityId, bag);
  }

  const payload: SnapshotPayload = emptySnapshot(chapterIdx);

  for (const entity of entityRows) {
    const bag = stateByEntity.get(entity.id) ?? {};
    const aliases = parseJson<string[]>(entity.aliasesJson ?? '[]', []);
    const parsedProfile = parseJson<Record<string, unknown> | null>(entity.profileJson ?? '', null);
    const profile = parsedProfile && typeof parsedProfile === 'object' ? parsedProfile : {};
    // summary / plannedChange 是规划阶段的备注，不当作已经发生的事实带给正文。
    const staticProfile = Object.fromEntries(
      Object.entries(profile).filter(([key]) => key !== 'summary' && key !== 'plannedChange')
    );
    const details = { ...staticProfile, ...bag };
    payload.registry.push({ id: entity.id, kind: entity.kind, name: entity.name, aliases });

    if (entity.kind === 'character') {
      // 档案是静态设定，状态是章节推进后的变化；状态优先，档案兜底。
      const pick = (key: string): string | undefined => {
        const fromState = bag[key];
        if (typeof fromState === 'string') return fromState;
        const fromProfile = profile[key];
        return typeof fromProfile === 'string' ? fromProfile : undefined;
      };
      payload.characters.push({
        id: entity.id,
        name: entity.name,
        state: bag,
        details,
        desire: pick('desire'),
        fear: pick('fear'),
        voice: pick('voice'),
        appearance: pick('appearance'),
        location: typeof bag.location === 'string' ? bag.location : undefined,
      });
    } else if (entity.kind === 'faction') {
      payload.factions.push({
        id: entity.id,
        name: entity.name,
        state: typeof bag.status === 'string' ? bag.status : typeof bag.state === 'string' ? bag.state : undefined,
        details,
      });
    } else if (entity.kind === 'item') {
      payload.items.push({
        id: entity.id,
        name: entity.name,
        holder:
          typeof bag.holder === 'string'
            ? bag.holder
            : typeof bag.owner === 'string'
              ? bag.owner
              : undefined,
        state: typeof bag.state === 'string' ? bag.state : typeof bag.condition === 'string' ? bag.condition : undefined,
        details,
      });
    } else if (entity.kind === 'conflict') {
      payload.conflicts.push({
        id: entity.id,
        name: entity.name,
        status: typeof bag.status === 'string' ? bag.status : '进行中',
        last_event_at: typeof bag.last_event_at === 'number' ? bag.last_event_at : undefined,
        details,
      });
    } else if (entity.kind === 'location') {
      payload.locations.push({
        id: entity.id,
        name: entity.name,
        state: typeof bag.state === 'string' ? bag.state : typeof bag.现状 === 'string' ? bag.现状 : undefined,
        features:
          typeof bag.features === 'string'
            ? bag.features
            : typeof bag.特征 === 'string'
              ? bag.特征
              : undefined,
        details,
      });
    } else if (entity.kind === 'secret') {
      payload.secrets.push({
        id: entity.id,
        name: entity.name,
        status: typeof bag.status === 'string' ? bag.status : typeof bag.状态 === 'string' ? bag.状态 : undefined,
        details,
      });
    } else if (entity.kind === 'event') {
      payload.events.push({
        id: entity.id,
        name: entity.name,
        details,
      });
    } else if (entity.kind === 'oath') {
      payload.oaths.push({
        id: entity.id,
        name: entity.name,
        details,
      });
    }
  }

  const foreshadowRows = await db
    .select()
    .from(foreshadows)
    .where(eq(foreshadows.workId, workId));
  // 伏笔进快照要克制：100 章实测 150 条全放进去，模型只会看到一大片 open，
  // 既不知道哪条该收，也挤占上下文预算。这里只放「待收队列（按逾期/tier 排序）+ 近期新埋」。
  payload.foreshadows = pickContextForeshadows(
    foreshadowRows.filter(
      (row) =>
        row.status !== 'dropped' &&
        (row.setupChapterIdx ?? 0) <= chapterIdx &&
        (row.setupChapterIdx === null || canonicalIdx.has(row.setupChapterIdx))
    ),
    chapterIdx,
    8
  ).map((row) => ({
    code: row.code,
    tier: row.tier ?? 2,
    status: row.status,
    setup_at: row.setupChapterIdx ?? undefined,
    // 章龄直接给模型看，避免它自己算
    age: row.setupChapterIdx != null ? chapterIdx - row.setupChapterIdx : undefined,
    note: row.note ?? undefined,
  }));

  const timelineRows = await db
    .select()
    .from(workStates)
    .where(
      and(
        eq(workStates.workId, workId),
        eq(workStates.key, 'timeline'),
        lte(workStates.chapterIdx, chapterIdx)
      )
    )
    .orderBy(desc(workStates.chapterIdx));
  const timelineRow = timelineRows.find((row) => canonicalIdx.has(row.chapterIdx));
  if (timelineRow) {
    const timeline = parseJson<{ day?: number; slot?: string; elapsed?: string }>(
      timelineRow.valueJson,
      {}
    );
    payload.timeline = { day: timeline.day ?? 0, slot: timeline.slot, elapsed: timeline.elapsed };
  }

  const workRows = await db
    .select({ hardRulesJson: works.hardRulesJson })
    .from(works)
    .where(eq(works.id, workId))
    .limit(1);
  payload.world_hard_rules = parseJson<string[]>(workRows[0]?.hardRulesJson ?? '[]', []);

  payload.characters = sortById(payload.characters);
  payload.factions = sortById(payload.factions);
  payload.locations = sortById(payload.locations);
  payload.secrets = sortById(payload.secrets);
  payload.items = sortById(payload.items);
  payload.conflicts = sortById(payload.conflicts);
  payload.events = sortById(payload.events);
  payload.oaths = sortById(payload.oaths);
  payload.registry = sortById(payload.registry);
  payload.foreshadows = [...payload.foreshadows].sort((a, b) =>
    a.code < b.code ? -1 : a.code > b.code ? 1 : 0
  );

  const normalized = stableValue(payload) as SnapshotPayload;
  const hash = hashText(JSON.stringify(normalized));
  return { payload: normalized, hash };
}

export async function persistSnapshot(
  db: AppDb,
  params: { workId: string; chapterId: string; chapterIdx: number; now: number }
): Promise<{ snapshotId: string; hash: string; sizeBytes: number }> {
  const { payload, hash } = await materializeSnapshot(db, params.workId, params.chapterIdx);
  const payloadJson = JSON.stringify(payload);
  const snapshotId = newId('snap');

  await db
    .insert(factSnapshots)
    .values({
      id: snapshotId,
      workId: params.workId,
      asOfChapterIdx: params.chapterIdx,
      asOfChapterId: params.chapterId,
      payloadJson,
      payloadHash: hash,
      sizeBytes: payloadJson.length,
      createdAt: params.now,
    })
    .onConflictDoUpdate({
      target: [factSnapshots.workId, factSnapshots.asOfChapterIdx],
      set: {
        asOfChapterId: params.chapterId,
        payloadJson,
        payloadHash: hash,
        sizeBytes: payloadJson.length,
        createdAt: params.now,
      },
    });

  return { snapshotId, hash, sizeBytes: payloadJson.length };
}
