import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Provider } from '@/agent/providers/types';
import { runTurn } from '@/agent/runtime/turnLoop';
import { registerCoreTools } from '@/agent/tools/defs';
import { listVisibleToolSpecs } from '@/agent/tools/permissionGateway';
import { chapters, entities, entityStates, works } from '@/db/schema';
import { createTestDb } from './helpers/testDb';

function editingProvider(): Provider {
  let call = 0;
  return {
    kind: 'compatible',
    async *stream() {
      call += 1;
      if (call === 1) {
        yield {
          type: 'tool_call' as const,
          id: 'call_fact',
          name: 'update_fact',
          argsRaw: JSON.stringify({
            entity_id: 'ent_zhang',
            dim: 'state',
            field: 'desire',
            value: '赎回家宅',
            reason: '用户要求修改人物欲望',
          }),
        };
        yield { type: 'done' as const, finishReason: 'tool_calls' as const };
        return;
      }
      yield { type: 'text' as const, delta: '已把张三的欲望改成“赎回家宅”。' };
      yield { type: 'done' as const, finishReason: 'stop' as const };
    },
  };
}

async function setup() {
  registerCoreTools();
  const { db } = await createTestDb();
  await db.insert(works).values({ id: 'w_1', title: '渡口纪事', createdAt: 1, updatedAt: 1 });
  await db.insert(chapters).values({ id: 'ch_1', workId: 'w_1', idx: 1, title: '第1章' });
  await db.insert(entities).values({
    id: 'ent_zhang',
    workId: 'w_1',
    kind: 'character',
    name: '张三',
    isCanonical: 1,
  });
  return db;
}

describe('对话改稿', () => {
  it('用户一句话，助手调用 update_fact 并落库', async () => {
    const db = await setup();
    const tools = await listVisibleToolSpecs(db, 'assistant');

    const turn = await runTurn({
      provider: editingProvider(),
      config: { apiKey: 'test' },
      request: {
        model: 'scripted',
        system: 'assistant',
        messages: [{ role: 'user', content: '把张三的欲望改成赎回家宅' }],
        tools,
        maxTokens: 512,
      },
      ctx: { db, workId: 'w_1', chapterId: 'ch_1', role: 'assistant', now: () => 1 },
      ask: async () => true,
      maxRounds: 3,
    });

    expect(turn.toolTrace.map((call) => call.name)).toContain('update_fact');
    expect(turn.text).toContain('赎回家宅');

    const rows = await db
      .select()
      .from(entityStates)
      .where(and(eq(entityStates.entityId, 'ent_zhang'), eq(entityStates.field, 'desire')));
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].valueJson)).toBe('赎回家宅');
  });
});