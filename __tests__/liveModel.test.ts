import { desc, eq } from 'drizzle-orm';
import { it } from 'vitest';
import { compatibleProvider } from '@/agent/providers/openai';
import { registerCoreTools } from '@/agent/tools/defs';
import type { FetchLike, Provider } from '@/agent/providers/types';
import { runChapterPipeline } from '@/domain/pipeline/chapterPipeline';
import { chapterBlueprints, chapters, entities, pipelineRuns, volumes, works } from '@/db/schema';
import { createTestDb } from './helpers/testDb';

/**
 * 真实模型冒烟：默认跳过，只有显式配了环境变量才跑，避免全量测试打网络。
 * LIVE_MODEL_KEY=xxx LIVE_MODEL_BASE=https://.../v1 LIVE_MODEL_NAME=GLM-5.2 npm test -- liveModel
 */
const API_KEY = process.env.LIVE_MODEL_KEY;
const BASE_URL = process.env.LIVE_MODEL_BASE;
const MODEL = process.env.LIVE_MODEL_NAME ?? 'GLM-5.2';
const CHAPTER_COUNT = Number(process.env.LIVE_CHAPTERS ?? 3);
const TARGET_WORDS = Number(process.env.LIVE_TARGET_WORDS ?? 400);
const enabled = Boolean(API_KEY && BASE_URL);

const suite = enabled ? it : it.skip;

async function seed(db: Awaited<ReturnType<typeof createTestDb>>['db']) {
  await db.insert(works).values({
    id: 'w_live',
    title: '渡口纪事',
    genre: '古风',
    premise: '落第书生在南方渡口讨生活，卷入一桩旧案。',
    hardRulesJson: JSON.stringify(['没有修真元素', '不出现现代器物']),
    targetWordsPerChapter: TARGET_WORDS,
    createdAt: 1,
    updatedAt: 1,
  });
  await db.insert(volumes).values({ id: 'v_1', workId: 'w_live', idx: 1, state: 'active' });
  await db.insert(entities).values({
    id: 'ent_zhang',
    workId: 'w_live',
    kind: 'character',
    name: '张三',
    aliasesJson: '["三哥"]',
    profileJson: JSON.stringify({ 身份: '落第书生', 处境: '在渡口替人写信' }),
    status: 'active',
    firstChapterIdx: 1,
    isCanonical: 1,
  });

  for (let idx = 1; idx <= 3; idx += 1) {
    await db.insert(chapters).values({
      id: `ch_${idx}`,
      workId: 'w_live',
      volumeId: 'v_1',
      idx,
      title: `第${idx}章`,
      status: 'planned',
    });
    await db.insert(chapterBlueprints).values({
      id: `bp_${idx}`,
      chapterId: `ch_${idx}`,
      version: 1,
      goal: idx === 1 ? '张三在渡口接下摆渡的活' : idx === 2 ? '旧案线索浮出' : '与旧案对手正面撞上',
      sceneBeatsJson: JSON.stringify([
        { idx: 1, beat: idx === 1 ? '雨中渡口，张三初到' : '旧识带来消息' },
        { idx: 2, beat: '对话里透出旧案' },
      ]),
      mustAppearJson: JSON.stringify(['ent_zhang']),
      targetWords: TARGET_WORDS,
      createdAt: 1,
      isActive: 1,
    });
  }
}

suite(
  '真实模型冒烟：连写三章',
  async () => {
    registerCoreTools();
    const { db } = await createTestDb();
    await seed(db);

    const chunks: string[] = [];
    const tap: Provider = {
      kind: compatibleProvider.kind,
      async *stream(request, config) {
        for await (const event of compatibleProvider.stream(request, config)) {
          if (event.type === 'text') chunks.push(event.delta);
          yield event;
        }
      },
    };

    const results: unknown[] = [];
    for (let idx = 1; idx <= CHAPTER_COUNT; idx += 1) {
      chunks.length = 0;
      const started = Date.now();
      const outcome = await runChapterPipeline({
        db,
        workId: 'w_live',
        chapterId: `ch_${idx}`,
        provider: tap,
        providerConfig: {
          apiKey: API_KEY as string,
          baseUrl: BASE_URL,
          fetchImpl: fetch as unknown as FetchLike,
        },
        model: MODEL,
        contextWindow: 32_768,
        maxOutputTokens: 4_096,
        ask: async () => true,
        maxAttempts: 2,
        now: () => Date.now(),
      });

      const run = (
        await db.select().from(pipelineRuns).orderBy(desc(pipelineRuns.startedAt)).limit(1)
      )[0];
      const manifest = run?.inputManifestJson ? JSON.parse(run.inputManifestJson) : null;

      results.push({
        chapter: idx,
        secs: Math.round((Date.now() - started) / 1000),
        status: outcome.status,
        words: 'words' in outcome ? outcome.words : null,
        attempts: outcome.attempts,
        failures: outcome.status === 'rejected' ? outcome.failures.map((f) => `${f.code}:${f.message}`) : [],
        contextTokens: manifest?.contextTokens ?? null,
        contextOverBudget: manifest?.contextOverBudget ?? null,
        snapshotTrimmed: manifest?.snapshotTrimmed ?? null,
        rawTail: chunks.join('').slice(-700),
      });
    }

    console.log('LIVE_RESULT ' + JSON.stringify(results, null, 2));
  },
  900_000
);