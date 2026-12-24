import { describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import type { Provider } from '../src/agent/providers/types';
import type { AppDb } from '../src/db/client';
import {
  chapterBlueprints,
  chapters,
  changeSets,
  entities,
  factSnapshots,
  notes,
  pipelineRuns,
  volumes,
  works,
} from '../src/db/schema';
import { runChapterPipeline, type RunChapterParams } from '../src/domain/pipeline/chapterPipeline';
import { processQueue } from '../src/domain/gates/qaQueue';
import { loadLatestSnapshot } from '../src/domain/services/snapshot';
import { createExemption, findingSignature } from '../src/domain/services/exemptions';
import { buildRepairHints, groupFailures } from '../src/domain/pipeline/repair';
import { composeDigest } from '../src/domain/services/digest';
import { RULEBOOK } from '../src/domain/rules/rulebook';
import type { Changes } from '../src/domain/protocol/changes';
import { createTestDb } from './helpers/testDb';

const ZHANG_BODY = '张三踏进渡口，雨还没停。他摸了摸袖中的玉佩，裂纹比昨日更长。'.repeat(14);

function changesFor(chapterId: string, patch: Partial<Changes> = {}): Changes {
  return {
    chapter_id: chapterId,
    fact_updates: [],
    foreshadow_actions: [],
    new_entities: [],
    conflict_updates: [],
    time_advance: {},
    ...patch,
  };
}

function output(changes: Changes, body = ZHANG_BODY): string {
  return `${body}\n---CHANGES---\n${JSON.stringify(changes)}`;
}

function scriptedProvider(outputs: string[]): Provider {
  let index = 0;
  return {
    kind: 'compatible',
    async *stream() {
      const value = outputs[Math.min(index, outputs.length - 1)];
      index += 1;
      yield { type: 'text', delta: value };
      yield { type: 'done', finishReason: 'stop' };
    },
  };
}

async function setup(): Promise<AppDb> {
  const { db } = await createTestDb();
  await db.insert(works).values({
    id: 'w_1',
    title: '测试书',
    genre: 'xuanhuan',
    hardRulesJson: '["凡人不可飞行"]',
    targetWordsPerChapter: 300,
    createdAt: 1,
    updatedAt: 1,
  });
  await db.insert(volumes).values({ id: 'v_1', workId: 'w_1', idx: 1, title: '第一卷', state: 'active' });

  for (let i = 1; i <= 3; i += 1) {
    await db.insert(chapters).values({
      id: `ch_${i}`,
      workId: 'w_1',
      volumeId: 'v_1',
      idx: i,
      title: `第${i}章`,
      status: 'planned',
    });
    await db.insert(chapterBlueprints).values({
      id: `bp_${i}`,
      chapterId: `ch_${i}`,
      version: 1,
      goal: '推进渡口线',
      sceneBeatsJson: JSON.stringify([{ idx: 1, beat: '渡口遇袭' }]),
      mustAppearJson: '["ent_zhang"]',
      targetWords: 300,
      createdAt: 1,
      isActive: 1,
    });
  }

  await db.insert(entities).values({
    id: 'ent_zhang',
    workId: 'w_1',
    kind: 'character',
    name: '张三',
    aliasesJson: '["三哥"]',
    status: 'active',
    firstChapterIdx: 1,
    isCanonical: 1,
  });

  return db;
}

const base = (
  db: AppDb,
  provider: Provider,
  extra: Partial<RunChapterParams> = {}
): RunChapterParams => ({
  db,
  workId: 'w_1',
  chapterId: 'ch_1',
  provider,
  providerConfig: { apiKey: 'test' },
  model: 'test-model',
  ask: async () => true,
  maxAttempts: 1,
  now: () => 1_000,
  ...extra,
});

describe('权威账本', () => {
  it('pending_qa 章节的状态不进入快照，也不被下一章读到', async () => {
    const db = await setup();
    const provider = scriptedProvider([
      output(
        changesFor('ch_1', {
          fact_updates: [
            { entity_id: 'ent_zhang', dim: 'state', field: 'realm', value: '筑基后期', reason: '服丹' },
          ],
        })
      ),
    ]);

    let outcome;
    try {
      outcome = await runChapterPipeline(base(db, provider, { deferHeavy: true }));
    } catch (error) {
      console.error('STACK', (error as Error).stack);
      throw error;
    }
    expect(outcome.status).toBe('pending_qa');

    const chapterRow = (await db.select().from(chapters).where(eq(chapters.id, 'ch_1')))[0];
    expect(chapterRow.status).toBe('pending_qa');

    const changeRow = (await db.select().from(changeSets).where(eq(changeSets.chapterId, 'ch_1')))[0];
    expect(changeRow.status).toBe('pending');

    const snapshot = await loadLatestSnapshot(db, 'w_1');
    expect(snapshot.found).toBe(false);

    const rows = await db.select().from(factSnapshots);
    expect(rows).toHaveLength(1);
    const payload = JSON.parse(rows[0].payloadJson);
    expect(payload.characters[0].state).toEqual({});
  });

  it('重门禁通过后章节升为 canonical，状态与摘要才出现', async () => {
    const db = await setup();
    const provider = scriptedProvider([
      output(
        changesFor('ch_1', {
          fact_updates: [
            { entity_id: 'ent_zhang', dim: 'state', field: 'realm', value: '筑基后期', reason: '服丹' },
          ],
        })
      ),
    ]);

    await runChapterPipeline(base(db, provider, { deferHeavy: true }));
    expect((await db.select().from(notes)).length).toBe(0);

    const result = await processQueue(db, {
      workId: 'w_1',
      rulebook: RULEBOOK,
      maxAiFlavorHits: 999,
    });
    expect(result.passed).toBe(1);

    const chapterRow = (await db.select().from(chapters).where(eq(chapters.id, 'ch_1')))[0];
    expect(chapterRow.status).toBe('canonical');

    const changeRow = (await db.select().from(changeSets).where(eq(changeSets.chapterId, 'ch_1')))[0];
    expect(changeRow.status).toBe('applied');

    const snapshot = await loadLatestSnapshot(db, 'w_1');
    expect(snapshot.found).toBe(true);
    expect(snapshot.payload.characters[0].state?.realm).toBe('筑基后期');

    const digestRows = await db.select().from(notes).where(eq(notes.level, 'chapter'));
    expect(digestRows).toHaveLength(1);
    expect(digestRows[0].content).toContain('筑基后期');

    const runRow = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.chapterId, 'ch_1')))[0];
    expect(runRow.inputHash).toBeTruthy();
    expect(JSON.parse(runRow.inputManifestJson ?? '{}')).toMatchObject({
      chapterIdx: 1,
      targetWords: 300,
    });
  });

  it('死者行动性出场在起草前被生成契约拦住，不进入后续快照', async () => {
    const db = await setup();
    // H003 已降级为蓝图提醒，仍用一个真正的硬规则验证重门禁失败链路：死者出场。
    await db.update(entities).set({ status: 'dead' }).where(eq(entities.id, 'ent_zhang'));
    const provider = scriptedProvider([
      output(
        changesFor('ch_1', {
          fact_updates: [
            { entity_id: 'ent_zhang', dim: 'state', field: 'realm', value: '筑基后期', reason: '服丹' },
          ],
        }),
        ZHANG_BODY
      ),
    ]);

    const outcome = await runChapterPipeline(base(db, provider, { deferHeavy: true }));
    expect(outcome.status).toBe('rejected');
    if (outcome.status === 'rejected') {
      expect(outcome.failures.map((item) => item.code)).toContain('H001');
    }
    const result = await processQueue(db, {
      workId: 'w_1',
      rulebook: RULEBOOK,
      maxAiFlavorHits: 999,
    });
    expect(result.processed).toBe(0);

    const chapterRow = (await db.select().from(chapters).where(eq(chapters.id, 'ch_1')))[0];
    expect(chapterRow.status).toBe('rejected');

    const changeRow = (await db.select().from(changeSets).where(eq(changeSets.chapterId, 'ch_1')))[0];
    expect(changeRow).toBeUndefined();

    const snapshot = await loadLatestSnapshot(db, 'w_1');
    expect(snapshot.found).toBe(false);
  });

  it('同章对同一字段多次写入按最后一次生效', async () => {
    const db = await setup();
    const provider = scriptedProvider([
      output(
        changesFor('ch_1', {
          fact_updates: [
            { entity_id: 'ent_zhang', dim: 'state', field: 'realm', value: '筑基后期', reason: '服丹' },
            { entity_id: 'ent_zhang', dim: 'state', field: 'realm', value: '金丹初期', reason: '破境' },
          ],
        })
      ),
    ]);

    const outcome = await runChapterPipeline(base(db, provider));
    expect(outcome.status).toBe('canonical');
    const snapshot = await loadLatestSnapshot(db, 'w_1');
    expect(snapshot.payload.characters[0].state?.realm).toBe('金丹初期');
  });

  it('before 取的是上一章的值，不是同章或任意一行', async () => {
    const db = await setup();
    const provider = scriptedProvider([
      output(
        changesFor('ch_1', {
          fact_updates: [
            { entity_id: 'ent_zhang', dim: 'state', field: 'realm', value: '筑基后期', reason: '服丹' },
          ],
        })
      ),
      output(
        changesFor('ch_2', {
          fact_updates: [
            { entity_id: 'ent_zhang', dim: 'state', field: 'realm', value: '金丹初期', reason: '破境' },
          ],
        })
      ),
    ]);

    await runChapterPipeline(base(db, provider));
    await runChapterPipeline(base(db, provider, { chapterId: 'ch_2' }));

    const rows = await db.select().from(changeSets);
    const second = rows.find((row) => row.chapterId === 'ch_2');
    const ops = JSON.parse(second?.appliedOpsJson ?? '{}');
    expect(ops.states[0].before).toBe('筑基后期');
    expect(ops.states[0].after).toBe('金丹初期');
  });
});

describe('豁免', () => {
  it('命中豁免的轻门禁失败会放行', async () => {
    const db = await setup();
    await createExemption(db, {
      workId: 'w_1',
      failure: { code: 'G006', field: 'content' },
      reason: '本章是刻意短章',
      now: 1_000,
    });

    const provider = scriptedProvider([output(changesFor('ch_1'), '太短了')]);
    const outcome = await runChapterPipeline(base(db, provider));

    expect(outcome.status).toBe('canonical');
    if (outcome.status !== 'canonical') return;
    expect(outcome.warnings.some((item) => item.includes('已豁免 G006'))).toBe(true);
  });

  it('协议类错误不允许创建豁免', async () => {
    const db = await setup();
    await expect(
      createExemption(db, {
        workId: 'w_1',
        failure: { code: 'G001' },
        reason: '想跳过协议',
      })
    ).rejects.toThrow('不可豁免');
  });

  it('签名只由 code 与 field 决定，跨章稳定', () => {
    const a = findingSignature({ code: 'H003', field: 'must_appear' });
    const b = findingSignature({ code: 'H003', field: 'must_appear' });
    const c = findingSignature({ code: 'H003', field: 'ent_zhang' });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});

describe('修复编排', () => {
  it('同 code 同 field 的失败合并成一条', () => {
    const grouped = groupFailures([
      { code: 'H003', field: 'must_appear', message: '缺张三' },
      { code: 'H003', field: 'must_appear', message: '缺李四' },
      { code: 'G006', field: 'content', message: '字数不足' },
    ]);
    expect(grouped).toHaveLength(2);
    const h003 = grouped.find((item) => item.code === 'H003');
    expect(h003?.message).toContain('共 2 处');
  });

  it('修复提示带可执行策略而不是原始报错', () => {
    const hints = buildRepairHints([{ code: 'H003', field: 'must_appear', message: '缺张三' }]);
    expect(hints[0]).toContain('补一场戏');
  });
});

describe('摘要链', () => {
  it('摘要由权威变化拼装，不依赖模型', () => {
    const digest = composeDigest({
      chapterIdx: 7,
      title: '渡口',
      ops: {
        entitiesCreated: [],
        states: [{ entityId: 'ent_zhang', dim: 'state', field: 'realm', before: '筑基', after: '金丹' }],
        foreshadows: [{ code: 'fs_jade', action: 'payoff', before: 'open', after: 'paid' }],
        timelineBefore: null,
        timelineAfter: { day: 12 },
      },
      changes: changesFor('ch_7'),
    });
    expect(digest).toContain('第7章《渡口》');
    expect(digest).toContain('筑基→金丹');
    expect(digest).toContain('fs_jade 回收');
    expect(digest).toContain('第12日');
  });

  it('canonical 章节落地后写入一条章摘要', async () => {
    const db = await setup();
    const provider = scriptedProvider([
      output(
        changesFor('ch_1', {
          fact_updates: [
            { entity_id: 'ent_zhang', dim: 'state', field: 'realm', value: '筑基后期', reason: '服丹' },
          ],
        })
      ),
    ]);

    await runChapterPipeline(base(db, provider));
    const rows = await db
      .select()
      .from(notes)
      .where(and(eq(notes.workId, 'w_1'), eq(notes.level, 'chapter')));
    expect(rows).toHaveLength(1);
    expect(rows[0].content).toContain('筑基后期');
    expect(rows[0].refId).toBe('ch_1');
  });
});
