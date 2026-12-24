import { describe, expect, it } from 'vitest';
import type { ChatRequest, Provider } from '@/agent/providers/types';
import { runChapterPipeline } from '@/domain/pipeline/chapterPipeline';
import { chapterBlueprints, chapters, entities, pipelineRuns, volumes, works } from '@/db/schema';
import type { AppDb } from '@/db/client';
import { createTestDb } from './helpers/testDb';

const BODY = '张三踏进渡口，雨还没停。他摸了摸袖中的玉佩，裂纹比昨日更长。'.repeat(14);
const CHAPTERS = 10;

function output(chapterId: string, idx: number): string {
  return `${BODY}\n---CHANGES---\n${JSON.stringify({
    chapter_id: chapterId,
    fact_updates: [
      { entity_id: 'ent_zhang', dim: 'state', field: 'state', value: `第${idx}章后留在渡口`, reason: '本章结尾' },
    ],
    foreshadow_actions: [],
    new_entities: [],
    conflict_updates: [],
    time_advance: { day: idx },
  })}`;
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
    title: '渡口纪事',
    hardRulesJson: '["没有修真元素"]',
    targetWordsPerChapter: 400,
    createdAt: 1,
    updatedAt: 1,
  });
  await db.insert(volumes).values({ id: 'v_1', workId: 'w_1', idx: 1, state: 'active' });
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

  for (let idx = 1; idx <= CHAPTERS; idx += 1) {
    await db.insert(chapters).values({
      id: `ch_${idx}`,
      workId: 'w_1',
      volumeId: 'v_1',
      idx,
      title: `第${idx}章`,
      status: 'planned',
    });
    await db.insert(chapterBlueprints).values({
      id: `bp_${idx}`,
      chapterId: `ch_${idx}`,
      version: 1,
      goal: `推进第${idx}章`,
      sceneBeatsJson: JSON.stringify([{ idx: 1, beat: '渡口遇袭' }]),
      mustAppearJson: '["ent_zhang"]',
      targetWords: 400,
      createdAt: 1,
      isActive: 1,
    });
  }

  return db;
}

describe('本地端到端：连写 10 章', () => {
  it('每章落地，快照递增，下一章读到上一章写入的状态', async () => {
    const db = await setup();
    const { provider, seen } = capturingProvider(
      Array.from({ length: CHAPTERS }, (_, index) => output(`ch_${index + 1}`, index + 1))
    );

    const outcomes = [];
    for (let idx = 1; idx <= CHAPTERS; idx += 1) {
      const outcome = await runChapterPipeline({
        db,
        workId: 'w_1',
        chapterId: `ch_${idx}`,
        provider,
        providerConfig: { apiKey: 'test' },
        model: 'scripted',
        contextWindow: 32_768,
        maxOutputTokens: 4_096,
        ask: async () => true,
        maxAttempts: 1,
        now: () => 1_000 + idx,
      });
      outcomes.push(outcome);
      expect(outcome.status).toBe('canonical');
    }

    expect(seen).toHaveLength(CHAPTERS);
    expect(seen[0].system).not.toContain('第1章后留在渡口');
    expect(seen[9].system).toContain('第9章后留在渡口');
    expect(seen[9].system).not.toContain('第10章后留在渡口');

    const manifests = await db.select().from(pipelineRuns);
    expect(manifests.length).toBeGreaterThanOrEqual(CHAPTERS);
    for (const manifest of manifests) {
      const parsed = JSON.parse(manifest.inputManifestJson ?? '{}');
      expect(parsed.contextWindow).toBe(32_768);
      expect(parsed.contextOverBudget).toBe(false);
      expect(parsed.snapshotTrimmed).toBe(false);
    }
  });

  it('窗口小于输出预留时仍能落地，但会如实记下超预算状态', async () => {
    const db = await setup();
    const { provider } = capturingProvider(
      Array.from({ length: 2 }, (_, index) => output(`ch_${index + 1}`, index + 1))
    );

    const outcome = await runChapterPipeline({
      db,
      workId: 'w_1',
      chapterId: 'ch_1',
      provider,
      providerConfig: { apiKey: 'test' },
      model: 'scripted',
      contextWindow: 900,
      maxOutputTokens: 1_024,
      ask: async () => true,
      maxAttempts: 1,
      now: () => 2_000,
    });

    expect(outcome.status).toBe('canonical');
    const run = (await db.select().from(pipelineRuns))[0];
    const parsed = JSON.parse(run.inputManifestJson ?? '{}');
    expect(parsed.contextWindow).toBe(900);
    expect(parsed.contextOverBudget).toBe(true);
  });
});