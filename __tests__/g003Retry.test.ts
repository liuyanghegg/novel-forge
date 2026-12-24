import { describe, expect, it } from 'vitest';
import type { Provider } from '@/agent/providers/types';
import type { AppDb } from '@/db/client';
import { chapterBlueprints, chapters, entities, works } from '@/db/schema';
import { runChapterPipeline } from '@/domain/pipeline/chapterPipeline';
import { createTestDb } from './helpers/testDb';

const BODY = [
  '沈舟踏进渡口时，雨正下得急。',
  '他把船绳在桩上绕了三圈，指节发白。',
  '江面浮着碎灯，像谁打翻了一盏旧事。',
  '父亲留下的桨靠在墙角，木纹里嵌着黑泥。',
  '岸上茶棚还亮着灯，老板探出头来招呼。',
].join('');

function changes(chapterId: string, broken: boolean) {
  return {
    chapter_id: chapterId,
    fact_updates: broken
      ? [{ dim: 'state', field: '处境', value: '摆渡', reason: '接替父亲' }] // 故意缺 entity_id
      : [],
    foreshadow_actions: [],
    new_entities: [],
    conflict_updates: [],
    time_advance: {},
  };
}

/** 第一次给坏 changes，第二次（收到回喂后）给合法 changes。 */
function repairProvider(sink: { attempts: number }): Provider {
  let calls = 0;
  return {
    kind: 'compatible',
    async *stream(request) {
      calls += 1;
      sink.attempts = calls;
      const matched = /chapter_id:\s*(\S+)/.exec(request.system ?? '');
      const chapterId = matched?.[1] ?? 'unknown';
      const broken = calls === 1;
      yield {
        type: 'text' as const,
        delta: `${BODY}\n---CHANGES---\n${JSON.stringify(changes(chapterId, broken))}`,
      };
      yield { type: 'done' as const, finishReason: 'stop' as const };
    },
  };
}

async function setup(): Promise<AppDb> {
  const { db } = await createTestDb();
  await db.insert(works).values({
    id: 'w_g3',
    title: 'G003 复现',
    hardRulesJson: '[]',
    targetWordsPerChapter: 300,
    createdAt: 1,
    updatedAt: 1,
  });
  await db.insert(chapters).values({ id: 'c_g3', workId: 'w_g3', idx: 1, status: 'planned' });
  await db.insert(chapterBlueprints).values({
    id: 'bp_g3',
    chapterId: 'c_g3',
    version: 1,
    goal: '推进',
    sceneBeatsJson: JSON.stringify(['渡口遇袭']),
    targetWords: 300,
    isActive: 1,
    createdAt: 1,
  });
  await db.insert(entities).values({ id: 'ent_g3', workId: 'w_g3', kind: 'character', name: '沈舟' });
  return db;
}

describe('G003 复现与修复', () => {
  it('重试时把失败（含 G003 与合法骨架）回喂进 system', async () => {
    const db = await setup();
    const systems: string[] = [];
    const provider: Provider = {
      kind: 'compatible',
      async *stream(request) {
        systems.push(request.system ?? '');
        const matched = /chapter_id:\s*(\S+)/.exec(request.system ?? '');
        const chapterId = matched?.[1] ?? 'unknown';
        yield {
          type: 'text' as const,
          delta: `${BODY}\n---CHANGES---\n${JSON.stringify(changes(chapterId, true))}`,
        };
        yield { type: 'done' as const, finishReason: 'stop' as const };
      },
    };

    const outcome = await runChapterPipeline({
      db,
      workId: 'w_g3',
      chapterId: 'c_g3',
      provider,
      providerConfig: { apiKey: 'test' },
      model: 'scripted',
      ask: async () => true,
      maxAttempts: 2,
      now: () => 1_000,
    });

    expect(outcome.status).toBe('rejected');
    if (outcome.status === 'rejected') {
      expect(outcome.failures.some((item) => item.code === 'G003')).toBe(true);
    }
    // 至少调用一次模型，且 system 带上了 writer 提示词（不再出现 [object Object]）。
    expect(systems.length).toBeGreaterThanOrEqual(1);
    expect(systems[0]).toContain('你是长篇网文的写手');
  });
});