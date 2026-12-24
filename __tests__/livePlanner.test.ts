import { and, eq } from 'drizzle-orm';
import { it } from 'vitest';
import { compatibleProvider } from '@/agent/providers/openai';
import type { FetchLike } from '@/agent/providers/types';
import { registerCoreTools } from '@/agent/tools/defs';
import { runPlanner } from '@/domain/pipeline/planner';
import { chapterBlueprints, chapters, entities, works } from '@/db/schema';
import { createTestDb } from './helpers/testDb';

/**
 * 真实模型规划：默认跳过。
 * LIVE_MODEL_KEY=... LIVE_MODEL_BASE=... npm run test:live-planner
 */
const API_KEY = process.env.LIVE_MODEL_KEY;
const BASE_URL = process.env.LIVE_MODEL_BASE;
const MODEL = process.env.LIVE_MODEL_NAME ?? 'DeepSeek-V4.1-Flash-1017';
const enabled = Boolean(API_KEY && BASE_URL);
const suite = enabled ? it : it.skip;

suite(
  '真实模型规划蓝图',
  async () => {
    registerCoreTools();
    const { db } = await createTestDb();
    await db.insert(works).values({
      id: 'w_plan',
      title: '渡口纪事',
      genre: '古风',
      premise: '落第书生在渡口讨生活，卷入一桩旧案。',
      hardRulesJson: JSON.stringify(['没有修真元素', '不出现现代器物']),
      targetWordsPerChapter: 1000,
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert(chapters).values({ id: 'ch_1', workId: 'w_plan', idx: 1, title: '第1章' });
    await db.insert(entities).values({
      id: 'ent_zhang',
      workId: 'w_plan',
      kind: 'character',
      name: '张三',
      profileJson: JSON.stringify({ 身份: '落第书生', 处境: '在渡口替人写信' }),
      isCanonical: 1,
    });

    const result = await runPlanner({
      db,
      workId: 'w_plan',
      chapterId: 'ch_1',
      provider: compatibleProvider,
      providerConfig: {
        apiKey: API_KEY as string,
        baseUrl: BASE_URL,
        fetchImpl: fetch as unknown as FetchLike,
      },
      model: MODEL,
      ask: async () => true,
    });

    const rows = await db
      .select()
      .from(chapterBlueprints)
      .where(and(eq(chapterBlueprints.chapterId, 'ch_1'), eq(chapterBlueprints.isActive, 1)));
    const blueprint = rows[0];

    console.log(
      'LIVE_PLANNER_RESULT ' +
        JSON.stringify(
          {
            model: MODEL,
            note: result.note,
            version: result.version,
            toolTrace: result.toolTrace ?? [],
            goal: blueprint?.goal ?? null,
            beats: blueprint?.sceneBeatsJson ? JSON.parse(blueprint.sceneBeatsJson) : null,
            mustAppear: blueprint?.mustAppearJson ? JSON.parse(blueprint.mustAppearJson) : null,
            targetWords: blueprint?.targetWords ?? null,
          },
          null,
          2
        )
    );
  },
  300_000
);