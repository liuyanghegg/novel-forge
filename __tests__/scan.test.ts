import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { AppDb } from '../src/db/client';
import {
  chapterBlueprints,
  chapterRevisions,
  chapters,
  entities,
  volumes,
  works,
} from '../src/db/schema';
import { RULEBOOK } from '../src/domain/rules/rulebook';
import { scanWork } from '../src/domain/services/scan';
import { createTestDb } from './helpers/testDb';

const CLEAN = '张三踏进渡口，雨还没停。'.repeat(20);
const DIRTY = '他缓缓抬头，眼中闪过一丝寒意。'.repeat(18);

const CHANGES = JSON.stringify({
  chapter_id: 'ch_1',
  fact_updates: [],
  foreshadow_actions: [],
  new_entities: [],
  conflict_updates: [],
  time_advance: {},
});

async function seedChapter(
  db: AppDb,
  params: { chapterId: string; idx: number; content: string; status: string }
): Promise<void> {
  await db.insert(chapters).values({
    id: params.chapterId,
    workId: 'w_1',
    volumeId: 'v_1',
    idx: params.idx,
    title: `第${params.idx}章`,
    status: params.status,
    canonicalRevisionId: `rev_${params.idx}`,
  });
  await db.insert(chapterRevisions).values({
    id: `rev_${params.idx}`,
    chapterId: params.chapterId,
    version: 1,
    content: params.content,
    contentHash: `hash_${params.idx}`,
    source: 'draft',
    changesJson: CHANGES,
    createdAt: 1,
  });
  await db.insert(chapterBlueprints).values({
    id: `bp_${params.idx}`,
    chapterId: params.chapterId,
    version: 1,
    goal: '推进',
    sceneBeatsJson: '[]',
    mustAppearJson: '[]',
    targetWords: 300,
    createdAt: 1,
    isActive: 1,
  });
}

async function setup(): Promise<AppDb> {
  const { db } = await createTestDb();
  await db.insert(works).values({ id: 'w_1', title: '测试书', createdAt: 1, updatedAt: 1 });
  await db.insert(volumes).values({ id: 'v_1', workId: 'w_1', idx: 1 });
  await db.insert(entities).values({
    id: 'ent_zhang',
    workId: 'w_1',
    kind: 'character',
    name: '张三',
    isCanonical: 1,
  });
  return db;
}

describe('scanWork', () => {
  it('只报告有问题的章节，干净的跳过', async () => {
    const db = await setup();
    await seedChapter(db, { chapterId: 'ch_1', idx: 1, content: CLEAN, status: 'canonical' });
    await seedChapter(db, { chapterId: 'ch_2', idx: 2, content: CLEAN, status: 'canonical' });

    const result = await scanWork(db, 'w_1', RULEBOOK);
    expect(result.scanned).toBe(2);
    expect(result.findings).toHaveLength(0);
  });

  it('AI 味超标的章节会被列出，且带章节号', async () => {
    const db = await setup();
    await seedChapter(db, { chapterId: 'ch_1', idx: 1, content: CLEAN, status: 'canonical' });
    await seedChapter(db, { chapterId: 'ch_2', idx: 2, content: DIRTY, status: 'canonical' });

    const result = await scanWork(db, 'w_1', RULEBOOK);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].idx).toBe(2);
    expect(result.findings[0].failures.some((failure) => failure.code === 'H004')).toBe(true);
  });

  it('扫描不修改章节状态', async () => {
    const db = await setup();
    await seedChapter(db, { chapterId: 'ch_1', idx: 1, content: DIRTY, status: 'canonical' });

    await scanWork(db, 'w_1', RULEBOOK);
    const row = (await db.select().from(chapters).where(eq(chapters.id, 'ch_1')))[0];
    expect(row.status).toBe('canonical');
  });
});