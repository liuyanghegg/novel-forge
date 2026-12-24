import { and, inArray, eq } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { newId } from '@/db/ids';
import {
  chapterBlueprints,
  chapterRevisions,
  chapters,
  changeSets,
  checkpoints,
  entities,
  entityStates,
  factSnapshots,
  foreshadows,
  volumes,
  works,
  workStates,
} from '@/db/schema';

export type CheckpointKind = 'pre_generate' | 'post_land' | 'manual' | 'volume_milestone';

export type CheckpointStore = {
  write(id: string, json: string): Promise<{ uri: string; size: number }>;
  read(uri: string): Promise<string>;
  remove(uri: string): Promise<void>;
};

type CheckpointTables = {
  works: unknown[];
  volumes: unknown[];
  chapters: unknown[];
  chapterBlueprints: unknown[];
  chapterRevisions: unknown[];
  entities: unknown[];
  entityStates: unknown[];
  foreshadows: unknown[];
  factSnapshots: unknown[];
  workStates: unknown[];
  changeSets: unknown[];
};

export type CheckpointPayload = {
  version: 1;
  workId: string;
  createdAt: number;
  tables: CheckpointTables;
};

const RETENTION = 20;

export async function snapshotWorkTables(db: AppDb, workId: string): Promise<CheckpointTables> {
  const workRows = await db.select().from(works).where(eq(works.id, workId));
  const volumeRows = await db.select().from(volumes).where(eq(volumes.workId, workId));
  const chapterRows = await db.select().from(chapters).where(eq(chapters.workId, workId));
  const chapterIds = chapterRows.map((row) => row.id);

  const blueprintRows = chapterIds.length
    ? await db.select().from(chapterBlueprints).where(inArray(chapterBlueprints.chapterId, chapterIds))
    : [];
  const revisionRows = chapterIds.length
    ? await db.select().from(chapterRevisions).where(inArray(chapterRevisions.chapterId, chapterIds))
    : [];
  const changeSetRows = chapterIds.length
    ? await db.select().from(changeSets).where(inArray(changeSets.chapterId, chapterIds))
    : [];
  const entityRows = await db.select().from(entities).where(eq(entities.workId, workId));
  const entityIds = entityRows.map((row) => row.id);
  const stateRows = entityIds.length
    ? await db.select().from(entityStates).where(inArray(entityStates.entityId, entityIds))
    : [];
  const foreshadowRows = await db.select().from(foreshadows).where(eq(foreshadows.workId, workId));
  const snapshotRows = await db.select().from(factSnapshots).where(eq(factSnapshots.workId, workId));
  const workStateRows = await db.select().from(workStates).where(eq(workStates.workId, workId));

  return {
    works: workRows,
    volumes: volumeRows,
    chapters: chapterRows,
    chapterBlueprints: blueprintRows,
    chapterRevisions: revisionRows,
    entities: entityRows,
    entityStates: stateRows,
    foreshadows: foreshadowRows,
    factSnapshots: snapshotRows,
    workStates: workStateRows,
    changeSets: changeSetRows,
  };
}

export async function createCheckpoint(
  db: AppDb,
  store: CheckpointStore,
  params: {
    workId: string;
    chapterId?: string;
    chapterIdx?: number;
    kind: CheckpointKind;
    label?: string;
    now?: number;
  }
): Promise<{ checkpointId: string; sizeBytes: number; rowCounts: Record<string, number> }> {
  const now = params.now ?? Date.now();
  const checkpointId = newId('ckpt');
  const tables = await snapshotWorkTables(db, params.workId);
  const payload: CheckpointPayload = {
    version: 1,
    workId: params.workId,
    createdAt: now,
    tables,
  };
  const json = JSON.stringify(payload);

  const stored = await store.write(checkpointId, json);
  const rowCounts = Object.fromEntries(
    Object.entries(tables).map(([name, rows]) => [name, (rows as unknown[]).length])
  );

  await db.insert(checkpoints).values({
    id: checkpointId,
    workId: params.workId,
    chapterId: params.chapterId ?? null,
    chapterIdx: params.chapterIdx ?? null,
    kind: params.kind,
    label: params.label ?? null,
    fileUri: stored.uri,
    rowCountsJson: JSON.stringify(rowCounts),
    sizeBytes: stored.size,
    createdAt: now,
    expiresAt: null,
  });

  await pruneCheckpoints(db, store, params.workId);
  return { checkpointId, sizeBytes: stored.size, rowCounts };
}

export type RestoreResult = {
  workId: string;
  restored: Record<string, number>;
};

/**
 * 回滚到检查点：先按子表 → 父表顺序清空，再按父表 → 子表顺序写回。
 * 整段在一个事务里，失败即整体回退。
 */
export async function restoreCheckpoint(
  db: AppDb,
  store: CheckpointStore,
  checkpointId: string
): Promise<RestoreResult> {
  const metaRows = await db
    .select()
    .from(checkpoints)
    .where(eq(checkpoints.id, checkpointId))
    .limit(1);
  const meta = metaRows[0];
  if (!meta) throw new Error(`检查点不存在: ${checkpointId}`);

  const raw = await store.read(meta.fileUri);
  const payload = JSON.parse(raw) as CheckpointPayload;
  if (payload.version !== 1) throw new Error(`检查点版本不支持: ${payload.version}`);
  if (payload.workId !== meta.workId) throw new Error('检查点与作品不匹配');

  return restorePayload(db, payload);
}

/** 从 payload 直接恢复（本地备份导入与检查点回滚共用）。 */
export async function restorePayload(
  db: AppDb,
  payload: CheckpointPayload
): Promise<RestoreResult> {
  if (payload.version !== 1) throw new Error(`快照版本不支持: ${payload.version}`);
  const { workId } = payload;

  const restored = await db.transaction(async (tx) => {
    const chapterRows = payload.tables.chapters as { id: string }[];
    const chapterIds = chapterRows.map((row) => row.id);
    const entityRows = payload.tables.entities as { id: string }[];
    const entityIds = entityRows.map((row) => row.id);

    if (chapterIds.length > 0) {
      await tx.delete(chapterRevisions).where(inArray(chapterRevisions.chapterId, chapterIds));
      await tx.delete(chapterBlueprints).where(inArray(chapterBlueprints.chapterId, chapterIds));
      await tx.delete(changeSets).where(inArray(changeSets.chapterId, chapterIds));
    }
    if (entityIds.length > 0) {
      await tx.delete(entityStates).where(inArray(entityStates.entityId, entityIds));
    }
    await tx.delete(factSnapshots).where(eq(factSnapshots.workId, workId));
    await tx.delete(foreshadows).where(eq(foreshadows.workId, workId));
    await tx.delete(workStates).where(eq(workStates.workId, workId));
    await tx.delete(chapters).where(eq(chapters.workId, workId));
    await tx.delete(volumes).where(eq(volumes.workId, workId));
    await tx.delete(entities).where(eq(entities.workId, workId));
    await tx.delete(works).where(eq(works.id, workId));

    const insertAll = async (table: unknown, rows: unknown[]) => {
      if (rows.length === 0) return 0;
      await (tx.insert(table as never) as unknown as { values: (v: unknown) => Promise<unknown> }).values(
        rows
      );
      return rows.length;
    };

    const counts: Record<string, number> = {};
    counts.works = await insertAll(works, payload.tables.works);
    counts.volumes = await insertAll(volumes, payload.tables.volumes);
    counts.entities = await insertAll(entities, payload.tables.entities);
    counts.chapters = await insertAll(chapters, payload.tables.chapters);
    counts.chapterBlueprints = await insertAll(chapterBlueprints, payload.tables.chapterBlueprints);
    counts.chapterRevisions = await insertAll(chapterRevisions, payload.tables.chapterRevisions);
    counts.entityStates = await insertAll(entityStates, payload.tables.entityStates);
    counts.foreshadows = await insertAll(foreshadows, payload.tables.foreshadows);
    counts.factSnapshots = await insertAll(factSnapshots, payload.tables.factSnapshots);
    counts.workStates = await insertAll(workStates, payload.tables.workStates);
    counts.changeSets = await insertAll(changeSets, payload.tables.changeSets);
    return counts;
  });

  return { workId, restored };
}

export async function pruneCheckpoints(
  db: AppDb,
  store: CheckpointStore,
  workId: string
): Promise<number> {
  const rows = await db
    .select({ id: checkpoints.id, kind: checkpoints.kind, fileUri: checkpoints.fileUri, createdAt: checkpoints.createdAt })
    .from(checkpoints)
    .where(eq(checkpoints.workId, workId))
    .orderBy(checkpoints.createdAt);

  const prunable = rows.filter((row) => row.kind !== 'volume_milestone');
  const excess = prunable.length - RETENTION;
  if (excess <= 0) return 0;

  const removing = prunable.slice(0, excess);
  for (const row of removing) {
    await store.remove(row.fileUri);
    await db.delete(checkpoints).where(and(eq(checkpoints.id, row.id), eq(checkpoints.workId, workId)));
  }
  return removing.length;
}

export async function listCheckpoints(db: AppDb, workId: string) {
  return db
    .select()
    .from(checkpoints)
    .where(eq(checkpoints.workId, workId))
    .orderBy(checkpoints.createdAt);
}