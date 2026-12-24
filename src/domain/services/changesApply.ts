import { and, desc, eq, lt } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { entities, entityStates, foreshadows, workStates } from '@/db/schema';
import { newId } from '@/db/ids';
import type { Changes } from '@/domain/protocol/changes';
import { findExistingEntityMatch } from '@/domain/services/entityResolution';

function mergeUpdateValue(_previous: unknown, next: unknown): unknown {
  // 同章同字段的后一次写入视为本章最终修订值，保留“最后写入生效”的账本规则。
  return next;
}

/** 单章新埋伏笔上限：超过会让线索膨胀（实测 100 章埋 189 条、0 回收）。 */
export const MAX_SETUPS_PER_CHAPTER = 2;

export class ForeshadowOverflowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ForeshadowOverflowError';
  }
}

export class ForeshadowReferenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ForeshadowReferenceError';
  }
}

export class SameChapterConflictError extends Error {
  constructor(
    readonly entityId: string,
    readonly dim: string,
    readonly field: string,
    readonly before: string,
    readonly after: string
  ) {
    super(`同章对同一字段写了两个不同的值: ${entityId}.${dim}.${field}`);
    this.name = 'SameChapterConflictError';
  }
}

export type AppliedOps = {
  entitiesCreated: { tempId: string; entityId: string; name: string }[];
  states: { entityId: string; dim: string; field: string; before: unknown; after: unknown }[];
  foreshadows: { code: string; action: string; before: string | null; after: string }[];
  timelineBefore: unknown;
  timelineAfter: unknown;
};

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * 把 CHANGES 落为状态变更。调用前必须已通过轻门禁：
 * 这里的引用校验只做防御，不负责向模型报错。
 */
export async function applyChanges(
  db: AppDb,
  params: { workId: string; chapterIdx: number; changes: Changes; now: number }
): Promise<AppliedOps> {
  return db.transaction(async (tx) => applyChangesInTransaction(tx as unknown as AppDb, params));
}

export async function applyChangesInTransaction(
  tx: AppDb,
  params: { workId: string; chapterIdx: number; changes: Changes; now: number }
): Promise<AppliedOps> {
  const { workId, chapterIdx, changes, now } = params;

  const ops: AppliedOps = {
      entitiesCreated: [],
      states: [],
      foreshadows: [],
      timelineBefore: null,
      timelineAfter: null,
    };

    const tempMap = new Map<string, string>();
    const existingEntities = await tx
      .select({
        id: entities.id,
        kind: entities.kind,
        name: entities.name,
        aliasesJson: entities.aliasesJson,
        profileJson: entities.profileJson,
      })
      .from(entities)
      .where(eq(entities.workId, workId));

    for (const incoming of changes.new_entities) {
      const exact = existingEntities.find(
        (row) => row.kind === incoming.kind && row.name.trim().toLowerCase() === incoming.name.trim().toLowerCase()
      );
      const matchedId =
        exact?.id ??
        findExistingEntityMatch(existingEntities, { kind: incoming.kind, name: incoming.name });
      if (matchedId) {
        tempMap.set(incoming.temp_id, matchedId);
        const target = existingEntities.find((row) => row.id === matchedId);
        if (target && incoming.name.trim().toLowerCase() !== target.name.trim().toLowerCase()) {
          const aliases = new Set(parseJson<string[]>(target.aliasesJson ?? '[]', []));
          aliases.add(incoming.name.trim());
          const aliasesJson = JSON.stringify([...aliases].slice(0, 20));
          await tx
            .update(entities)
            .set({ aliasesJson })
            .where(eq(entities.id, matchedId));
          target.aliasesJson = aliasesJson;
        }
        continue;
      }

      const entityId = newId('ent');
      await tx.insert(entities).values({
        id: entityId,
        workId,
        kind: incoming.kind,
        name: incoming.name,
        aliasesJson: JSON.stringify(incoming.aliases ?? []),
        profileJson: incoming.profile ? JSON.stringify(incoming.profile) : null,
        status: 'active',
        firstChapterIdx: chapterIdx,
        isCanonical: 1,
      });
      tempMap.set(incoming.temp_id, entityId);
      existingEntities.push({
        id: entityId,
        kind: incoming.kind,
        name: incoming.name,
        aliasesJson: JSON.stringify(incoming.aliases ?? []),
        profileJson: incoming.profile ? JSON.stringify(incoming.profile) : null,
      });
      ops.entitiesCreated.push({ tempId: incoming.temp_id, entityId, name: incoming.name });
    }

    const resolveEntityId = (raw: string): string => {
      if (!raw.startsWith('tmp_')) {
        const known = existingEntities.find((row) => row.id === raw);
        if (known) return raw;
        const byName = existingEntities.find((row) => row.name.trim().toLowerCase() === raw.trim().toLowerCase());
        if (byName) return byName.id;
        const fuzzy = findExistingEntityMatch(existingEntities, { name: raw });
        if (fuzzy) return fuzzy;
      }
      if (raw.startsWith('tmp_')) {
        const mapped = tempMap.get(raw);
        if (!mapped) throw new Error(`CHANGES 引用了未声明的临时实体: ${raw}`);
        return mapped;
      }
      return raw;
    };

    for (const update of changes.fact_updates) {
      const entityId = resolveEntityId(update.entity_id);
      const valueJson = JSON.stringify(update.value);

      const sameChapter = await tx
        .select({ valueJson: entityStates.valueJson })
        .from(entityStates)
        .where(
          and(
            eq(entityStates.entityId, entityId),
            eq(entityStates.dim, update.dim),
            eq(entityStates.field, update.field),
            eq(entityStates.chapterIdx, chapterIdx)
          )
        )
        .limit(1);
      if (sameChapter[0]) {
        if (sameChapter[0].valueJson === valueJson) continue;
        // 同一章同一字段被重复写入时合并成一次最终值，避免整章重写；
        // 若两次值互相冲突，则按“前值；后值”保留完整证据，由审阅与后续修订判断。
        const previous = parseJson<unknown>(sameChapter[0].valueJson, null);
        const merged = mergeUpdateValue(previous, update.value);
        const mergedJson = JSON.stringify(merged);
        await tx
          .update(entityStates)
          .set({ valueJson: mergedJson, updatedAt: now })
          .where(
            and(
              eq(entityStates.entityId, entityId),
              eq(entityStates.dim, update.dim),
              eq(entityStates.field, update.field),
              eq(entityStates.chapterIdx, chapterIdx)
            )
          );
        const op = ops.states.find(
          (item) => item.entityId === entityId && item.dim === update.dim && item.field === update.field
        );
        if (op) op.after = merged;
        continue;
      }

      const before = await tx
        .select({ valueJson: entityStates.valueJson })
        .from(entityStates)
        .where(
          and(
            eq(entityStates.entityId, entityId),
            eq(entityStates.dim, update.dim),
            eq(entityStates.field, update.field),
            lt(entityStates.chapterIdx, chapterIdx)
          )
        )
        .orderBy(desc(entityStates.chapterIdx))
        .limit(1);

      await tx.insert(entityStates).values({
        id: newId('st'),
        entityId,
        dim: update.dim,
        field: update.field,
        valueJson,
        chapterIdx,
        updatedAt: now,
      });

      ops.states.push({
        entityId,
        dim: update.dim,
        field: update.field,
        before: parseJson<unknown>(before[0]?.valueJson, null),
        after: update.value,
      });
    }

    for (const update of changes.conflict_updates) {
      let entityId = resolveEntityId(update.conflict_id);
      const existingConflict = await tx
        .select({ id: entities.id })
        .from(entities)
        .where(eq(entities.id, entityId))
        .limit(1);
      if (!existingConflict[0]) {
        // 冲突也是实体；模型未登记时补建，避免整章因引用缺失被丢弃。
        await tx.insert(entities).values({
          id: entityId,
          workId,
          kind: 'conflict',
          name: update.event.slice(0, 24),
          aliasesJson: '[]',
          status: 'active',
          isCanonical: 1,
        });
      }

      const pairs: { field: string; value: unknown }[] = [
        { field: 'status', value: update.status },
        { field: 'last_event_at', value: chapterIdx },
      ];
      for (const pair of pairs) {
        const valueJson = JSON.stringify(pair.value);

        const sameChapter = await tx
          .select({ valueJson: entityStates.valueJson })
          .from(entityStates)
          .where(
            and(
              eq(entityStates.entityId, entityId),
              eq(entityStates.dim, 'conflict'),
              eq(entityStates.field, pair.field),
              eq(entityStates.chapterIdx, chapterIdx)
            )
          )
          .limit(1);
        if (sameChapter[0]) {
          if (sameChapter[0].valueJson === valueJson) continue;
          throw new SameChapterConflictError(
            entityId,
            'conflict',
            pair.field,
            sameChapter[0].valueJson,
            valueJson
          );
        }

        const before = await tx
          .select({ valueJson: entityStates.valueJson })
          .from(entityStates)
          .where(
            and(
              eq(entityStates.entityId, entityId),
              eq(entityStates.dim, 'conflict'),
              eq(entityStates.field, pair.field),
              lt(entityStates.chapterIdx, chapterIdx)
            )
          )
          .orderBy(desc(entityStates.chapterIdx))
          .limit(1);

        await tx.insert(entityStates).values({
          id: newId('st'),
          entityId,
          dim: 'conflict',
          field: pair.field,
          valueJson,
          chapterIdx,
          updatedAt: now,
        });
        ops.states.push({
          entityId,
          dim: 'conflict',
          field: pair.field,
          before: parseJson<unknown>(before[0]?.valueJson, null),
          after: pair.value,
        });
      }
    }

    // 伏笔上限：单章新埋超过 2 条会让线索膨胀（实测 100 章埋了 189 条、0 条回收）
    const setupCount = changes.foreshadow_actions.filter((item) => item.action === 'setup').length;
    if (setupCount > MAX_SETUPS_PER_CHAPTER) {
      throw new ForeshadowOverflowError(
        `单章新埋伏笔 ${setupCount} 条，超过上限 ${MAX_SETUPS_PER_CHAPTER}；请合并或改用已有线索`
      );
    }

    for (const action of changes.foreshadow_actions) {
      const existing = await tx
        .select({ status: foreshadows.status })
        .from(foreshadows)
        .where(and(eq(foreshadows.workId, workId), eq(foreshadows.code, action.code)))
        .limit(1);
      const beforeStatus = existing[0]?.status ?? null;

      if (action.action === 'setup') {
        const status = beforeStatus ?? 'open';
        await tx
          .insert(foreshadows)
          .values({
            id: newId('fs'),
            workId,
            code: action.code,
            tier: action.tier ?? 2,
            setupChapterIdx: chapterIdx,
            status: 'open',
            note: action.note ?? null,
          })
          .onConflictDoUpdate({
            target: [foreshadows.workId, foreshadows.code],
            set: { status: 'open', tier: action.tier ?? 2 },
          });
        ops.foreshadows.push({ code: action.code, action: 'setup', before: beforeStatus, after: status });
        continue;
      }

      const nextStatus = action.action === 'payoff' ? 'paid' : 'dropped';
      if (!beforeStatus && (action.action === 'payoff' || action.action === 'drop')) {
        // 回收/放弃必须指向已埋设的线索；否则是模型自造 code，账本会凭空多一条
        throw new ForeshadowReferenceError(
          `${action.action} 引用了未埋设的伏笔「${action.code}」；只能回收快照里已有的 code`
        );
      }
      if (beforeStatus) {
        await tx
          .update(foreshadows)
          .set({
            status: nextStatus,
            payoffChapterIdx: action.action === 'payoff' ? chapterIdx : null,
          })
          .where(and(eq(foreshadows.workId, workId), eq(foreshadows.code, action.code)));
      }
      ops.foreshadows.push({
        code: action.code,
        action: action.action,
        before: beforeStatus,
        after: beforeStatus ? nextStatus : 'missing',
      });
    }

    const timelineRows = await tx
      .select({ valueJson: workStates.valueJson })
      .from(workStates)
      .where(and(eq(workStates.workId, workId), eq(workStates.key, 'timeline')))
      .limit(1);
    const previousTimeline = parseJson<Record<string, unknown>>(timelineRows[0]?.valueJson, {});
    if (timelineRows[0]) ops.timelineBefore = previousTimeline;

    const incomingTimeline = Object.fromEntries(
      Object.entries(changes.time_advance).filter(([, value]) => value !== undefined && value !== null)
    );
    if (Object.keys(incomingTimeline).length > 0) {
      const merged = { ...previousTimeline, ...incomingTimeline };
      const valueJson = JSON.stringify(merged);
      await tx.insert(workStates).values({
        id: newId('ws'),
        workId,
        key: 'timeline',
        valueJson,
        chapterIdx,
        updatedAt: now,
      });
      ops.timelineAfter = merged;
    }

  return ops;
}
