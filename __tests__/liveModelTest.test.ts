import { it } from 'vitest';
import { compatibleProvider } from '@/agent/providers/openai';
import type { FetchLike } from '@/agent/providers/types';
import { testModel } from '@/domain/services/modelTest';

/**
 * 真实模型连通性测试：默认跳过。
 * LIVE_MODEL_KEY=... LIVE_MODEL_BASE=... LIVE_MODEL_NAME=... npx vitest run __tests__/liveModelTest.test.ts
 */
const API_KEY = process.env.LIVE_MODEL_KEY;
const BASE_URL = process.env.LIVE_MODEL_BASE;
const MODEL = process.env.LIVE_MODEL_NAME ?? 'DeepSeek-V4.1-Flash-1017';
const suite = API_KEY && BASE_URL ? it : it.skip;

suite('真实模型连通性测试', async () => {
  const result = await testModel(
    compatibleProvider,
    { apiKey: API_KEY as string, baseUrl: BASE_URL, fetchImpl: fetch as unknown as FetchLike },
    MODEL
  );
  console.log('MODEL_TEST_RESULT', JSON.stringify(result));
}, 60_000);