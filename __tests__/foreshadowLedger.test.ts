import { describe, expect, it } from 'vitest';
import {
  pickContextForeshadows,
  rankDueForeshadows,
  summarizeForeshadowHealth,
  batchResolveForeshadows,
} from '@/domain/services/foreshadowLedger';
import { foreshadows, works } from '@/db/schema';
import { createTestDb } from './helpers/testDb';

function row(code: string, setup: number, tier = 2, status = 'open', note = '', payoff: number | null = null) {
  return {
    id: `fs_${code}`, workId: 'w', code, tier, setupChapterIdx: setup,
    payoffChapterIdx: payoff, status, note: note || `线索${code}`,
  } as never;
}

describe('伏笔排序', () => {
  it('逾期优先，其次章龄，再 tier', () => {
    const rows = [row('A', 95), row('B', 50, 3), row('C', 60, 1), row('D', 85)];
    const due = rankDueForeshadows(rows, { chapterIdx: 100, ageLimit: 10, limit: 3 });
    // B 章龄 50 最老 → 第一；C 章龄 40；D 章龄 15（A 章龄 5 被 limit 截掉）
    expect(due.map((r) => r.code)).toEqual(['B', 'C', 'D']);
  });

  it('已收/已弃不出现在待收队列', () => {
    const rows = [row('X', 10, 2, 'paid', '', 20), row('Y', 10, 2, 'dropped'), row('Z', 10)];
    const due = rankDueForeshadows(rows, { chapterIdx: 100, limit: 5 });
    expect(due.map((r) => r.code)).toEqual(['Z']);
  });

  it('尚未到埋设章的伏笔不计入', () => {
    const rows = [row('F', 200)];
    expect(rankDueForeshadows(rows, { chapterIdx: 100 })).toHaveLength(0);
  });
});

describe('健康度口径', () => {
  it('有埋设章且未收 = 未收；paid 才算已收', () => {
    const rows = [
      row('A', 1), row('B', 5, 2, 'paid', '', 40), row('C', 90), row('D', 2, 2, 'dropped'),
      row('E', 3, 2, 'open'),
    ];
    const health = summarizeForeshadowHealth(rows, 100, 10);
    expect(health.total).toBe(5);
    expect(health.pending).toBe(3); // A / C / E
    expect(health.paid).toBe(1);
    expect(health.dropped).toBe(1);
    // C 埋于 90、当前 100 → 章龄 10，已达到 ageLimit，与 A / E 同属逾期
    expect(health.overdue).toBe(3);
    expect(health.oldestPendingAge).toBe(99);
  });

  it('近 20 章新增与回收可观测', () => {
    const rows = [row('A', 95), row('B', 50, 2, 'paid', '', 95)];
    const health = summarizeForeshadowHealth(rows, 100, 10);
    expect(health.recentSetups).toBe(1);
    expect(health.recentPayoffs).toBe(1);
  });
});

describe('上下文筛选', () => {
  it('只放待收 + 近期新埋，不含已收', () => {
    const rows = [
      row('OLD1', 1), row('OLD2', 5), row('OLD3', 30), row('NEW1', 99), row('NEW2', 100),
      row('PAID', 10, 2, 'paid', '', 20),
    ];
    const picked = pickContextForeshadows(rows, 100, 4);
    expect(picked.length).toBeLessThanOrEqual(4);
    expect(picked.some((r) => r.code === 'PAID')).toBe(false);
    // 最老的必须入选
    expect(picked.some((r) => r.code === 'OLD1')).toBe(true);
  });
});

describe('批量回收', () => {
  it('recongnize 已存在的 code，返回缺失清单', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w', title: 't', hardRulesJson: '[]', targetWordsPerChapter: 300, createdAt: 1, updatedAt: 1 });
    await db.insert(foreshadows).values([
      { id: 'f1', workId: 'w', code: 'FS-1', tier: 2, status: 'open', setupChapterIdx: 1, note: 'a' },
      { id: 'f2', workId: 'w', code: 'FS-2', tier: 2, status: 'open', setupChapterIdx: 2, note: 'b' },
    ]);
    const result = await batchResolveForeshadows(db, { workId: 'w', codes: ['FS-1', 'FS-X'], action: 'payoff', chapterIdx: 10 });
    expect(result.updated).toBe(1);
    expect(result.missing).toEqual(['FS-X']);
    const rows = await db.select().from(foreshadows);
    expect(rows.find((r) => r.code === 'FS-1')!.status).toBe('paid');
    expect(rows.find((r) => r.code === 'FS-2')!.status).toBe('open');
  });
});
