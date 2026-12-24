import { describe, expect, it } from 'vitest';
import { chapters, works, workStates } from '@/db/schema';
import { consistencyCheck } from '@/domain/services/consistency';
import { createTestDb } from './helpers/testDb';

describe('N002 时间槽校验', () => {
  it('非法时间槽给 warning，合法时不报', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_slot', title: '时间槽', createdAt: 1, updatedAt: 1 });
    await db.insert(chapters).values({ id: 'c_slot', workId: 'w_slot', idx: 1, status: 'planned' });
    await db.insert(workStates).values([
      {
        id: 'ws_a',
        workId: 'w_slot',
        key: 'timeline',
        valueJson: '{"day":1,"slot":"夜"}',
        chapterIdx: 1,
        updatedAt: 1,
      },
      {
        id: 'ws_b',
        workId: 'w_slot',
        key: 'timeline',
        valueJson: '{"day":1,"slot":"半夜三点"}',
        chapterIdx: 2,
        updatedAt: 2,
      },
    ]);

    const issues = await consistencyCheck(db, 'w_slot');
    const slotIssues = issues.filter((item) => item.message.includes('时间槽'));
    expect(slotIssues).toHaveLength(1);
    expect(slotIssues[0].severity).toBe('warning');
    expect(slotIssues[0].chapterIdx).toBe(2);
  });
});