import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Provider } from '@/agent/providers/types';
import { entities, works } from '@/db/schema';
import { generateEntities } from '@/domain/entities/generateEntities';
import { parseGeneratedEntities } from '@/domain/entities/generateSchema';
import { createTestDb } from './helpers/testDb';

function sessionOf(content: string) {
  const provider: Provider = {
    kind: 'compatible',
    async *stream() {
      yield { type: 'text', delta: content };
      yield { type: 'done', finishReason: 'stop' };
    },
  };
  return {
    providerId: 'p',
    provider,
    config: { apiKey: 't' },
    model: 'm',
    roleModels: {},
  } as never;
}

const TWO_ENTITIES = JSON.stringify([
  { name: '老船工', profile: { 身份: '渡口老人', 欲望: '守住旧码头' } },
  { name: '周娘子', profile: { 身份: '茶棚老板娘', 弱点: '怕官府' } },
]);

describe('设定批量生成', () => {
  it('解析：支持代码块包裹与坏条目跳过', () => {
    const fenced = '```json\n' + TWO_ENTITIES + '\n```';
    const parsed = parseGeneratedEntities(fenced, 'character', 5);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].name).toBe('老船工');
  });

  it('解析：坏 JSON 返回空数组，重名去重', () => {
    expect(parseGeneratedEntities('不是 json', 'character', 3)).toEqual([]);
    const duplicated = JSON.stringify([
      { name: '老船工', profile: {} },
      { name: '老船工', profile: {} },
    ]);
    expect(parseGeneratedEntities(duplicated, 'character', 3)).toHaveLength(1);
  });

  it('解析：超出数量截断', () => {
    const many = JSON.stringify(
      Array.from({ length: 8 }, (_, index) => ({ name: `角色${index}`, profile: {} }))
    );
    expect(parseGeneratedEntities(many, 'character', 3)).toHaveLength(3);
  });

  it('落库：一次写入多条，已存在的同名跳过', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({
      id: 'w_ge',
      title: '渡口纪事',
      premise: '替父摆渡',
      protagonist: '沈舟',
      hardRulesJson: JSON.stringify(['没有修真元素']),
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert(entities).values({ id: 'ent_old', workId: 'w_ge', kind: 'character', name: '沈舟' });

    const created = await generateEntities({
      db,
      workId: 'w_ge',
      kind: 'character',
      count: 3,
      hint: '优先配角',
      session: sessionOf(TWO_ENTITIES),
    });
    expect(created).toHaveLength(2);

    const rows = await db.select().from(entities).where(eq(entities.workId, 'w_ge'));
    expect(rows.map((row) => row.name).sort()).toEqual(['周娘子', '沈舟', '老船工'].sort());
    const lao = rows.find((row) => row.name === '老船工');
    expect(JSON.parse(lao?.profileJson ?? '{}').身份).toBe('渡口老人');
  });

  it('模型返回空内容时抛错且不落库', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_ge2', title: '空', hardRulesJson: '[]', createdAt: 1, updatedAt: 1 });
    await expect(
      generateEntities({ db, workId: 'w_ge2', kind: 'character', count: 2, session: sessionOf('   ') })
    ).rejects.toThrow('没有返回可用条目');
    const rows = await db.select().from(entities).where(eq(entities.workId, 'w_ge2'));
    expect(rows).toHaveLength(0);
  });
});