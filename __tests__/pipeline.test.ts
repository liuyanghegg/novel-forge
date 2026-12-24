import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Provider } from '../src/agent/providers/types';
import type { AppDb } from '../src/db/client';
import {
  chapterBlueprints,
  chapterRevisions,
  chapters,
  entities,
  factSnapshots,
  gateReports,
  volumes,
  works,
} from '../src/db/schema';
import { runChapterPipeline } from '../src/domain/pipeline/chapterPipeline';
import { loadLatestSnapshot } from '../src/domain/services/snapshot';
import type { Changes } from '../src/domain/protocol/changes';
import { createTestDb } from './helpers/testDb';

const BODY = '张三踏进渡口，雨还没停。他摸了摸袖中的玉佩，裂纹比昨日更长。'.repeat(14);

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

function output(changes: Changes, body = BODY): string {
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

describe('runChapterPipeline', () => {
  it('三章链路：每章落地后快照递增，下一章读到上一章写入的状态', async () => {
    const db = await setup();
    const provider = scriptedProvider([
      output(
        changesFor('ch_1', {
          fact_updates: [
            { entity_id: 'ent_zhang', dim: 'state', field: 'realm', value: '筑基后期', reason: '服丹' },
            { entity_id: 'ent_zhang', dim: 'state', field: 'desire', value: '拿到下半部功法', reason: '渡口听闻' },
          ],
          time_advance: { day: 1, slot: '夜' },
        })
      ),
      output(
        changesFor('ch_2', {
          fact_updates: [
            { entity_id: 'ent_zhang', dim: 'state', field: 'realm', value: '金丹初期', reason: '破境' },
          ],
          time_advance: { day: 3, slot: '晨', elapsed: '两日' },
        })
      ),
      output(
        changesFor('ch_3', {
          foreshadow_actions: [{ code: 'fs_jade', action: 'setup', tier: 1, note: '玉佩裂纹' }],
          time_advance: { day: 4 },
        })
      ),
    ]);

    const base = {
      db,
      workId: 'w_1',
      provider,
      providerConfig: { apiKey: 'test' },
      model: 'test-model',
      ask: async () => true,
      maxAttempts: 1,
      now: () => 1_000,
    };

    const first = await runChapterPipeline({ ...base, chapterId: 'ch_1' });
    expect(first.status).toBe('canonical');

    const snapshotAfterFirst = await loadLatestSnapshot(db, 'w_1');
    expect(snapshotAfterFirst.asOf).toBe(1);
    expect(snapshotAfterFirst.payload.characters[0].state?.realm).toBe('筑基后期');
    expect(snapshotAfterFirst.payload.timeline).toMatchObject({ day: 1, slot: '夜' });

    const second = await runChapterPipeline({ ...base, chapterId: 'ch_2' });
    expect(second.status).toBe('canonical');

    const snapshotAfterSecond = await loadLatestSnapshot(db, 'w_1');
    expect(snapshotAfterSecond.asOf).toBe(2);
    expect(snapshotAfterSecond.payload.characters[0].state?.realm).toBe('金丹初期');
    expect(snapshotAfterSecond.payload.characters[0].desire).toBe('拿到下半部功法');
    expect(snapshotAfterSecond.payload.timeline.day).toBe(3);

    const third = await runChapterPipeline({ ...base, chapterId: 'ch_3' });
    expect(third.status).toBe('canonical');

    const snapshots = await db.select().from(factSnapshots);
    expect(snapshots).toHaveLength(3);

    const latest = await loadLatestSnapshot(db, 'w_1');
    expect(latest.asOf).toBe(3);
    // 伏笔进快照带 age（供模型判断该不该收）与 note（线索指向）
    expect(latest.payload.foreshadows).toHaveLength(1);
    expect(latest.payload.foreshadows[0]).toMatchObject({
      code: 'fs_jade',
      tier: 1,
      status: 'open',
      setup_at: 3,
      age: 0,
      note: '玉佩裂纹',
    });

    const chapterRows = await db.select().from(chapters);
    expect(chapterRows.every((row) => row.status === 'canonical')).toBe(true);
  });

  it('CHANGES 引用不存在实体：打回且不产生快照', async () => {
    const db = await setup();
    const provider = scriptedProvider([
      output(
        changesFor('ch_1', {
          fact_updates: [
            { entity_id: 'ent_ghost', dim: 'state', field: 'realm', value: '元婴', reason: '凭空' },
          ],
        })
      ),
    ]);

    const outcome = await runChapterPipeline({
      db,
      workId: 'w_1',
      chapterId: 'ch_1',
      provider,
      providerConfig: { apiKey: 'test' },
      model: 'test-model',
      ask: async () => true,
      maxAttempts: 1,
      now: () => 1_000,
    });

    expect(outcome.status).toBe('rejected');
    if (outcome.status !== 'rejected') return;
    expect(outcome.failures[0].code).toBe('G005');

    const chapterRow = (await db.select().from(chapters).where(eq(chapters.id, 'ch_1')))[0];
    expect(chapterRow.status).toBe('rejected');
    expect(chapterRow.canonicalRevisionId).toBeNull();

    expect(await db.select().from(factSnapshots)).toHaveLength(0);
    // 未登记实体在写草稿之前就被生成契约拦住，坏稿不会进入版本与门禁报表。
    expect((await db.select().from(gateReports)).length).toBe(0);
  });

  it('关键正文被拒绝采用时保留候选版本，不写快照和正式正文', async () => {
    const db = await setup();
    const provider = scriptedProvider([output(changesFor('ch_1'))]);
    let decisionCalls = 0;
    const outcome = await runChapterPipeline({
      db,
      workId: 'w_1',
      chapterId: 'ch_1',
      provider,
      providerConfig: { apiKey: 'test' },
      model: 'test-model',
      ask: async () => true,
      maxAttempts: 1,
      now: () => 1_000,
      authorizeCommit: async () => {
        decisionCalls += 1;
        return { accepted: false, reason: '人工拒绝' };
      },
    });
    expect(decisionCalls).toBe(1);
    expect(outcome.status).toBe('rejected');
    if (outcome.status !== 'rejected') return;
    expect(outcome.failures[0].code).toBe('C010');
    const chapterRow = (await db.select().from(chapters).where(eq(chapters.id, 'ch_1')))[0];
    expect(chapterRow.canonicalRevisionId).toBeNull();
    expect(await db.select().from(factSnapshots)).toHaveLength(0);
    expect(await db.select().from(chapterRevisions)).toHaveLength(1);
  });

  it('缺少分隔符：打回，草稿版本保留', async () => {
    const db = await setup();
    const provider = scriptedProvider([BODY]);

    const outcome = await runChapterPipeline({
      db,
      workId: 'w_1',
      chapterId: 'ch_1',
      provider,
      providerConfig: { apiKey: 'test' },
      model: 'test-model',
      ask: async () => true,
      maxAttempts: 1,
      now: () => 1_000,
    });

    expect(outcome.status).toBe('rejected');
    if (outcome.status !== 'rejected') return;
    expect(outcome.failures[0].code).toBe('G001');
    expect(outcome.revisionId).not.toBeNull();
    expect(await db.select().from(factSnapshots)).toHaveLength(0);
  });

  it('字数越界：G006 打回', async () => {
    const db = await setup();
    const provider = scriptedProvider([output(changesFor('ch_1'), '太短了')]);

    const outcome = await runChapterPipeline({
      db,
      workId: 'w_1',
      chapterId: 'ch_1',
      provider,
      providerConfig: { apiKey: 'test' },
      model: 'test-model',
      ask: async () => true,
      maxAttempts: 1,
      now: () => 1_000,
    });

    expect(outcome.status).toBe('rejected');
    if (outcome.status !== 'rejected') return;
    expect(outcome.failures[0].code).toBe('G006');
  });

  it('校验者通过后才落地', async () => {
    const db = await setup();
    const provider = scriptedProvider([output(changesFor('ch_1'))]);
    let criticCalls = 0;

    const outcome = await runChapterPipeline({
      db,
      workId: 'w_1',
      chapterId: 'ch_1',
      provider,
      providerConfig: { apiKey: 'test' },
      model: 'test-model',
      ask: async () => true,
      maxAttempts: 1,
      enableCritic: true,
      criticRunner: async () => {
        criticCalls += 1;
        return { passed: true, findings: [], reportId: 'gate_1', note: 'pass' };
      },
      now: () => 1_000,
    });

    expect(outcome.status).toBe('canonical');
    expect(criticCalls).toBe(1);
  });

  it('校验者判 fail 时不落地，失败原因带回给写手', async () => {
    const db = await setup();
    const provider = scriptedProvider([output(changesFor('ch_1'))]);

    const outcome = await runChapterPipeline({
      db,
      workId: 'w_1',
      chapterId: 'ch_1',
      provider,
      providerConfig: { apiKey: 'test' },
      model: 'test-model',
      ask: async () => true,
      maxAttempts: 1,
      enableCritic: true,
      criticRunner: async () => ({
        passed: false,
        findings: [{ code: 'H003', evidence: '蓝图要求李四出场', fix_hint: '补一场对手戏' }],
        reportId: 'gate_2',
        note: 'fail',
      }),
      now: () => 1_000,
    });

    expect(outcome.status).toBe('rejected');
    if (outcome.status !== 'rejected') return;
    expect(outcome.failures[0].code).toBe('H003');
    expect(outcome.failures[0].message).toContain('补一场对手戏');

    expect(await db.select().from(factSnapshots)).toHaveLength(0);
  });

  it('润色版 AI 味下降时采用润色稿', async () => {
    const db = await setup();
    const dirty = '他缓缓抬头，眼中闪过一丝寒意，顿时明白了什么。'.repeat(14);
    const clean = '他抬头看雨，袖口湿了一片，渡口的灯还亮着。'.repeat(14);
    const provider = scriptedProvider([`${dirty}\n---CHANGES---\n${JSON.stringify(changesFor('ch_1'))}`]);

    const outcome = await runChapterPipeline({
      db,
      workId: 'w_1',
      chapterId: 'ch_1',
      provider,
      providerConfig: { apiKey: 'test' },
      model: 'test-model',
      ask: async () => true,
      maxAttempts: 1,
      enablePolisher: true,
      polisherRunner: async ({ db: innerDb, chapterId }) => {
        const revisionId = 'rev_polished';
        await innerDb.insert(chapterRevisions).values({
          id: revisionId,
          chapterId,
          version: 2,
          content: clean,
          contentHash: 'hash_clean',
          source: 'polish',
          createdAt: 2,
        });
        return { revisionId, content: clean, hits: 0, note: 'ok' };
      },
      now: () => 1_000,
    });

    expect(outcome.status).toBe('canonical');
    if (outcome.status !== 'canonical') return;
    expect(outcome.revisionId).toBe('rev_polished');
    expect(outcome.warnings.some((warning) => warning.includes('润色生效'))).toBe(true);
  });

  it('润色版 AI 味未下降时保留初稿', async () => {
    const db = await setup();
    const dirty = '他缓缓抬头，眼中闪过一丝寒意。'.repeat(18);
    const same = dirty;
    const provider = scriptedProvider([`${dirty}\n---CHANGES---\n${JSON.stringify(changesFor('ch_1'))}`]);

    const outcome = await runChapterPipeline({
      db,
      workId: 'w_1',
      chapterId: 'ch_1',
      provider,
      providerConfig: { apiKey: 'test' },
      model: 'test-model',
      ask: async () => true,
      maxAttempts: 1,
      enablePolisher: true,
      polisherRunner: async ({ db: innerDb, chapterId }) => {
        const revisionId = 'rev_same';
        await innerDb.insert(chapterRevisions).values({
          id: revisionId,
          chapterId,
          version: 2,
          content: same,
          contentHash: 'hash_same',
          source: 'polish',
          createdAt: 2,
        });
        return { revisionId, content: same, hits: 32, note: 'ok' };
      },
      now: () => 1_000,
    });

    expect(outcome.status).toBe('canonical');
    if (outcome.status !== 'canonical') return;
    expect(outcome.revisionId).not.toBe('rev_same');
    expect(outcome.warnings.some((warning) => warning.includes('保留初稿'))).toBe(true);
  });

  it('缺少蓝图时直接报错，不调用模型', async () => {
    const db = await setup();
    await db.delete(chapterBlueprints).where(eq(chapterBlueprints.chapterId, 'ch_2'));
    let called = 0;
    const provider: Provider = {
      kind: 'compatible',
      async *stream() {
        called += 1;
        yield { type: 'text', delta: BODY };
        yield { type: 'done', finishReason: 'stop' };
      },
    };

    const outcome = await runChapterPipeline({
      db,
      workId: 'w_1',
      chapterId: 'ch_2',
      provider,
      providerConfig: { apiKey: 'test' },
      model: 'test-model',
      ask: async () => true,
      maxAttempts: 1,
      now: () => 1_000,
    });

    expect(outcome.status).toBe('error');
    expect(called).toBe(0);
  });
});
