import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { chapterRevisions, chapters, entities, works } from '@/db/schema';
import { exportBackup, importBackup } from '@/domain/services/backup';
import { createTestDb } from './helpers/testDb';

describe('本地备份与恢复', () => {
  it('导出→恢复后逐表一致', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({
      id: 'w_bk',
      title: '夜渡无归人',
      genre: '悬疑',
      goal: '写完三卷',
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert(chapters).values({
      id: 'c_bk',
      workId: 'w_bk',
      idx: 1,
      title: '夜船初渡',
      status: 'canonical',
      currentRevisionId: 'rev_bk',
    });
    await db.insert(chapterRevisions).values({
      id: 'rev_bk',
      chapterId: 'c_bk',
      version: 1,
      content: '沈舟接手渡口。',
      contentHash: 'h',
      source: 'draft',
      createdAt: 1,
    });
    await db.insert(entities).values({
      id: 'ent_bk',
      workId: 'w_bk',
      kind: 'character',
      name: '沈舟',
    });

    const json = await exportBackup(db, 'w_bk');
    expect(json).toContain('夜渡无归人');

    // 模拟换设备/清库：直接删表数据
    await db.delete(chapterRevisions).where(eq(chapterRevisions.chapterId, 'c_bk'));
    await db.delete(chapters).where(eq(chapters.workId, 'w_bk'));
    await db.delete(entities).where(eq(entities.workId, 'w_bk'));
    await db.delete(works).where(eq(works.id, 'w_bk'));
    expect(await db.select().from(works)).toHaveLength(0);

    const result = await importBackup(db, json);
    expect(result.workId).toBe('w_bk');
    expect(result.restored.works).toBe(1);
    expect(result.restored.chapters).toBe(1);

    const workRows = await db.select().from(works).where(eq(works.id, 'w_bk'));
    expect(workRows[0]?.title).toBe('夜渡无归人');
    expect(workRows[0]?.goal).toBe('写完三卷');

    const chapterRows = await db.select().from(chapters).where(eq(chapters.workId, 'w_bk'));
    expect(chapterRows).toHaveLength(1);
    const revRows = await db
      .select()
      .from(chapterRevisions)
      .where(eq(chapterRevisions.chapterId, 'c_bk'));
    expect(revRows[0]?.content).toBe('沈舟接手渡口。');
    const entityRows = await db.select().from(entities).where(eq(entities.workId, 'w_bk'));
    expect(entityRows[0]?.name).toBe('沈舟');
  });

  it('备份内含空作品结构时导入仍成功', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_empty_bk', title: '空书', createdAt: 1, updatedAt: 1 });
    const json = await exportBackup(db, 'w_empty_bk');
    const result = await importBackup(db, json);
    expect(result.workId).toBe('w_empty_bk');
    expect(result.restored.chapters).toBe(0);
  });

  it('坏 JSON 与错误版本都拒绝', async () => {
    const { db } = await createTestDb();
    await expect(importBackup(db, '不是 json')).rejects.toThrow('不是合法 JSON');
    await expect(importBackup(db, JSON.stringify({ version: 2 }))).rejects.toThrow('版本不支持');
  });
});