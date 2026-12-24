import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { chapterBlueprints, chapters, works } from '@/db/schema';
import { registerCoreTools } from '@/agent/tools/defs';
import { getTool } from '@/agent/tools/registry';
import { createTestDb } from './helpers/testDb';

async function setup() {
  const { db } = await createTestDb();
  await db.insert(works).values({ id: 'w_bp', title: '幂等', createdAt: 1, updatedAt: 1 });
  await db.insert(chapters).values({ id: 'c_bp', workId: 'w_bp', idx: 1, status: 'planned' });
  registerCoreTools();
  return db;
}

describe('工具幂等', () => {
  it('重复写蓝图只保留一个 active，版本递增', async () => {
    const db = await setup();
    const tool = getTool('write_blueprint')!;
    const ctx = { db, workId: 'w_bp', chapterId: 'c_bp', role: 'planner', now: () => 1_000 } as never;

    await tool.execute({ goal: '第一版目标', scene_beats: [{ beat: '渡口遇袭' }] }, ctx);
    await tool.execute({ goal: '第二版目标', scene_beats: [{ beat: '旧账浮出' }] }, ctx);

    const rows = await db
      .select()
      .from(chapterBlueprints)
      .where(eq(chapterBlueprints.chapterId, 'c_bp'));

    expect(rows.filter((row) => row.isActive === 1)).toHaveLength(1);
    expect(rows.find((row) => row.isActive === 1)?.goal).toBe('第二版目标');
    expect(Math.max(...rows.map((row) => row.version))).toBe(2);
  });

  it('缺参数被 schema 拒绝，不产生新版本', async () => {
    const db = await setup();
    const tool = getTool('write_blueprint')!;
    const parsed = tool.inputSchema.safeParse({ goal: '', scene_beats: [] });
    expect(parsed.success).toBe(false);
    const rows = await db
      .select()
      .from(chapterBlueprints)
      .where(eq(chapterBlueprints.chapterId, 'c_bp'));
    expect(rows).toHaveLength(0);
  });
});