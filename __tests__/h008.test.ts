import { describe, expect, it } from 'vitest';
import { runHeavyGate } from '@/domain/gates/heavy';
import { RULEBOOK } from '@/domain/rules/rulebook';
import { chapters, entities, works } from '@/db/schema';
import { createTestDb } from './helpers/testDb';

const CLEAN = '陈默走进教室，把书包放在桌上。窗外下着雨，他数了数口袋里的零钱。';

function changes(name: string, tempId = 'tmp_new') {
  return {
    chapter_id: 'ch_1',
    fact_updates: [],
    foreshadow_actions: [],
    new_entities: [{ temp_id: tempId, kind: 'character', name, role: 'supporting' }],
    conflict_updates: [],
    time_advance: { day: 1, slot: '夜' },
  } as never;
}

async function setup() {
  const { db } = await createTestDb();
  await db.insert(works).values({
    id: 'w', title: '测试', protagonist: '陈默', hardRulesJson: '[]', targetWordsPerChapter: 300, createdAt: 1, updatedAt: 1,
  });
  await db.insert(chapters).values({ id: 'ch_1', workId: 'w', idx: 1, title: '第1章', status: 'draft' });
  return db;
}

describe('H008 主角改名门禁', () => {
  it('主角字段带身份描述时按人名判断，不误报', async () => {
    const db = await setup();
    const content = '苏木蹲在炉前，把废灵根里的杂质一点点剔出来。苏木没抬头，只说了句：再烧一炉。';
    const result = await runHeavyGate({
      db, workId: 'w', chapterId: 'ch_1', chapterIdx: 1,
      content, changes: changes('路人甲', 'tmp_a'),
      rulebook: RULEBOOK, maxAiFlavorHits: 8, protagonistName: '苏木，废灵根百工匠人',
    });
    expect(result.failures.some((f) => f.code === 'H008')).toBe(false);
    expect(result.warnings.some((w) => w.startsWith('H008'))).toBe(false);
  });

  it('主角名整章没出现、另一个角色反复出现 → 给出提醒（交给 AI 复核）', async () => {
    const db = await setup();
    await db.insert(entities).values({
      id: 'ent_lin', workId: 'w', kind: 'character', name: '林一舟', isCanonical: 1,
    });
    const drifted = '林一舟走进教室，把书包放在桌上。林一舟数了数零钱，林一舟没说话。窗外下着雨。';
    const result = await runHeavyGate({
      db, workId: 'w', chapterId: 'ch_1', chapterIdx: 1,
      content: drifted, changes: changes('路人甲', 'tmp_a'),
      rulebook: RULEBOOK, maxAiFlavorHits: 8, protagonistName: '陈默',
    });
    expect(result.failures.some((f) => f.code === 'H008')).toBe(false);
    expect(result.warnings.some((w) => w.includes('林一舟'))).toBe(true);
  });

  it('主角名本章正常出现时不判 H008（即使有同姓配角）', async () => {
    const db = await setup();
    await db.insert(entities).values({
      id: 'ent_other', workId: 'w', kind: 'character', name: '陈建国', isCanonical: 1,
    });
    const content = '陈默回家时，陈建国正在看报。陈默把书包放下。';
    const result = await runHeavyGate({
      db, workId: 'w', chapterId: 'ch_1', chapterIdx: 1,
      content, changes: changes('路人甲', 'tmp_a'),
      rulebook: RULEBOOK, maxAiFlavorHits: 8, protagonistName: '陈默',
    });
    expect(result.failures.some((f) => f.code === 'H008')).toBe(false);
  });

  it('同姓配角不误伤（父亲陈建国）', async () => {
    const db = await setup();
    await db.insert(entities).values({
      id: 'ent_father', workId: 'w', kind: 'character', name: '陈建国', isCanonical: 1,
    });
    const content = '陈默走进教室。回家后陈建国把通知单压在茶杯底下，陈建国一句话也没说。';
    const result = await runHeavyGate({
      db, workId: 'w', chapterId: 'ch_1', chapterIdx: 1,
      content, changes: changes('王老师', 'tmp_b'),
      rulebook: RULEBOOK, maxAiFlavorHits: 8, protagonistName: '陈默',
    });
    expect(result.failures.some((f) => f.code === 'H008')).toBe(false);
  });
});
