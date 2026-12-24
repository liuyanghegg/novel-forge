import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  chapterBlueprints,
  chapterRevisions,
  chapters,
  entities,
  entityStates,
  foreshadows,
  notes,
  volumes,
  works,
  workStates,
} from '@/db/schema';
import { deleteWork } from '@/db/repos/works';
import { createTestDb } from './helpers/testDb';

describe('删作品不留孤儿行', () => {
  it('子表按父 id 逐表清空（不是只删 workId 行）', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_o', title: '孤儿', createdAt: 1, updatedAt: 1 });
    await db.insert(volumes).values({ id: 'v_o', workId: 'w_o', idx: 1, title: '第一卷' });
    await db.insert(chapters).values({ id: 'c_o', workId: 'w_o', idx: 1, status: 'planned' });
    await db.insert(chapterBlueprints).values({
      id: 'bp_o',
      chapterId: 'c_o',
      version: 1,
      goal: '目标',
      sceneBeatsJson: JSON.stringify(['a']),
      isActive: 1,
      createdAt: 1,
    });
    await db.insert(chapterRevisions).values({
      id: 'rev_o',
      chapterId: 'c_o',
      version: 1,
      content: '正文',
      contentHash: 'h',
      source: 'draft',
      createdAt: 1,
    });
    await db.insert(entities).values({ id: 'ent_o', workId: 'w_o', kind: 'character', name: '沈舟' });
    await db.insert(entityStates).values({
      id: 'es_o',
      entityId: 'ent_o',
      dim: 'state',
      field: '处境',
      valueJson: '"摆渡"',
      chapterIdx: 1,
      updatedAt: 1,
    });
    await db.insert(foreshadows).values({ id: 'fs_o', workId: 'w_o', code: 'F1' });
    await db.insert(notes).values({
      id: 'n_o',
      workId: 'w_o',
      scope: 'work',
      level: 'chapter',
      content: '摘要',
    });
    await db.insert(workStates).values({
      id: 'ws_o',
      workId: 'w_o',
      key: 'timeline',
      valueJson: '{"day":1}',
      chapterIdx: 1,
      updatedAt: 1,
    });

    await deleteWork(db, 'w_o');

    const byChapter = async (
      table: typeof chapterRevisions | typeof chapterBlueprints
    ): Promise<number> => {
      const rows = await db.select().from(table).where(eq(table.chapterId, 'c_o'));
      return rows.length;
    };
    expect(await byChapter(chapterRevisions)).toBe(0);
    expect(await byChapter(chapterBlueprints)).toBe(0);

    const stateRows = await db.select().from(entityStates).where(eq(entityStates.entityId, 'ent_o'));
    expect(stateRows).toHaveLength(0);

    expect(await db.select().from(foreshadows).where(eq(foreshadows.workId, 'w_o'))).toHaveLength(0);
    expect(await db.select().from(notes).where(eq(notes.workId, 'w_o'))).toHaveLength(0);
    expect(await db.select().from(workStates).where(eq(workStates.workId, 'w_o'))).toHaveLength(0);
    expect(await db.select().from(entities).where(eq(entities.workId, 'w_o'))).toHaveLength(0);
    expect(await db.select().from(chapters).where(eq(chapters.workId, 'w_o'))).toHaveLength(0);
    expect(await db.select().from(volumes).where(eq(volumes.workId, 'w_o'))).toHaveLength(0);
    expect(await db.select().from(works).where(eq(works.id, 'w_o'))).toHaveLength(0);
  });
});