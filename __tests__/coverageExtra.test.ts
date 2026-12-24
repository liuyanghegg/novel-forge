import { describe, expect, it } from 'vitest';
import { chapterCosts, works } from '@/db/schema';
import { estimateCost, formatCostReport } from '@/domain/services/cost';
import { consistencyCheck } from '@/domain/services/consistency';
import { buildTxt } from '@/domain/export/text';
import { listZipEntries, zipStore } from '@/domain/export/zip';
import { findingSignature } from '@/domain/services/exemptions';
import { createTestDb } from './helpers/testDb';

const encoder = new TextEncoder();

describe('覆盖补充', () => {
  it('30 章成本汇总与阈值判断', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_30', title: '三十章', createdAt: 1, updatedAt: 1 });
    for (let idx = 1; idx <= 30; idx += 1) {
      await db.insert(chapterCosts).values({
        id: `c30_${idx}`,
        workId: 'w_30',
        chapterId: `ch_${idx}`,
        chapterIdx: idx,
        inputTokens: 4000,
        outputTokens: 3000,
        attempts: 1,
        durationMs: 120_000,
        createdAt: idx,
      });
    }
    const summary = await estimateCost(db, 'w_30');
    expect(summary.chapters).toBe(30);
    expect(summary.totalTokens).toBe(30 * 7000);
    expect(summary.alerts).toEqual([]);
    const report = await formatCostReport(db, 'w_30', '三十章');
    expect(report).not.toContain('## 告警');
    expect(report).toContain('合计：30 章 / 210000 tokens');
  });

  it('无章节作品的一致性检查返回空', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_empty_c', title: '空', createdAt: 1, updatedAt: 1 });
    expect(await consistencyCheck(db, 'w_empty_c')).toEqual([]);
  });

  it('txt 章节之间保留空行分隔', () => {
    const text = buildTxt({
      title: '书',
      chapters: [
        { idx: 1, title: '一', content: '甲。' },
        { idx: 2, title: '二', content: '乙。' },
      ],
    });
    expect(text).toContain('甲。\n\n\n第2章 二');
  });

  it('豁免签名对不同 code 不同', () => {
    expect(findingSignature({ code: 'G006', field: 'content' })).not.toBe(
      findingSignature({ code: 'H005', field: 'content' })
    );
  });

  it('zip 支持空内容条目', () => {
    const bytes = zipStore([
      { name: 'mimetype', data: encoder.encode('application/epub+zip') },
      { name: 'OEBPS/empty.xhtml', data: new Uint8Array() },
    ]);
    expect(listZipEntries(bytes)).toContain('OEBPS/empty.xhtml');
  });
});