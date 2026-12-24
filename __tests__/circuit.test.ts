import { describe, expect, it } from 'vitest';
import { chapters, gateReports, works } from '@/db/schema';
import { isCircuitOpen } from '@/domain/gates/qaQueue';
import { createTestDb } from './helpers/testDb';

async function seed() {
  const { db } = await createTestDb();
  await db.insert(works).values({ id: 'w_cb', title: '熔断', createdAt: 1, updatedAt: 1 });
  await db.insert(chapters).values({ id: 'c_cb', workId: 'w_cb', idx: 1, status: 'planned' });
  return db;
}

async function addReport(
  db: Awaited<ReturnType<typeof seed>>,
  id: string,
  passed: number,
  createdAt: number
) {
  await db.insert(gateReports).values({
    id,
    chapterId: 'c_cb',
    phase: 'heavy',
    passed,
    failuresJson: passed ? null : JSON.stringify([{ code: 'H004', message: 'AI 味超阈值' }]),
    createdAt,
  });
}

describe('熔断判断', () => {
  it('最近三次重量门禁全失败才打开', async () => {
    const db = await seed();
    expect(await isCircuitOpen(db, 'w_cb')).toBe(false);

    await addReport(db, 'g1', 0, 1);
    await addReport(db, 'g2', 0, 2);
    expect(await isCircuitOpen(db, 'w_cb')).toBe(false);

    await addReport(db, 'g3', 0, 3);
    expect(await isCircuitOpen(db, 'w_cb')).toBe(true);

    await addReport(db, 'g4', 1, 4);
    expect(await isCircuitOpen(db, 'w_cb')).toBe(false);
  });

  it('其他作品不影响本作品', async () => {
    const db = await seed();
    await addReport(db, 'g5', 0, 1);
    await db.insert(works).values({ id: 'w_other', title: '别的', createdAt: 1, updatedAt: 1 });
    expect(await isCircuitOpen(db, 'w_other')).toBe(false);
  });
});