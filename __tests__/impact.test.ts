import { describe, expect, it } from 'vitest';
import { analyzeImpact } from '@/domain/services/impact';
import { chapterRevisions, chapters, entities, works } from '@/db/schema';
import { createTestDb } from './helpers/testDb';

async function setup() {
  const { db } = await createTestDb();
  await db.insert(works).values({ id: 'w_1', title: '渡口纪事', createdAt: 1, updatedAt: 1 });
  await db.insert(entities).values({
    id: 'ent_zhang',
    workId: 'w_1',
    kind: 'character',
    name: '张三',
    aliasesJson: '["三哥"]',
    isCanonical: 1,
  });
  await db.insert(chapters).values([
    { id: 'ch_1', workId: 'w_1', idx: 1, title: '第1章', status: 'canonical' },
    { id: 'ch_2', workId: 'w_1', idx: 2, title: '第2章', status: 'canonical' },
  ]);
  await db.insert(chapterRevisions).values([
    {
      id: 'rev_1',
      chapterId: 'ch_1',
      version: 1,
      content: '张三踏进渡口，雨还没停。',
      contentHash: 'h1',
      source: 'writer',
      createdAt: 1,
    },
    {
      id: 'rev_2',
      chapterId: 'ch_2',
      version: 1,
      content: '三哥在渡口遇见旧识。',
      contentHash: 'h2',
      source: 'writer',
      createdAt: 2,
    },
  ]);
  await db.update(chapters).set({ canonicalRevisionId: 'rev_1' }).where((await import('drizzle-orm')).eq(chapters.id, 'ch_1'));
  const { eq } = await import('drizzle-orm');
  await db.update(chapters).set({ canonicalRevisionId: 'rev_2' }).where(eq(chapters.id, 'ch_2'));
  return db;
}

describe('analyzeImpact', () => {
  it('改实体后，正文提到主名或别名的章节都受影响', async () => {
    const db = await setup();
    const findings = await analyzeImpact(db, 'w_1', { entityIds: ['ent_zhang'] });

    expect(findings.map((item) => item.idx)).toEqual([1, 2]);
    expect(findings[0].reasons.some((reason) => reason.kind === 'entity_mentioned')).toBe(true);
    expect(findings[1].reasons.some((reason) => reason.kind === 'entity_mentioned')).toBe(true);
  });

  it('状态从第 1 章变更后，第 2 章会带上“快照基于旧状态”', async () => {
    const db = await setup();
    const findings = await analyzeImpact(db, 'w_1', {
      entityIds: ['ent_zhang'],
      stateChangedAtChapterIdx: 1,
    });

    const second = findings.find((item) => item.idx === 2);
    expect(second?.reasons.some((reason) => reason.kind === 'state_changed_before')).toBe(true);
  });

  it('蓝图变更只命中该章', async () => {
    const db = await setup();
    const findings = await analyzeImpact(db, 'w_1', { blueprintChapterId: 'ch_2' });

    expect(findings).toHaveLength(1);
    expect(findings[0].idx).toBe(2);
    expect(findings[0].reasons[0].kind).toBe('blueprint_changed');
  });

  it('没有变更时返回空列表', async () => {
    const db = await setup();
    expect(await analyzeImpact(db, 'w_1', {})).toHaveLength(0);
  });
});