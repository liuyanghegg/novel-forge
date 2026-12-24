import { describe, expect, it } from 'vitest';
import { chapterCosts, works } from '@/db/schema';
import { estimateCost, formatCostReport } from '@/domain/services/cost';
import { createTestDb } from './helpers/testDb';

async function seed(costs: { idx: number; input: number; output: number; ms: number; attempts: number }[]) {
  const { db } = await createTestDb();
  await db.insert(works).values({ id: 'w_cost', title: '成本', createdAt: 1, updatedAt: 1 });
  for (const cost of costs) {
    await db.insert(chapterCosts).values({
      id: `cost_${cost.idx}`,
      workId: 'w_cost',
      chapterId: `c_${cost.idx}`,
      chapterIdx: cost.idx,
      inputTokens: cost.input,
      outputTokens: cost.output,
      attempts: cost.attempts,
      durationMs: cost.ms,
      createdAt: cost.idx,
    });
  }
  return db;
}

describe('成本汇总', () => {
  it('没有记录时全为 0', async () => {
    const { db } = await createTestDb();
    const summary = await estimateCost(db, 'w_none');
    expect(summary.chapters).toBe(0);
    expect(summary.alerts).toEqual([]);
    expect(summary.slowest).toBeNull();
  });

  it('汇总 tokens、平均耗时与最慢章', async () => {
    const db = await seed([
      { idx: 1, input: 3000, output: 2200, ms: 90_000, attempts: 1 },
      { idx: 2, input: 3500, output: 2500, ms: 150_000, attempts: 2 },
    ]);
    const summary = await estimateCost(db, 'w_cost');
    expect(summary.chapters).toBe(2);
    expect(summary.inputTokens).toBe(6500);
    expect(summary.outputTokens).toBe(4700);
    expect(summary.totalTokens).toBe(11_200);
    expect(summary.avgDurationMs).toBe(120_000);
    expect(summary.avgAttempts).toBe(1.5);
    expect(summary.slowest).toEqual({ chapterIdx: 2, durationMs: 150_000 });
    expect(summary.alerts).toEqual([]);
  });

  it('超单章耗时与总 token 预算时给出告警', async () => {
    const db = await seed([
      { idx: 1, input: 20_000, output: 20_000, ms: 300_000, attempts: 1 },
      { idx: 2, input: 20_000, output: 20_000, ms: 300_000, attempts: 1 },
    ]);
    const summary = await estimateCost(db, 'w_cost');
    expect(summary.alerts.length).toBe(2);
    expect(summary.alerts.some((item) => item.includes('单章'))).toBe(true);
    expect(summary.alerts.some((item) => item.includes('token'))).toBe(true);
  });

  it('报告含逐章表格与合计', async () => {
    const db = await seed([{ idx: 1, input: 3000, output: 2200, ms: 90_000, attempts: 1 }]);
    const report = await formatCostReport(db, 'w_cost', '夜渡');
    expect(report).toContain('# 夜渡 · 成本报告');
    expect(report).toContain('| 1 | 3000 | 2200 | 90.0s | 1 |');
    expect(report).toContain('合计：1 章 / 5200 tokens');
  });
});