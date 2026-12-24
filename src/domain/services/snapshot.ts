import { and, desc, eq } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { chapters, factSnapshots } from '@/db/schema';

export type CharacterFact = {
  id: string;
  name: string;
  state?: Record<string, unknown>;
  details?: Record<string, unknown>;
  desire?: string;
  fear?: string;
  voice?: string;
  appearance?: string;
  location?: string;
};

export type SnapshotPayload = {
  as_of: number;
  characters: CharacterFact[];
  factions: { id: string; name: string; state?: string; details?: Record<string, unknown> }[];
  locations: { id: string; name: string; state?: string; features?: string; details?: Record<string, unknown> }[];
  secrets: { id: string; name: string; status?: string; details?: Record<string, unknown> }[];
  foreshadows: {
    code: string;
    tier: number;
    status: string;
    setup_at?: number;
    /** 埋设到当前章过了多少章，模型据此判断该不该收 */
    age?: number;
    /** 这条线索指向什么 */
    note?: string;
  }[];
  conflicts: { id: string; name?: string; status: string; last_event_at?: number; details?: Record<string, unknown> }[];
  timeline: { day: number; slot?: string; elapsed?: string };
  items: { id: string; name?: string; holder?: string; state?: string; details?: Record<string, unknown> }[];
  events: { id: string; name?: string; details?: Record<string, unknown> }[];
  oaths: { id: string; name?: string; details?: Record<string, unknown> }[];
  registry: { id: string; kind: string; name?: string; aliases: string[] }[];
  world_hard_rules: string[];
};

export function emptySnapshot(asOf = 0): SnapshotPayload {
  return {
    as_of: asOf,
    characters: [],
    factions: [],
    locations: [],
    secrets: [],
    foreshadows: [],
    conflicts: [],
    timeline: { day: 0 },
    items: [],
    events: [],
    oaths: [],
    registry: [],
    world_hard_rules: [],
  };
}

export type LoadedSnapshot = {
  asOf: number;
  payload: SnapshotPayload;
  found: boolean;
};

/** 只读 canonical 章节的快照，pending_qa 的结果不进入下一章上下文。 */
export async function loadLatestSnapshot(db: AppDb, workId: string): Promise<LoadedSnapshot> {
  const latest = await db
    .select({ idx: chapters.idx })
    .from(chapters)
    .where(and(eq(chapters.workId, workId), eq(chapters.status, 'canonical')))
    .orderBy(desc(chapters.idx))
    .limit(1);

  const idx = latest[0]?.idx;
  if (idx === undefined) return { asOf: 0, payload: emptySnapshot(0), found: false };

  const row = await db
    .select({ payloadJson: factSnapshots.payloadJson })
    .from(factSnapshots)
    .where(and(eq(factSnapshots.workId, workId), eq(factSnapshots.asOfChapterIdx, idx)))
    .limit(1);

  if (!row[0]) return { asOf: idx, payload: emptySnapshot(idx), found: false };
  return { asOf: idx, payload: JSON.parse(row[0].payloadJson) as SnapshotPayload, found: true };
}

export async function loadSnapshotAt(
  db: AppDb,
  workId: string,
  chapterIdx: number
): Promise<LoadedSnapshot> {
  const row = await db
    .select({ payloadJson: factSnapshots.payloadJson })
    .from(factSnapshots)
    .where(and(eq(factSnapshots.workId, workId), eq(factSnapshots.asOfChapterIdx, chapterIdx)))
    .limit(1);
  if (!row[0]) return { asOf: chapterIdx, payload: emptySnapshot(chapterIdx), found: false };
  return {
    asOf: chapterIdx,
    payload: JSON.parse(row[0].payloadJson) as SnapshotPayload,
    found: true,
  };
}
