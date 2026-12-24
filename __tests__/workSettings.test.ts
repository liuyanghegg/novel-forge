import { describe, expect, it } from 'vitest';
import { getWork, updateWorkSettings } from '@/db/repos/works';
import { createTestDb } from './helpers/testDb';
import { works } from '@/db/schema';

async function setup() {
  const { db } = await createTestDb();
  await db.insert(works).values({
    id: 'w_1',
    title: '旧标题',
    genre: 'xuanhuan',
    hardRulesJson: '[]',
    targetWordsPerChapter: 3000,
    createdAt: 1,
    updatedAt: 1,
  });
  return db;
}

describe('updateWorkSettings', () => {
  it('只更新传入字段，其余保持原值', async () => {
    const db = await setup();

    await updateWorkSettings(db, 'w_1', { premise: '书生在渡口讨生活' });

    const work = await getWork(db, 'w_1');
    expect(work?.premise).toBe('书生在渡口讨生活');
    expect(work?.title).toBe('旧标题');
    expect(work?.genre).toBe('xuanhuan');
    expect(work?.targetWordsPerChapter).toBe(3000);
  });

  it('硬规则以 JSON 数组落库', async () => {
    const db = await setup();

    await updateWorkSettings(db, 'w_1', {
      hardRules: ['没有修真元素', '不出现现代器物'],
      targetWords: 1200,
      genre: '古风',
    });

    const work = await getWork(db, 'w_1');
    expect(JSON.parse(work?.hardRulesJson ?? '[]')).toEqual(['没有修真元素', '不出现现代器物']);
    expect(work?.targetWordsPerChapter).toBe(1200);
    expect(work?.genre).toBe('古风');
  });
});