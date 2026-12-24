import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Provider } from '@/agent/providers/types';
import type { AppDb } from '@/db/client';
import { chapterBlueprints, chapters, works } from '@/db/schema';
import type { Changes } from '@/domain/protocol/changes';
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
  '他忽然闻到一股陈年的酒气。',
].join('');

function changesFor(): Changes {
  return {
    chapter_id: 'c_cp',
    fact_updates: [],
    foreshadow_actions: [],
    new_entities: [],
    conflict_updates: [],
    time_advance: {},
  };
}

function scriptedProvider(): Provider {
  return {
    kind: 'compatible',
    async *stream() {
      yield { type: 'text', delta: `${BODY}\n---CHANGES---\n${JSON.stringify(changesFor())}` };
      yield { type: 'done', finishReason: 'stop' };
    },
  };
}

async function setup(): Promise<AppDb> {
  const { db } = await createTestDb();
  await db.insert(works).values({
    id: 'w_cp',
    title: 'critic/polisher',
    hardRulesJson: '[]',
    targetWordsPerChapter: 300,
    createdAt: 1,
    updatedAt: 1,
  });
  await db.insert(chapters).values({ id: 'c_cp', workId: 'w_cp', idx: 1, status: 'planned' });
  await db.insert(chapterBlueprints).values({
    id: 'bp_cp',
    chapterId: 'c_cp',
    version: 1,
    goal: '推进',
    sceneBeatsJson: JSON.stringify(['渡口遇袭']),
    targetWords: 300,
    isActive: 1,
    createdAt: 1,
  });
  return db;
}

const base = (db: AppDb) => ({
  db,
  workId: 'w_cp',
  chapterId: 'c_cp',
  provider: scriptedProvider(),
  providerConfig: { apiKey: 'test' },
  model: 'test-model',
  ask: async () => true,
  maxAttempts: 1,
  now: () => 1_000,
  deferHeavy: true,
});

describe('critic 与 polisher 的异常路径', () => {
  it('critic 给出 findings 时打回，章节不落地', async () => {
    const db = await setup();
    const outcome = await runChapterPipeline({
      ...base(db),
      enableCritic: true,
      criticRunner: async () => ({
        passed: false,
        findings: [{ code: 'G006', message: '字数不足', severity: 'error' } as never],
        reportId: null,
        note: '字数不足',
      }),
    });
    expect(outcome.status).toBe('rejected');
    const rows = await db.select().from(chapters).where(eq(chapters.id, 'c_cp'));
    expect(rows[0].status).not.toBe('canonical');
  });

  it('polisher 返回空内容时保留初稿', async () => {
    const db = await setup();
    const outcome = await runChapterPipeline({
      ...base(db),
      enablePolisher: true,
      polisherRunner: async () => ({ revisionId: null, content: '', hits: 0, note: 'empty' }),
    });
    expect(['canonical', 'pending_qa']).toContain(outcome.status);
  });

  it('polisher 抛错时保留初稿且不中断', async () => {
    const db = await setup();
    const outcome = await runChapterPipeline({
      ...base(db),
      enablePolisher: true,
      polisherRunner: async () => {
        throw new Error('polisher crashed');
      },
    });
    expect(['canonical', 'pending_qa']).toContain(outcome.status);
  });
});