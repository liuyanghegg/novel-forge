import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { ChatRequest, Provider } from '../src/agent/providers/types';
import type { AppDb } from '../src/db/client';
import {
  chapterBlueprints,
  chapters,
  entities,
  pipelineRuns,
  volumes,
  works,
} from '../src/db/schema';
import { assembleContext, estimateTokens } from '../src/agent/runtime/contextBudget';
import { selectSnapshotForChapter } from '../src/domain/services/chapterContext';
import { runChapterPipeline } from '../src/domain/pipeline/chapterPipeline';
import { readDigestChainTool } from '../src/agent/tools/defs/readDigestChain';
import { emptySnapshot, type SnapshotPayload } from '../src/domain/services/snapshot';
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

function output(changes: Changes): string {
  return `${BODY}\n---CHANGES---\n${JSON.stringify(changes)}`;
}

function capturingProvider(outputs: string[]): { provider: Provider; seen: ChatRequest[] } {
  const seen: ChatRequest[] = [];
  let index = 0;
  return {
    seen,
    provider: {
      kind: 'compatible',
      async *stream(request) {
        seen.push(request);
        const value = outputs[Math.min(index, outputs.length - 1)];
        index += 1;
        yield { type: 'text', delta: value };
        yield { type: 'done', finishReason: 'stop' };
      },
    },
  };
}

async function setup(): Promise<AppDb> {
  const { db } = await createTestDb();
  await db.insert(works).values({
    id: 'w_1',
    title: '测试书',
    hardRulesJson: '["凡人不可飞行"]',
    targetWordsPerChapter: 300,
    createdAt: 1,
    updatedAt: 1,
  });
  await db.insert(volumes).values({ id: 'v_1', workId: 'w_1', idx: 1, state: 'active' });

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

  await db.insert(entities).values([
    {
      id: 'ent_zhang',
      workId: 'w_1',
      kind: 'character',
      name: '张三',
      aliasesJson: '["三哥"]',
      status: 'active',
      firstChapterIdx: 1,
      isCanonical: 1,
    },
    {
      id: 'ent_li',
      workId: 'w_1',
      kind: 'character',
      name: '李四',
      status: 'active',
      firstChapterIdx: 1,
      isCanonical: 1,
    },
  ]);

  return db;
}

describe('estimateTokens', () => {
  it('中文按字计，拉丁按四字符计', () => {
    expect(estimateTokens('你好世界')).toBe(4);
    expect(estimateTokens('abcdefgh')).toBe(2);
    expect(estimateTokens('')).toBe(0);
  });
});

describe('assembleContext', () => {
  const sections = [
    { key: 'rules', title: '硬规则', content: '凡人不可飞行', priority: 'protected' as const },
    { key: 'blueprint', title: '蓝图', content: '目标：推进渡口线'.repeat(10), priority: 'protected' as const },
    { key: 'digest', title: '摘要', content: '第1章：张三服丹。'.repeat(50), priority: 'compressible' as const },
    { key: 'tail', title: '结尾', content: '雨还没停。'.repeat(50), priority: 'compressible' as const },
  ];

  it('预算充足时全部装入', () => {
    const result = assembleContext({ sections, contextWindow: 50_000, reservedForOutput: 1_000 });
    expect(result.dropped).toHaveLength(0);
    expect(result.sections.every((item) => item.included)).toBe(true);
    expect(result.text).toContain('## 硬规则');
    expect(result.overBudget).toBe(false);
  });

  it('预算紧张时先保留 protected，再裁 compressible', () => {
    const result = assembleContext({ sections, contextWindow: 1_200, reservedForOutput: 600 });
    const rules = result.sections.find((item) => item.key === 'rules');
    const blueprint = result.sections.find((item) => item.key === 'blueprint');
    expect(rules?.included).toBe(true);
    expect(blueprint?.included).toBe(true);
    expect(result.text).toContain('凡人不可飞行');
    expect(
      result.dropped.length > 0 || result.sections.some((item) => item.truncated)
    ).toBe(true);
  });

  it('protected 超过预算时仍然保留并标记超预算', () => {
    const result = assembleContext({
      sections: [
        { key: 'huge', title: '超大硬规则', content: '规则'.repeat(2_000), priority: 'protected' },
      ],
      contextWindow: 500,
      reservedForOutput: 200,
    });
    expect(result.text).toContain('超大硬规则');
    expect(result.overBudget).toBe(true);
  });
});

describe('selectSnapshotForChapter', () => {
  const payload: SnapshotPayload = {
    ...emptySnapshot(3),
    characters: [
      { id: 'ent_zhang', name: '张三', state: { realm: '筑基' } },
      { id: 'ent_li', name: '李四' },
      { id: 'ent_wang', name: '王五' },
    ],
    registry: [
      { id: 'ent_zhang', kind: 'character', aliases: [] },
      { id: 'ent_li', kind: 'character', aliases: [] },
      { id: 'ent_wang', kind: 'character', aliases: [] },
    ],
  };

  it('只保留蓝图指定与近期变化的实体', () => {
    const trimmed = selectSnapshotForChapter(payload, {
      mustAppear: ['ent_zhang'],
      povEntityId: null,
      recentEntityIds: ['ent_li'],
    });
    expect(trimmed.characters.map((item) => item.id)).toEqual(['ent_zhang', 'ent_li']);
    expect(trimmed.registry.map((item) => item.id)).toEqual(['ent_zhang', 'ent_li']);
  });

  it('没有任何焦点时回退到前几个角色', () => {
    const trimmed = selectSnapshotForChapter(payload, {
      mustAppear: [],
      povEntityId: null,
      recentEntityIds: [],
    });
    expect(trimmed.characters).toHaveLength(3);
  });
});

describe('上下文注入', () => {
  it('生成请求的 system 里带上蓝图与快照，输入清单记录预算', async () => {
    const db = await setup();
    const { provider, seen } = capturingProvider([
      output(
        changesFor('ch_1', {
          fact_updates: [
            { entity_id: 'ent_zhang', dim: 'state', field: 'realm', value: '筑基后期', reason: '服丹' },
          ],
        })
      ),
    ]);

    await runChapterPipeline({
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

    expect(seen).toHaveLength(1);
    const system = seen[0].system ?? '';
    expect(system).toContain('## 本章蓝图');
    expect(system).toContain('推进渡口线');
    expect(system).toContain('## 当前事实快照');
    expect(system).toContain('张三');
    expect(system).toContain('## 世界硬规则');

    const runRow = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.chapterId, 'ch_1')))[0];
    const manifest = JSON.parse(runRow.inputManifestJson ?? '{}');
    expect(manifest.contextTokens).toBeGreaterThan(0);
    expect(manifest.contextOverBudget).toBe(false);
    expect(Array.isArray(manifest.contextDropped)).toBe(true);
  });

  it('第一章没有摘要时不阻塞，仍能生成', async () => {
    const db = await setup();
    const { provider } = capturingProvider([output(changesFor('ch_1'))]);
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
    expect(outcome.status).toBe('canonical');
  });
});

describe('read_digest_chain', () => {
  it('返回最近章节的摘要', async () => {
    const db = await setup();
    const { provider } = capturingProvider([output(changesFor('ch_1'))]);

    await runChapterPipeline({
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

    const result = (await readDigestChainTool.execute(
      { limit: 3 },
      { db, workId: 'w_1', chapterId: 'ch_2', role: 'writer', now: () => 1_000 }
    )) as { as_of: number; digests: { chapterIdx: number; content: string }[] };

    expect(result.as_of).toBe(2);
    expect(result.digests).toHaveLength(1);
    expect(result.digests[0].chapterIdx).toBe(1);
  });
});
