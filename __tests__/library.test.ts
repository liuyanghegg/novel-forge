import { describe, expect, it } from 'vitest';
import { chapters, entities, foreshadows, works } from '@/db/schema';
import { findChapterForLibraryEntry, listLibraryEntries } from '@/domain/services/library';
import { createTestDb } from './helpers/testDb';

describe('统一故事资料库', () => {
  it('聚合人物档案与伏笔，并保留章节关联', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_lib', title: '资料测试', createdAt: 1, updatedAt: 1 });
    await db.insert(chapters).values({ id: 'c_lib', workId: 'w_lib', idx: 1, title: '渡口', status: 'canonical' });
    await db.insert(entities).values({
      id: 'e_lib', workId: 'w_lib', kind: 'character', name: '沈舟', firstChapterIdx: 1,
      profileJson: JSON.stringify({ desire: '找回旧船', fear: '怕水' }),
    });
    await db.insert(foreshadows).values({
      id: 'fs_lib', workId: 'w_lib', code: 'FS-01', status: 'open', setupChapterIdx: 1, note: '船底藏物',
    });
    const entries = await listLibraryEntries(db, 'w_lib');
    expect(entries).toHaveLength(2);
    expect(entries[0].summary).toContain('找回旧船');
    expect(entries[0].summary).toContain('怕水');
    expect(entries[1].kind).toBe('foreshadow');
    expect(await findChapterForLibraryEntry(db, 'w_lib', entries[1].firstChapterIdx)).toEqual({ id: 'c_lib', idx: 1 });
  });

  it('无关联章节时返回 null', async () => {
    const { db } = await createTestDb();
    expect(await findChapterForLibraryEntry(db, 'w_missing', null)).toBeNull();
  });
});
