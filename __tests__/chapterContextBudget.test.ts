import { describe, expect, it } from 'vitest';
import { chapters, entities, works } from '@/db/schema';
import { buildChapterContext } from '@/domain/services/chapterContext';
import { createTestDb } from './helpers/testDb';

async function seed(db: Awaited<ReturnType<typeof createTestDb>>['db'], entityCount: number) {
  await db.insert(works).values({ id: 'w_ctx', title: '渡口纪事', createdAt: 1, updatedAt: 1 });
  await db.insert(chapters).values({ id: 'c_ctx', workId: 'w_ctx', idx: 1, status: 'planned' });
  const rows = Array.from({ length: entityCount }, (_, index) => ({
    id: `ent_${index}`,
    workId: 'w_ctx',
    kind: 'character',
    name: `角色${index}`,
    profileJson: JSON.stringify({ 身份: `路人${index}`, 欲望: '回家' }),
  }));
  if (rows.length > 0) await db.insert(entities).values(rows);
}

describe('上下文组装', () => {
  it('九段标题各出现一次，预算内', async () => {
    const { db } = await createTestDb();
    await seed(db, 3);
    const result = await buildChapterContext({
      db,
      workId: 'w_ctx',
      chapterId: 'c_ctx',
      chapterIdx: 1,
      targetWords: 800,
      contextWindow: 8000,
    });
    for (const title of [
      '世界硬规则（不可违反）',
      '本章生成契约（起草前先锁定）',
      '本章蓝图（按此执行）',
      '当前事实快照（事实以此为准）',
      '待收伏笔（本章优先处理）',
      '前情摘要（仅用于衔接，不是事实源）',
      '上一章结尾（只用于语气衔接）',
      '角色已发生事件（续写不得改变）',
      '历史语义线索（仅供核对，不是事实源）',
      '参考写作规则（只借鉴方法）',
    ]) {
      const hits = result.text.split(title).length - 1;
      expect(hits).toBe(1);
    }
    expect(result.estimatedTokens).toBeLessThanOrEqual(result.budget + 1);
  });

  it('实体很多时也压回预算内', async () => {
    const { db } = await createTestDb();
    await seed(db, 60);
    const result = await buildChapterContext({
      db,
      workId: 'w_ctx',
      chapterId: 'c_ctx',
      chapterIdx: 1,
      targetWords: 1200,
      contextWindow: 4000,
    });
    expect(result.overBudget).toBe(false);
    expect(result.estimatedTokens).toBeLessThanOrEqual(result.budget + 1);
    // 快照只装「必须出场 + 最近状态」的实体，而不是全量实体。
    const snapshot = result.sections.find((section) => section.key === 'snapshot');
    expect(snapshot?.tokens ?? 0).toBeLessThan(result.budget * 0.6);
  });
});
