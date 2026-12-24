import { expect, it } from 'vitest';
import { compatibleProvider } from '@/agent/providers/openai';
import type { FetchLike } from '@/agent/providers/types';
import { registerCoreTools } from '@/agent/tools/defs';
import { chapterBlueprints, chapters, entities, works } from '@/db/schema';
import { runChapterPipeline } from '@/domain/pipeline/chapterPipeline';
import { RULEBOOK } from '@/domain/rules/rulebook';
import { createTestDb } from './helpers/testDb';

/**
 * 单章 3000 字验证（检查思考模型是否还截断）：
 * LIVE_MODEL_KEY=... LIVE_MODEL_BASE=... npx vitest run __tests__/liveSingleChapter.test.ts
 */
const KEY = process.env.LIVE_MODEL_KEY;
const BASE = process.env.LIVE_MODEL_BASE;
const MODEL = process.env.LIVE_MODEL_NAME ?? 'DeepSeek-V4.1-Flash-1017';
const suite = KEY && BASE ? it : it.skip;

suite('单章 3000 字（宽输出预算）', async () => {
  registerCoreTools();
  const { db } = await createTestDb();
  await db.insert(works).values({
    id: 'w_one',
    title: '夜渡无归人',
    genre: '悬疑',
    premise: '渡口少年替亡父摆渡，夜船上出现不该存在的乘客',
    protagonist: '沈舟',
    hardRulesJson: JSON.stringify(['没有修真元素']),
    targetWordsPerChapter: 3000,
    createdAt: 1,
    updatedAt: 1,
  });
  await db.insert(chapters).values({ id: 'c_one', workId: 'w_one', idx: 1, status: 'planned' });
  await db.insert(chapterBlueprints).values({
    id: 'bp_one',
    chapterId: 'c_one',
    version: 1,
    goal: '建立沈舟的处境与夜船异客的钩子',
    sceneBeatsJson: JSON.stringify([
      '沈舟接手渡口，首夜便觉船身异常',
      '无名乘客登船，点名要见其父',
      '船至江心，乘客身影映出无影',
    ]),
    targetWords: 3000,
    isActive: 1,
    createdAt: 1,
  });
  await db.insert(entities).values({
    id: 'ent_shen',
    workId: 'w_one',
    kind: 'character',
    name: '沈舟',
    profileJson: JSON.stringify({ 身份: '摆渡人', 欲望: '查清父亲的旧案' }),
    isCanonical: 1,
  });

  const startedAt = Date.now();
  const outcome = await runChapterPipeline({
    db,
    workId: 'w_one',
    chapterId: 'c_one',
    provider: compatibleProvider,
    providerConfig: {
      apiKey: KEY as string,
      baseUrl: BASE,
      fetchImpl: fetch as unknown as FetchLike,
    },
    model: MODEL,
    contextWindow: 32_768,
    maxOutputTokens: 1_048_576,
    ask: async () => true,
    maxAttempts: 2,
    bannedWords: [...RULEBOOK.banned_words],
    now: () => Date.now(),
  });

  console.log(
    'SINGLE_CHAPTER',
    JSON.stringify({
      status: outcome.status,
      words: 'words' in outcome ? outcome.words : undefined,
      attempts: outcome.attempts,
      failures: outcome.status === 'rejected' ? outcome.failures : undefined,
      seconds: Math.round((Date.now() - startedAt) / 1000),
    })
  );

  if (outcome.status === 'rejected') {
    throw new Error('被门禁打回：' + outcome.failures.map((f) => f.message).join('; '));
  }
  expect('words' in outcome ? outcome.words : 0).toBeGreaterThanOrEqual(2_000);
}, 1_500_000);