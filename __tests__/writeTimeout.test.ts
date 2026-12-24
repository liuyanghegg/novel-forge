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
  '沈舟摇摇头，把斗笠压低。',
  '他知道今夜不该有客。',
  '可船头还是响起了一声轻叩。',
  '他握紧了桨，喉咙发紧。',
  '来人的影子落在水里，没有倒影。',
  '风从江心吹回来，带着腥味。',
  '沈舟想起父亲临终那句话：别问名字。',
  '他把船撑离岸，桨声一下一下。',
  '雾合上来，把渡口盖住了。',
  '他把桨插进水里，船身一沉。',
  '来人裹着湿透的旧袍，脸藏在阴影里。',
  '沈舟没有回头，只问了一句：去哪儿。',
  '对方不答，只把一枚铜钱放在船板上。',
  '铜钱上的字被磨平了，边缘缺了一角。',
  '桨声停了，四下里只剩雨。',
].join('');

async function setup(targetWords: number): Promise<AppDb> {
  const { db } = await createTestDb();
  await db.insert(works).values({
    id: 'w_to',
    title: '超时',
    hardRulesJson: '[]',
    targetWordsPerChapter: targetWords,
    createdAt: 1,
    updatedAt: 1,
  });
  await db.insert(chapters).values({ id: 'c_to', workId: 'w_to', idx: 1, status: 'planned' });
  await db.insert(chapterBlueprints).values({
    id: 'bp_to',
    chapterId: 'c_to',
    version: 1,
    goal: '推进',
    sceneBeatsJson: JSON.stringify(['渡口遇袭']),
    targetWords,
    isActive: 1,
    createdAt: 1,
  });
  await db.insert(entities).values({ id: 'ent_to', workId: 'w_to', kind: 'character', name: '沈舟' });
  return db;
}

async function run(targetWords: number) {
  const db = await setup(targetWords);
  const seen: number[] = [];
  const provider: Provider = {
    kind: 'compatible',
    async *stream(request) {
      seen.push(request.timeoutMs ?? 0);
      const matched = /chapter_id:\s*(\S+)/.exec(request.system ?? '');
      const changes = {
        chapter_id: matched?.[1] ?? 'c_to',
        fact_updates: [],
        foreshadow_actions: [],
        new_entities: [],
        conflict_updates: [],
        time_advance: {},
      };
      yield { type: 'text' as const, delta: `${BODY}\n---CHANGES---\n${JSON.stringify(changes)}` };
      yield { type: 'done' as const, finishReason: 'stop' as const };
    },
  };
  await runChapterPipeline({
    db,
    workId: 'w_to',
    chapterId: 'c_to',
    provider,
    providerConfig: { apiKey: 'test' },
    model: 'scripted',
    ask: async () => true,
    maxAttempts: 1,
    now: () => 1_000,
  });
  return seen;
}

describe('writer 请求超时按目标字数放大', () => {
  it('3000 字目标给到 360s', async () => {
    const seen = await run(3000);
    expect(seen[0]).toBe(360_000);
  });

  it('小目标仍不低于 180s', async () => {
    const seen = await run(300);
    expect(seen[0]).toBe(180_000);
  });
});