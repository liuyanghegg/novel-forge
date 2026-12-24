import { describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { entities, entityStates, foreshadows, works } from '@/db/schema';
import {
  saveEntityProfile,
  saveEntityState,
  saveForeshadowStatus,
  saveHardRules,
} from '@/db/repos/dimensionEdit';
import { createTestDb } from './helpers/testDb';

async function setup() {
  const { db } = await createTestDb();
  await db.insert(works).values({
    id: 'w_edit',
    title: '渡口',
    hardRulesJson: '["旧规则"]',
    createdAt: 1,
    updatedAt: 1,
  });
  await db.insert(entities).values({
    id: 'ent_1',
    workId: 'w_edit',
    kind: 'character',
    name: '沈舟',
    aliasesJson: '["阿舟"]',
    profileJson: JSON.stringify({ 身份: '船工' }),
  });
  await db.insert(foreshadows).values({
    id: 'f_1',
    workId: 'w_edit',
    code: 'FS-001',
    tier: 2,
    status: 'open',
  });
  return db;
}

describe('维度编辑', () => {
  it('追加状态会按章节版本化', async () => {
    const db = await setup();
    await saveEntityState(db, {
      workId: 'w_edit',
      entityId: 'ent_1',
      dim: 'state',
      field: 'state',
      value: '在渡口摆渡为生',
      chapterIdx: 3,
      reason: '手动修改',
    });
    const rows = await db
      .select()
      .from(entityStates)
      .where(and(eq(entityStates.entityId, 'ent_1'), eq(entityStates.field, 'state')));
    expect(rows).toHaveLength(1);
    expect(rows[0].chapterIdx).toBe(3);
    expect(rows[0].valueJson).toContain('摆渡');
  });

  it('拒绝写不属于该作品的实体', async () => {
    const db = await setup();
    await expect(
      saveEntityState(db, {
        workId: 'w_other',
        entityId: 'ent_1',
        dim: 'state',
        field: 'state',
        value: 'x',
        chapterIdx: 1,
        reason: 'test',
      })
    ).rejects.toThrow();
  });

  it('改档案：名字、别名与档案字段', async () => {
    const db = await setup();
    await saveEntityProfile(db, 'w_edit', 'ent_1', {
      name: '沈舟改名',
      aliases: ['阿舟', '舟哥'],
      profile: { 身份: '摆渡人', 处境: '夜里出船' },
    });
    const rows = await db.select().from(entities).where(eq(entities.id, 'ent_1'));
    expect(rows[0].name).toBe('沈舟改名');
    expect(rows[0].aliasesJson).toContain('舟哥');
    expect(rows[0].profileJson).toContain('摆渡人');
    expect(rows[0].profileJson).toContain('夜里出船');
  });

  it('规则整组替换与伏笔状态切换', async () => {
    const db = await setup();
    await saveHardRules(db, 'w_edit', ['夜里不摆渡无名客', '船不靠无灯岸']);
    const workRows = await db.select().from(works).where(eq(works.id, 'w_edit'));
    expect(workRows[0].hardRulesJson).toContain('无名客');

    await saveForeshadowStatus(db, 'w_edit', 'FS-001', 'paid', '已回收');
    const fsRows = await db.select().from(foreshadows).where(eq(foreshadows.id, 'f_1'));
    expect(fsRows[0].status).toBe('paid');
    expect(fsRows[0].note).toBe('已回收');
  });
});