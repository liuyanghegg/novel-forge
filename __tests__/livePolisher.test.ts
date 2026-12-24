import { eq } from 'drizzle-orm';
import { it } from 'vitest';
import { compatibleProvider } from '@/agent/providers/openai';
import type { FetchLike } from '@/agent/providers/types';
import { registerCoreTools } from '@/agent/tools/defs';
import { runPolisher } from '@/domain/pipeline/polisher';
import { chapterBlueprints, chapterRevisions, chapters, entities, works } from '@/db/schema';
import { RULEBOOK } from '@/domain/rules/rulebook';
import { createTestDb } from './helpers/testDb';

/**
 * 真实模型润色：默认跳过。
 * LIVE_MODEL_KEY=... LIVE_MODEL_BASE=... npm run test:live-polisher
 */
const API_KEY = process.env.LIVE_MODEL_KEY;
const BASE_URL = process.env.LIVE_MODEL_BASE;
const MODEL = process.env.LIVE_MODEL_NAME ?? 'DeepSeek-V4.1-Flash-1017';
const enabled = Boolean(API_KEY && BASE_URL);
const suite = enabled ? it : it.skip;

const CHANGES = {
  chapter_id: 'ch_1',
  fact_updates: [
    {
      entity_id: 'ent_zhang',
      dim: 'state',
      field: '处境',
      value: '在渡口摆渡为生',
      reason: '本章结尾接下摆渡的活',
    },
  ],
  foreshadow_actions: [],
  new_entities: [],
  conflict_updates: [],
  time_advance: { day: 1 },
};

const BODY = [
  '张三缓缓抬起头，眼中闪过一丝不易察觉的慌乱。',
  '他不禁想起三年前那个雨夜，仿佛一切就在昨天。',
  '老艄公似乎看出了什么，微微皱了皱眉。',
  '“你会水吗？”老艄公问。',
  '张三点了点头，没有多说话，只是把袖口的水拧干。',
  '渡口的雾还没散，石阶上湿淋淋的，踩上去发滑。',
  '远处传来篙子碰船帮的声音，一下一下，很轻。',
  '老艄公把竹篙横在膝上，等着他回话。',
  '张三低头看着自己的手，指节上还留着当年磨墨的痕。',
  '他终于开口，声音不高，却把那个字说得很清楚。',
  '老艄公点了点头，起身去解船绳，让他明日卯时来。',
].join('\n');

suite(
  '真实模型润色章节',
  async () => {
    registerCoreTools();
    const { db } = await createTestDb();
    await db.insert(works).values({
      id: 'w_polish',
      title: '渡口纪事',
      hardRulesJson: JSON.stringify(['没有修真元素']),
      targetWordsPerChapter: 200,
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert(chapters).values({ id: 'ch_1', workId: 'w_polish', idx: 1, title: '第1章', status: 'draft_ready' });
    await db.insert(entities).values({
      id: 'ent_zhang',
      workId: 'w_polish',
      kind: 'character',
      name: '张三',
      isCanonical: 1,
    });
    await db.insert(chapterBlueprints).values({
      id: 'bp_1',
      chapterId: 'ch_1',
      version: 1,
      goal: '张三接下摆渡的活',
      sceneBeatsJson: '[]',
      mustAppearJson: '[]',
      targetWords: 200,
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
      changesJson: JSON.stringify(CHANGES),
      createdAt: 1,
    });

    const result = await runPolisher({
      db,
      workId: 'w_polish',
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
      rulebook: RULEBOOK,
    });

    const revisions = await db
      .select({ id: chapterRevisions.id, changesJson: chapterRevisions.changesJson, content: chapterRevisions.content })
      .from(chapterRevisions)
      .where(eq(chapterRevisions.chapterId, 'ch_1'));
    const polished = revisions.find((row) => row.id === result.revisionId);

    let changesPreserved: boolean | null = null;
    if (polished?.changesJson) {
      try {
        changesPreserved = JSON.stringify(JSON.parse(polished.changesJson)) === JSON.stringify(CHANGES);
      } catch {
        changesPreserved = false;
      }
    }

    console.log(
      'LIVE_POLISHER_RESULT ' +
        JSON.stringify(
          {
            model: MODEL,
            note: result.note,
            revisionId: result.revisionId,
            hits: result.hits,
            bodyLength: result.content.length,
            originalLength: BODY.length,
            changesPreserved,
            preview: result.content.slice(0, 120),
            toolTrace: result.toolTrace ?? [],
            revisions: revisions.map((row) => ({
              id: row.id.slice(-6),
              length: row.content.length,
              preview: row.content.slice(0, 80),
            })),
          },
          null,
          2
        )
    );
  },
  300_000
);