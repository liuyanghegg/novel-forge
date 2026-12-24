import { describe, expect, it } from 'vitest';
import { chapterBlueprints, chapters, works } from '@/db/schema';
import { getActiveProvider, listProviders, saveActiveProvider } from '@/db/repos/providers';
import { createCharacter, listCharacters, updateEntityProfile } from '@/db/repos/entities';
import { listChapterBlueprints } from '@/db/repos/blueprints';
import { createTestDb } from './helpers/testDb';

describe('供应商仓库', () => {
  it('保存新供应商后成为唯一激活项', async () => {
    const { db } = await createTestDb();
    const first = await saveActiveProvider(db, {
      name: '甲',
      kind: 'compatible',
      model: 'm1',
    });
    const second = await saveActiveProvider(db, {
      name: '乙',
      kind: 'openai',
      model: 'm2',
    });

    const active = await getActiveProvider(db);
    expect(active?.id).toBe(second);

    const all = await listProviders(db);
    expect(all.filter((row) => row.isActive === 1)).toHaveLength(1);
    expect(all[0].id).toBe(second);
    expect(all.some((row) => row.id === first)).toBe(true);
  });
});

describe('人物档案', () => {
  it('创建后可局部修改档案，空字符串删除字段', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_en', title: '夜渡', createdAt: 1, updatedAt: 1 });
    const id = await createCharacter(db, 'w_en', '沈舟');

    await updateEntityProfile(db, 'w_en', id, { desire: '赎回家宅', fear: '再被赶上船' });
    let rows = await listCharacters(db, 'w_en');
    let profile = JSON.parse(rows[0].profileJson ?? '{}');
    expect(profile.desire).toBe('赎回家宅');
    expect(profile.fear).toBe('再被赶上船');

    await updateEntityProfile(db, 'w_en', id, { fear: '' });
    rows = await listCharacters(db, 'w_en');
    profile = JSON.parse(rows[0].profileJson ?? '{}');
    expect(profile.desire).toBe('赎回家宅');
    expect(profile.fear).toBeUndefined();
  });
});

describe('蓝图仓库', () => {
  it('按章节返回激活蓝图，非激活版本不出现在列表', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_bp', title: '夜渡', createdAt: 1, updatedAt: 1 });
    await db.insert(chapters).values({ id: 'c_bp', workId: 'w_bp', idx: 1, status: 'planned' });
    await db.insert(chapterBlueprints).values([
      {
        id: 'bp_1',
        chapterId: 'c_bp',
        version: 1,
        isActive: 0,
        goal: '旧版',
        sceneBeatsJson: JSON.stringify(['a']),
        createdAt: 1,
      },
      {
        id: 'bp_2',
        chapterId: 'c_bp',
        version: 2,
        isActive: 1,
        goal: '新版',
        sceneBeatsJson: JSON.stringify(['b']),
        entitiesJson: JSON.stringify([{ name: '沈舟', kind: 'character', role: '主角', change: '接下渡口' }]),
        createdAt: 2,
      },
    ]);

    const rows = await listChapterBlueprints(db, 'w_bp');
    expect(rows).toHaveLength(1);
    expect(rows[0].goal).toBe('新版');
    expect(rows[0].entities?.[0]?.name).toBe('沈舟');
  });
});