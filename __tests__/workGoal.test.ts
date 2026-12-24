import { describe, expect, it } from 'vitest';
import { getWork, updateWorkSettings } from '@/db/repos/works';
import { works } from '@/db/schema';
import { createTestDb } from './helpers/testDb';

describe('本书目标持久化', () => {
  it('保存后重读保持，暂停位与清除都生效', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_goal', title: '渡口纪事', createdAt: 1, updatedAt: 1 });

    await updateWorkSettings(db, 'w_goal', { goal: '写完三卷', goalPaused: 0 });
    let row = await getWork(db, 'w_goal');
    expect(row?.goal).toBe('写完三卷');
    expect(row?.goalPaused).toBe(0);

    await updateWorkSettings(db, 'w_goal', { goalPaused: 1 });
    row = await getWork(db, 'w_goal');
    expect(row?.goal).toBe('写完三卷');
    expect(row?.goalPaused).toBe(1);

    await updateWorkSettings(db, 'w_goal', { goal: '', goalPaused: 0 });
    row = await getWork(db, 'w_goal');
    expect(row?.goal).toBe('');
    expect(row?.goalPaused).toBe(0);
  });
});