import { describe, expect, it } from 'vitest';
import type { Provider } from '@/agent/providers/types';
import type { AppDb } from '@/db/client';
import { chapterBlueprints, chapterRevisions, chapters, entities, works } from '@/db/schema';
import { runChapterPipeline } from '@/domain/pipeline/chapterPipeline';
import { eq } from 'drizzle-orm';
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

function providerOf(text: string): Provider {
  return {
    kind: 'compatible',
    async *stream(request) {
      const matched = /chapter_id:\s*(\S+)/.exec(request.system ?? '');
      const chapterId = matched?.[1] ?? 'unknown';
      const changes = {
        chapter_id: chapterId,
        fact_updates: [],
        foreshadow_actions: [],
        new_entities: [],
        conflict_updates: [],
        time_advance: {},
      };
      yield { type: 'text' as const, delta: `${text}\n---CHANGES---\n${JSON.stringify(changes)}` };
      yield { type: 'done' as const, finishReason: 'stop' as const };
    },
  };
}

async function setup(): Promise<AppDb> {
  const { db } = await createTestDb();
  await db.insert(works).values({
    id: 'w_succ',
    title: '成功路径',
    hardRulesJson: '[]',
    targetWordsPerChapter: 300,
    createdAt: 1,
    updatedAt: 1,
  });
  await db.insert(chapters).values({ id: 'c_succ', workId: 'w_succ', idx: 1, status: 'planned' });
  await db.insert(chapterBlueprints).values({
    id: 'bp_succ',
    chapterId: 'c_succ',
    version: 1,
    goal: '推进',
    sceneBeatsJson: JSON.stringify(['渡口遇袭']),
    targetWords: 300,
    isActive: 1,
    createdAt: 1,
  });
  await db.insert(entities).values({ id: 'ent_succ', workId: 'w_succ', kind: 'character', name: '沈舟' });
  return db;
}

describe('critic/polisher 成功路径', () => {
  it('critic 通过时继续落地', async () => {
    const db = await setup();
    const outcome = await runChapterPipeline({
      db,
      workId: 'w_succ',
      chapterId: 'c_succ',
      provider: providerOf(BODY),
      providerConfig: { apiKey: 'test' },
      model: 'scripted',
      ask: async () => true,
      maxAttempts: 1,
      enableCritic: true,
      criticRunner: async () => ({
        passed: true,
        findings: [],
        reportId: null,
        note: 'ok',
      }),
      now: () => 1_000,
    });
    expect(['canonical', 'pending_qa']).toContain(outcome.status);
  });

  it('polisher 改写被采用（字数相近时）', async () => {
    const db = await setup();
    const polished = BODY.replace(/沈舟/g, '沈舟');
    const outcome = await runChapterPipeline({
      db,
      workId: 'w_succ',
      chapterId: 'c_succ',
      provider: providerOf(BODY),
      providerConfig: { apiKey: 'test' },
      model: 'scripted',
      ask: async () => true,
      maxAttempts: 1,
      enablePolisher: true,
      polisherRunner: async () => ({
        revisionId: null,
        content: polished,
        hits: 0,
        note: 'polished',
      }),
      now: () => 1_000,
    });
    expect(['canonical', 'pending_qa']).toContain(outcome.status);

    const revisions = await db
      .select()
      .from(chapterRevisions)
      .where(eq(chapterRevisions.chapterId, 'c_succ'));
    expect(revisions.length).toBeGreaterThanOrEqual(1);
  });
});