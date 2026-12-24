import { describe, expect, it } from 'vitest';
import { chapterCosts, works } from '@/db/schema';
import { estimateCost, formatCostReport } from '@/domain/services/cost';
import { exportFileName } from '@/domain/export/text';
import { findingSignature } from '@/domain/services/exemptions';
import { createTestDb } from './helpers/testDb';

describe('覆盖补充 2', () => {
  it('签名对空 field 稳定', () => {
    expect(findingSignature({ code: 'H005' })).toBe(findingSignature({ code: 'H005' }));
  });

  it('导出文件名保留中文', () => {
    expect(exportFileName('夜渡无归人', 'epub')).toBe('夜渡无归人.epub');
  });

  it('自定义更严阈值时给出告警', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_strict', title: '严格', createdAt: 1, updatedAt: 1 });
    await db.insert(chapterCosts).values({
      id: 'cs1',
      workId: 'w_strict',
      chapterId: 'c1',
      chapterIdx: 1,
      inputTokens: 100,
      outputTokens: 200,
      attempts: 1,
      durationMs: 60_000,
      createdAt: 1,
    });
    const summary = await estimateCost(db, 'w_strict', { maxChapterMs: 30_000, tokensPerChapter: 100 });
    expect(summary.alerts.length).toBe(2);
  });

  it('报告在超阈值时包含告警段', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_alert', title: '告警', createdAt: 1, updatedAt: 1 });
    await db.insert(chapterCosts).values({
      id: 'ca1',
      workId: 'w_alert',
      chapterId: 'c1',
      chapterIdx: 1,
      inputTokens: 0,
      outputTokens: 0,
      attempts: 1,
      durationMs: 600_000,
      createdAt: 1,
    });
    const report = await formatCostReport(db, 'w_alert');
    expect(report).toContain('## 告警');
    expect(report).toContain('超过单章');
  });
});