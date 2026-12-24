import { beforeEach, describe, expect, it, vi } from 'vitest';
import { chapters, works } from '@/db/schema';
import type { ChatRequest, Provider } from '@/agent/providers/types';
import { autoWriteChapters } from '@/domain/services/autoWrite';
import { RULEBOOK } from '@/domain/rules/rulebook';
import { createTestDb } from './helpers/testDb';

const planMock = vi.fn(async () => ({ blueprintId: 'bp_x', version: 1, note: 'ok' }));
vi.mock('@/domain/pipeline/planner', () => ({
  runPlanner: (...args: unknown[]) => planMock(...(args as [])),
}));

function outlineProvider(payload: string): Provider {
  return {
    kind: 'compatible',
    async *stream(_request: ChatRequest) {
      yield { type: 'text', delta: payload };
      yield { type: 'done', finishReason: 'stop' };
    },
  };
}

async function seed() {
  const { db } = await createTestDb();
  await db.insert(works).values({
    id: 'w_scope',
    title: '渡口',
    protagonist: '沈舟',
    targetWordsPerChapter: 800,
    createdAt: 1,
    updatedAt: 1,
  });
  return db;
}

const base = {
  workId: 'w_scope',
  providerConfig: { apiKey: 'test' },
  model: 'test-model',
  ask: async () => true,
  rulebook: RULEBOOK,
};

describe('批量写作范围', () => {
  beforeEach(() => {
    planMock.mockClear();
  });

  it('只写章纲：按数量落章节，不写正文', async () => {
    const db = await seed();
    const payload = JSON.stringify({
      volumeTitle: '第一卷',
      arcGoal: '查清死因',
      chapters: [
        { title: '开篇', goal: '暴露处境', beats: ['雨夜'] },
        { title: '夜客', goal: '引出规则', beats: ['船上多一人'] },
        { title: '旧码头', goal: '推进', beats: ['发现旧船'] },
      ],
    });
    const result = await autoWriteChapters({
      ...base,
      db,
      count: 3,
      scope: 'outline',
      provider: outlineProvider(payload),
    });

    expect(result.outline?.created).toBe(3);
    const rows = await db.select().from(chapters);
    expect(rows).toHaveLength(3);
    expect(rows.every((row) => row.status === 'blueprint_ready')).toBe(true);
    expect(planMock).not.toHaveBeenCalled();
  });

  it('只写蓝图：给待规划章节补蓝图并更新状态', async () => {
    const db = await seed();
    await db.insert(chapters).values([
      { id: 'ch_a', workId: 'w_scope', idx: 1, title: '第1章', status: 'planned' },
      { id: 'ch_b', workId: 'w_scope', idx: 2, title: '第2章', status: 'planned' },
    ]);

    const result = await autoWriteChapters({
      ...base,
      db,
      count: 2,
      scope: 'blueprint',
      provider: outlineProvider(''),
    });

    expect(result.planned).toBe(2);
    expect(planMock).toHaveBeenCalledTimes(2);
    const rows = await db.select().from(chapters);
    expect(rows.every((row) => row.status === 'blueprint_ready')).toBe(true);
  });

  it('蓝图失败时保持待规划状态', async () => {
    const db = await seed();
    await db.insert(chapters).values({
      id: 'ch_c',
      workId: 'w_scope',
      idx: 1,
      title: '第1章',
      status: 'planned',
    });
    planMock.mockResolvedValueOnce({ blueprintId: null, version: null, note: 'no_blueprint' } as never);

    const result = await autoWriteChapters({
      ...base,
      db,
      count: 1,
      scope: 'blueprint',
      provider: outlineProvider(''),
    });

    expect(result.planned).toBe(0);
    const rows = await db.select().from(chapters);
    expect(rows[0].status).toBe('planned');
  });
});