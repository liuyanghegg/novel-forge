import { and, eq } from 'drizzle-orm';
import { it } from 'vitest';
import { compatibleProvider } from '@/agent/providers/openai';
import type { FetchLike } from '@/agent/providers/types';
import { registerCoreTools } from '@/agent/tools/defs';
import { runCritic } from '@/domain/pipeline/critic';
import { chapterBlueprints, chapterRevisions, chapters, entities, works } from '@/db/schema';
import { createTestDb } from './helpers/testDb';

/**
 * 真实模型校验：默认跳过。
 * LIVE_MODEL_KEY=... LIVE_MODEL_BASE=... npm run test:live-critic
 */
const API_KEY = process.env.LIVE_MODEL_KEY;
const BASE_URL = process.env.LIVE_MODEL_BASE;
const MODEL = process.env.LIVE_MODEL_NAME ?? 'DeepSeek-V4.1-Flash-1017';
const enabled = Boolean(API_KEY && BASE_URL);
const suite = enabled ? it : it.skip;

const BODY = [
  '张三蹲在渡口的石阶上，手里捏着半截秃笔，替人写一封家书。',
  '雨点打在他袖口，墨迹洇开一团。他抬头看了看江面，雾里没有船。',
  '老艄公从棚子里出来，问他会不会水。张三说会。',
  '老艄公便让他明日来替一趟摆渡，管一顿饭，给三文钱。',
].join('\n');

suite(
  '真实模型校验章节',
  async () => {
    registerCoreTools();
    const { db } = await createTestDb();
    await db.insert(works).values({
      id: 'w_critic',
      title: '渡口纪事',
      hardRulesJson: JSON.stringify(['没有修真元素']),
      targetWordsPerChapter: 400,
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert(chapters).values({ id: 'ch_1', workId: 'w_critic', idx: 1, title: '第1章', status: 'canonical' });
    await db.insert(entities).values({
      id: 'ent_zhang',
      workId: 'w_critic',
      kind: 'character',
      name: '张三',
      isCanonical: 1,
    });
    await db.insert(chapterBlueprints).values({
      id: 'bp_1',
      chapterId: 'ch_1',
      version: 1,
      goal: '张三在渡口接下摆渡的活',
      sceneBeatsJson: JSON.stringify([{ idx: 1, beat: '雨中渡口，张三初到' }, { idx: 2, beat: '老艄公试探他会不会水' }]),
      mustAppearJson: '["ent_zhang"]',
      targetWords: 400,
      createdAt: 1,
      isActive: 1,
    });
    await db.insert(chapterRevisions).values({
      id: 'rev_1',
      chapterId: 'ch_1',
      version: 1,
      content: BODY,
      contentHash: 'h1',
      source: 'writer',
      changesJson: JSON.stringify({
        chapter_id: 'ch_1',
        fact_updates: [],
        foreshadow_actions: [],
        new_entities: [],
        conflict_updates: [],
        time_advance: {},
      }),
      createdAt: 1,
    });
    await db.update(chapters).set({ canonicalRevisionId: 'rev_1' }).where(eq(chapters.id, 'ch_1'));

    const verdict = await runCritic({
      db,
      workId: 'w_critic',
      chapterId: 'ch_1',
      revisionId: 'rev_1',
      provider: compatibleProvider,
      providerConfig: {
        apiKey: API_KEY as string,
        baseUrl: BASE_URL,
        fetchImpl: fetch as unknown as FetchLike,
      },
      model: MODEL,
      ask: async () => true,
    });

    console.log(
      'LIVE_CRITIC_RESULT ' +
        JSON.stringify(
          {
            model: MODEL,
            passed: verdict.passed,
            note: verdict.note,
            findings: verdict.findings,
            reportId: verdict.reportId,
            toolTrace: verdict.toolTrace ?? [],
          },
          null,
          2
        )
    );
  },
  300_000
);