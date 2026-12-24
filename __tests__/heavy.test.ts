import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { runHeavyGate } from '../src/domain/gates/heavy';
import type { Changes } from '../src/domain/protocol/changes';
import { RULEBOOK } from '../src/domain/rules/rulebook';
import { chapterBlueprints, entities, foreshadows, workStates } from '../src/db/schema';
import { volumes, works, chapters } from '../src/db/schema';
import { createTestDb } from './helpers/testDb';
import type { AppDb } from '../src/db/client';

function changes(patch: Partial<Changes> = {}): Changes {
  return {
    chapter_id: 'ch_2',
    fact_updates: [],
    foreshadow_actions: [],
    new_entities: [],
    conflict_updates: [],
    time_advance: {},
    ...patch,
  };
}

async function seed(): Promise<AppDb> {
  const { db } = await createTestDb();
  await db.insert(works).values({ id: 'w_1', title: '测试书', createdAt: 1, updatedAt: 1 });
  await db.insert(volumes).values({ id: 'v_1', workId: 'w_1', idx: 1 });
  await db.insert(chapters).values({ id: 'ch_2', workId: 'w_1', volumeId: 'v_1', idx: 2, title: '第2章' });
  await db
    .insert(chapterBlueprints)
    .values({
      id: 'bp_1',
      chapterId: 'ch_2',
      version: 1,
      goal: '推进',
      sceneBeatsJson: '[]',
      mustAppearJson: '["ent_zhang"]',
      povEntityId: 'ent_zhang',
      targetWords: 300,
      createdAt: 1,
      isActive: 1,
    });
  await db.insert(entities).values({
    id: 'ent_zhang',
    workId: 'w_1',
    kind: 'character',
    name: '张三',
    aliasesJson: '["三哥"]',
    status: 'active',
    isCanonical: 1,
  });
  return db;
}

const base = {
  workId: 'w_1',
  chapterId: 'ch_2',
  chapterIdx: 2,
  rulebook: RULEBOOK,
  maxAiFlavorHits: 8,
};

describe('runHeavyGate', () => {
  it('干净正文且蓝图实体出场：通过', async () => {
    const db = await seed();
    const result = await runHeavyGate({
      ...base,
      db,
      content: '张三站在渡口，雨声压住了人声。'.repeat(10),
      changes: changes(),
    });
    expect(result.passed).toBe(true);
    expect(result.failures).toHaveLength(0);
  });

  it('H001：已死亡角色出场', async () => {
    const db = await seed();
    await db.update(entities).set({ status: 'dead' }).where(eq(entities.id, 'ent_zhang'));
    const result = await runHeavyGate({
      ...base,
      db,
      content: '张三站在渡口，雨声压住了人声。'.repeat(10),
      changes: changes(),
    });
    expect(result.passed).toBe(false);
    expect(result.failures[0].code).toBe('H001');
  });

  it('H002：新增龙套超过上限', async () => {
    const db = await seed();
    const extras = Array.from({ length: 4 }, (_, index) => ({
      temp_id: `tmp_${index}`,
      kind: 'character' as const,
      name: `路人${index}`,
      role: '龙套' as const,
    }));
    const result = await runHeavyGate({
      ...base,
      db,
      content: '张三站在渡口。'.repeat(10),
      changes: changes({ new_entities: extras }),
    });
    expect(result.passed).toBe(false);
    expect(result.failures.some((failure) => failure.code === 'H002')).toBe(true);
  });

  it('H003：蓝图要求出场但正文没有时给出警告，不硬阻断', async () => {
    const db = await seed();
    const result = await runHeavyGate({
      ...base,
      db,
      content: '雨声压住了人声，渡口没有人。'.repeat(10),
      changes: changes(),
    });
    expect(result.passed).toBe(true);
    expect(result.warnings.some((message) => message.includes('蓝图要求出场'))).toBe(true);
  });

  it('H004：AI 味超过阈值', async () => {
    const db = await seed();
    const result = await runHeavyGate({
      ...base,
      db,
      content: `张三${'缓缓'.repeat(12)}抬头，眼中闪过一丝寒意。`,
      changes: changes(),
    });
    expect(result.passed).toBe(false);
    expect(result.failures.some((failure) => failure.code === 'H004')).toBe(true);
  });

  it('H004：终稿命中数未低于初稿', async () => {
    const db = await seed();
    const result = await runHeavyGate({
      ...base,
      db,
      content: '张三缓缓抬头。',
      changes: changes(),
      draftHits: 1,
      maxAiFlavorHits: 100,
    });
    expect(result.passed).toBe(false);
    expect(result.failures.some((failure) => failure.code === 'H004')).toBe(true);
  });

  it('H005：时间线倒退', async () => {
    const db = await seed();
    await db.insert(workStates).values({
      id: 'ws_1',
      workId: 'w_1',
      key: 'timeline',
      valueJson: JSON.stringify({ day: 12 }),
      chapterIdx: 1,
      updatedAt: 1,
    });
    const result = await runHeavyGate({
      ...base,
      db,
      content: '张三站在渡口。'.repeat(10),
      changes: changes({ time_advance: { day: 5 } }),
    });
    expect(result.passed).toBe(false);
    expect(result.failures.some((failure) => failure.code === 'H005')).toBe(true);
  });

  it('H007：Tier-1 伏笔逾期只给警告不拦截', async () => {
    const db = await seed();
    await db.insert(foreshadows).values({
      id: 'fs_1',
      workId: 'w_1',
      code: 'fs_jade',
      tier: 1,
      setupChapterIdx: 1,
      status: 'open',
    });
    const result = await runHeavyGate({
      ...base,
      db,
      chapterIdx: 80,
      content: '张三站在渡口。'.repeat(10),
      changes: changes(),
    });
    expect(result.passed).toBe(true);
    expect(result.warnings.some((warning) => warning.includes('逾期'))).toBe(true);
  });
});
