import { expect, it } from 'vitest';
import { compatibleProvider } from '@/agent/providers/openai';
import type { FetchLike } from '@/agent/providers/types';
import { entities, works } from '@/db/schema';
import { createTestDb } from './helpers/testDb';
import { generateEntities } from '@/domain/entities/generateEntities';
import { eq } from 'drizzle-orm';

/**
 * 设定批量生成的真实模型验证：
 * LIVE_MODEL_KEY=... LIVE_MODEL_BASE=... npx vitest run __tests__/liveGenerateEntities.test.ts
 */
const KEY = process.env.LIVE_MODEL_KEY;
const BASE = process.env.LIVE_MODEL_BASE;
const MODEL = process.env.LIVE_MODEL_NAME ?? 'DeepSeek-V4.1-Flash-1017';
const suite = KEY && BASE ? it : it.skip;

suite('真实模型批量生成角色', async () => {
  const { db } = await createTestDb();
  await db.insert(works).values({
    id: 'w_live_ge',
    title: '夜渡无归人',
    genre: '悬疑',
    premise: '渡口少年替亡父摆渡，夜船上出现不该存在的乘客',
    protagonist: '沈舟',
    hardRulesJson: JSON.stringify(['没有修真元素']),
    createdAt: 1,
    updatedAt: 1,
  });

  const created = await generateEntities({
    db,
    workId: 'w_live_ge',
    kind: 'character',
    count: 3,
    hint: '渡口周边的配角，各有自己的生活',
    session: {
      providerId: 'live',
      provider: compatibleProvider,
      config: {
        apiKey: KEY as string,
        baseUrl: BASE,
        fetchImpl: fetch as unknown as FetchLike,
      },
      model: MODEL,
      roleModels: {},
    } as never,
  });
  console.log('GENERATE_ENTITIES', JSON.stringify(created, null, 2));

  expect(created.length).toBeGreaterThanOrEqual(2);
  for (const item of created) {
    expect(item.name.length).toBeGreaterThan(0);
    expect(Object.keys(item.profile).length).toBeGreaterThanOrEqual(1);
  }
  const rows = await db.select().from(entities).where(eq(entities.workId, 'w_live_ge'));
  expect(rows.length).toBe(created.length);
}, 120_000);