import { it } from 'vitest';
import { compatibleProvider } from '@/agent/providers/openai';
import type { FetchLike } from '@/agent/providers/types';
import { runTurn } from '@/agent/runtime/turnLoop';
import { chapters, entities, works } from '@/db/schema';
import { resolveMentions } from '@/domain/services/resolveMentions';
import { createTestDb } from './helpers/testDb';

/**
 * @ 引用的真实模型验证：引用块进入 system 后，模型回答应使用引用里的信息。
 * LIVE_MODEL_KEY=... LIVE_MODEL_BASE=... npx vitest run __tests__/liveMention.test.ts
 */
const KEY = process.env.LIVE_MODEL_KEY;
const BASE = process.env.LIVE_MODEL_BASE;
const MODEL = process.env.LIVE_MODEL_NAME ?? 'DeepSeek-V4.1-Flash-1017';
const suite = KEY && BASE ? it : it.skip;

suite('真实模型 @ 引用', async () => {
  const { db } = await createTestDb();
  await db.insert(works).values({ id: 'w_ref', title: '渡口纪事', createdAt: 1, updatedAt: 1 });
  await db.insert(entities).values({
    id: 'ent_ref',
    workId: 'w_ref',
    kind: 'character',
    name: '沈舟',
    profileJson: JSON.stringify({ 身份: '摆渡人', 秘密: '怕水' }),
  });
  await db.insert(chapters).values({
    id: 'c_ref',
    workId: 'w_ref',
    idx: 1,
    title: '夜船初渡',
    status: 'canonical',
  });

  const mentionBlock = await resolveMentions(db, 'w_ref', ['沈舟']);
  const turn = await runTurn({
    provider: compatibleProvider,
    config: {
      apiKey: KEY as string,
      baseUrl: BASE,
      fetchImpl: fetch as unknown as FetchLike,
    },
    request: {
      model: MODEL,
      system: ['你是资料助手，只根据下面引用的资料回答。', mentionBlock].join('\n'),
      messages: [{ role: 'user', content: '沈舟是谁？他怕什么？' }],
      temperature: 0.2,
      maxTokens: 200,
    },
    ctx: {} as never,
    ask: async () => true,
    maxRounds: 1,
  });
  console.log('MENTION_REPLY', turn.text);
  // 引用块里写了「摆渡人」与「怕水」，模型应至少复述其一。
  if (!/摆渡|怕水/.test(turn.text)) {
    throw new Error(`回复未使用引用信息：${turn.text}`);
  }
}, 120_000);