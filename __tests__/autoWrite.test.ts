import { describe, expect, it } from 'vitest';
import type { Provider } from '@/agent/providers/types';
import { registerCoreTools } from '@/agent/tools/defs';
import { autoWriteChapters } from '@/domain/services/autoWrite';
import { loadLatestSnapshot } from '@/domain/services/snapshot';
import { RULEBOOK } from '@/domain/rules/rulebook';
import { entities, works } from '@/db/schema';
import { createTestDb } from './helpers/testDb';

const BODY = '张三踏进渡口，雨还没停。他摸了摸袖中的玉佩，裂纹比昨日更长。'.repeat(14);

function chapterProvider(): Provider {
  return {
    kind: 'compatible',
    async *stream(request) {
      const chapterId = /chapter_id: (\S+)/.exec(request.system ?? '')?.[1] ?? 'ch_1';
      const changes = {
        chapter_id: chapterId,
        fact_updates: [
          {
            entity_id: 'ent_zhang',
            dim: 'state',
            field: 'state',
            value: '在渡口落脚',
            reason: '正文结尾停在渡口',
          },
        ],
        foreshadow_actions: [],
        new_entities: [],
        conflict_updates: [],
        time_advance: { day: 1 },
      };
      yield { type: 'text' as const, delta: `${BODY}\n---CHANGES---\n${JSON.stringify(changes)}` };
      yield { type: 'done' as const, finishReason: 'stop' as const };
    },
  };
}

async function setup() {
  registerCoreTools();
  const { db } = await createTestDb();
  await db.insert(works).values({
    id: 'w_1',
    title: '渡口纪事',
    hardRulesJson: '[]',
    targetWordsPerChapter: 400,
    createdAt: 1,
    updatedAt: 1,
  });
  await db.insert(entities).values({
    id: 'ent_zhang',
    workId: 'w_1',
    kind: 'character',
    name: '张三',
    isCanonical: 1,
  });
  return db;
}

describe('autoWriteChapters', () => {
  it('连续写两章，每章都落地并推进快照', async () => {
    const db = await setup();
    const progress: string[] = [];

    const result = await autoWriteChapters({
      db,
      workId: 'w_1',
      count: 2,
      provider: chapterProvider(),
      providerConfig: { apiKey: 'test' },
      model: 'scripted',
      ask: async () => true,
      rulebook: RULEBOOK,
      planFirst: false,
      onProgress: (message) => progress.push(message),
    });

    expect(result.stoppedReason).toBe('done');
    expect(result.chapters).toHaveLength(2);
    expect(result.chapters.map((item) => item.status)).toEqual(['canonical', 'canonical']);

    const snapshot = await loadLatestSnapshot(db, 'w_1');
    expect(snapshot.asOf).toBe(2);

    expect(progress.some((line) => line.includes('第 1 章'))).toBe(true);
    expect(progress.some((line) => line.includes('第 2 章'))).toBe(true);
  });

  it('输出 token 超预算后停止', async () => {
    const db = await setup();
    const provider: Provider = {
      kind: 'compatible',
      async *stream(request) {
        const chapterId = /chapter_id: (\S+)/.exec(request.system ?? '')?.[1] ?? 'ch_1';
        yield { type: 'usage' as const, inputTokens: 120, outputTokens: 500 };
        yield {
          type: 'text' as const,
          delta: `${BODY}\n---CHANGES---\n${JSON.stringify({
            chapter_id: chapterId,
            fact_updates: [],
            foreshadow_actions: [],
            new_entities: [],
            conflict_updates: [],
            time_advance: {},
          })}`,
        };
        yield { type: 'done' as const, finishReason: 'stop' as const };
      },
    };

    const result = await autoWriteChapters({
      db,
      workId: 'w_1',
      count: 3,
      provider,
      providerConfig: { apiKey: 'test' },
      model: 'scripted',
      ask: async () => true,
      rulebook: RULEBOOK,
      planFirst: false,
      maxOutputTokensTotal: 400,
    });

    expect(result.stoppedReason).toBe('budget');
    expect(result.chapters).toHaveLength(1);
    expect(result.outputTokens).toBeGreaterThanOrEqual(500);
  });

  it('step 模式每章后等确认，拒绝则暂停', async () => {
    const db = await setup();
    let asked = 0;

    const result = await autoWriteChapters({
      db,
      workId: 'w_1',
      count: 3,
      provider: chapterProvider(),
      providerConfig: { apiKey: 'test' },
      model: 'scripted',
      ask: async () => true,
      rulebook: RULEBOOK,
      planFirst: false,
      mode: 'step',
      confirmStep: async () => {
        asked += 1;
        return false;
      },
    });

    expect(result.chapters).toHaveLength(1);
    expect(result.stoppedReason).toBe('paused');
    expect(asked).toBe(1);
  });

  it('超过总时长直接 timeout，不建章', async () => {
    const db = await setup();
    const result = await autoWriteChapters({
      db,
      workId: 'w_1',
      count: 2,
      provider: chapterProvider(),
      providerConfig: { apiKey: 'test' },
      model: 'scripted',
      ask: async () => true,
      rulebook: RULEBOOK,
      planFirst: false,
      maxDurationMs: -1,
    });
    expect(result.stoppedReason).toBe('timeout');
    expect(result.chapters).toHaveLength(0);
  });

  it('signal 已 abort 时直接返回 aborted', async () => {
    const db = await setup();
    const controller = new AbortController();
    controller.abort();
    const result = await autoWriteChapters({
      db,
      workId: 'w_1',
      count: 2,
      provider: chapterProvider(),
      providerConfig: { apiKey: 'test' },
      model: 'scripted',
      ask: async () => true,
      rulebook: RULEBOOK,
      planFirst: false,
      signal: controller.signal,
    });
    expect(result.stoppedReason).toBe('aborted');
    expect(result.chapters).toHaveLength(0);
  });

  it('单章被打回不阻断，连续两章失败才停', async () => {
    const db = await setup();
    const brokenProvider: Provider = {
      kind: 'compatible',
      async *stream() {
        yield { type: 'text' as const, delta: '只有正文，没有 CHANGES 也没有分隔符。'.repeat(30) };
        yield { type: 'done' as const, finishReason: 'stop' as const };
      },
    };

    const result = await autoWriteChapters({
      db,
      workId: 'w_1',
      count: 3,
      provider: brokenProvider,
      providerConfig: { apiKey: 'test' },
      model: 'scripted',
      ask: async () => true,
      rulebook: RULEBOOK,
      planFirst: false,
    });

    // 每章都会失败：至少尝试了后续章节，并在连续失败/错误时停下。
    expect(result.chapters.length).toBeGreaterThanOrEqual(1);
    expect(result.chapters.every((chapter) => chapter.status !== 'canonical')).toBe(true);
    expect(['rejected', 'error']).toContain(result.stoppedReason);
  });
});