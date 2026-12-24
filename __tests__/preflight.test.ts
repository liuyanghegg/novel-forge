import { describe, expect, it } from 'vitest';
import { chapterBlueprints, chapters, entities, works } from '@/db/schema';
import { preflightCheck } from '@/domain/services/preflight';
import { createTestDb } from './helpers/testDb';

describe('写前校验', () => {
  it('作品不存在时直接返回 no_work', async () => {
    const { db } = await createTestDb();
    const warnings = await preflightCheck(db, 'missing', 'c_missing');
    expect(warnings).toHaveLength(1);
    expect(warnings[0].code).toBe('no_work');
  });

  it('空缺项全部命中', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_pf', title: '渡口纪事', createdAt: 1, updatedAt: 1 });
    await db.insert(chapters).values({ id: 'c_pf', workId: 'w_pf', idx: 1, status: 'planned' });

    const warnings = await preflightCheck(db, 'w_pf', 'c_pf');
    const codes = warnings.map((item) => item.code);
    expect(codes).toContain('no_protagonist');
    expect(codes).toContain('no_premise');
    expect(codes).toContain('no_hard_rules');
    expect(codes).toContain('no_blueprint');
  });

  it('设定齐全时不报缺口，缺实体与缺变化各自命中', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({
      id: 'w_ok',
      title: '渡口纪事',
      protagonist: '沈舟',
      premise: '替父摆渡，夜船载来旧案',
      hardRulesJson: JSON.stringify(['没有修真元素']),
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert(chapters).values({ id: 'c_ok', workId: 'w_ok', idx: 1, status: 'planned' });
    await db.insert(entities).values({
      id: 'ent_shen',
      workId: 'w_ok',
      kind: 'character',
      name: '沈舟',
    });
    await db.insert(chapterBlueprints).values({
      id: 'bp_ok',
      chapterId: 'c_ok',
      version: 1,
      isActive: 1,
      goal: '交代处境',
      sceneBeatsJson: JSON.stringify(['沈舟在渡口', '夜船靠岸']),
      mustAppearJson: JSON.stringify(['沈舟', '老船工']),
      entitiesJson: JSON.stringify([{ name: '沈舟', kind: 'character' }]),
      createdAt: 1,
    });

    const warnings = await preflightCheck(db, 'w_ok', 'c_ok');
    const codes = warnings.map((item) => item.code);
    expect(codes).not.toContain('no_protagonist');
    expect(codes).not.toContain('no_blueprint');
    expect(codes).toContain('missing_entity');
    expect(codes).toContain('no_change');
  });
});