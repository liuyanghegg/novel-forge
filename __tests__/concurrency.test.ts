import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { chapterBlueprints, chapterRevisions, chapters, works } from '@/db/schema';
import { registerCoreTools } from '@/agent/tools/defs';
import { getTool } from '@/agent/tools/registry';
import { createTestDb } from './helpers/testDb';

async function setup() {
  const { db } = await createTestDb();
  await db.insert(works).values({ id: 'w_cc', title: '并发', createdAt: 1, updatedAt: 1 });
  await db.insert(chapters).values({ id: 'c_cc', workId: 'w_cc', idx: 1, status: 'planned' });
  await db.insert(chapterBlueprints).values({
    id: 'bp_cc',
    chapterId: 'c_cc',
    version: 1,
    goal: '目标',
    sceneBeatsJson: JSON.stringify(['a']),
    targetWords: 300,
    isActive: 1,
    createdAt: 1,
  });
  registerCoreTools();
  return db;
}

const changes = JSON.stringify({
  chapter_id: 'c_cc',
  fact_updates: [],
  foreshadow_actions: [],
  new_entities: [],
  conflict_updates: [],
  time_advance: {},
});

describe('并发写章节', () => {
  it('两次并发落库版本不重复，currentRevisionId 唯一指向', async () => {
    const db = await setup();
    const tool = getTool('write_chapter_draft')!;
    const ctx = { db, workId: 'w_cc', chapterId: 'c_cc', role: 'writer', now: () => 3_000 } as never;

    await Promise.all([
      tool.execute({ content: '甲版本正文。'.repeat(30), changes_raw: changes }, ctx),
      tool.execute({ content: '乙版本正文。'.repeat(30), changes_raw: changes }, ctx),
    ]);

    const revisions = await db
      .select()
      .from(chapterRevisions)
      .where(eq(chapterRevisions.chapterId, 'c_cc'));
    expect(revisions).toHaveLength(2);
    expect(new Set(revisions.map((row) => row.version)).size).toBe(2);

    const rows = await db.select().from(chapters).where(eq(chapters.id, 'c_cc'));
    const pointing = revisions.filter((row) => row.id === rows[0].currentRevisionId);
    expect(pointing).toHaveLength(1);
    expect(rows[0].wordCount ?? 0).toBeGreaterThan(0);
  });

  it('同章重复写蓝图：并发后仍只有一个 active', async () => {
    const db = await setup();
    const tool = getTool('write_blueprint')!;
    const ctx = { db, workId: 'w_cc', chapterId: 'c_cc', role: 'planner', now: () => 4_000 } as never;

    await Promise.all([
      tool.execute({ goal: 'A 目标', scene_beats: [{ beat: 'a' }] }, ctx),
      tool.execute({ goal: 'B 目标', scene_beats: [{ beat: 'b' }] }, ctx),
    ]);

    const rows = await db
      .select()
      .from(chapterBlueprints)
      .where(eq(chapterBlueprints.chapterId, 'c_cc'));
    expect(rows.filter((row) => row.isActive === 1)).toHaveLength(1);
  });
});