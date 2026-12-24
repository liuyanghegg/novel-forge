import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@/agent/providers/types';
import { assembleContext } from '@/agent/runtime/contextBudget';
import { trimMessagesToBudget } from '@/agent/runtime/turnLoop';
import { buildChapterContext, trimSnapshotToBudget } from '@/domain/services/chapterContext';
import { emptySnapshot } from '@/domain/services/snapshot';
import { getActiveProvider, saveActiveProvider } from '@/db/repos/providers';
import { chapterBlueprints, chapters, works } from '@/db/schema';
import { createTestDb } from './helpers/testDb';

describe('assembleContext 的三级优先级', () => {
  const sections = [
    { key: 'rules', title: '硬规则', content: '凡人不可飞行。'.repeat(4), priority: 'protected' as const },
    { key: 'snapshot', title: '事实快照', content: '张三筑基。'.repeat(400), priority: 'trim' as const },
    { key: 'digest', title: '前情摘要', content: '第1章：渡口遇袭。'.repeat(400), priority: 'compressible' as const },
  ];

  it('预算充足时全部完整装入', () => {
    const result = assembleContext({ sections, contextWindow: 50_000, reservedForOutput: 1_000 });
    expect(result.overBudget).toBe(false);
    expect(result.dropped).toHaveLength(0);
    expect(result.sections.every((item) => item.included && !item.truncated)).toBe(true);
  });

  it('预算紧张时 protected 保全文，trim 截断保留，compressible 丢弃', () => {
    const result = assembleContext({ sections, contextWindow: 1_000, reservedForOutput: 500 });
    const rules = result.sections.find((item) => item.key === 'rules');
    const snapshot = result.sections.find((item) => item.key === 'snapshot');
    const digest = result.sections.find((item) => item.key === 'digest');

    expect(rules?.included).toBe(true);
    expect(rules?.truncated).toBe(false);
    expect(snapshot?.included).toBe(true);
    expect(snapshot?.truncated).toBe(true);
    expect(digest?.included).toBe(false);
    expect(result.dropped).toContain('digest');
  });

  it('trim 段在预算耗尽时仍保留开头一段', () => {
    const result = assembleContext({
      sections: [
        { key: 'rules', title: '硬规则', content: '规则'.repeat(300), priority: 'protected' },
        { key: 'snapshot', title: '事实快照', content: '张三筑基。'.repeat(200), priority: 'trim' },
      ],
      contextWindow: 500,
      reservedForOutput: 200,
    });
    const snapshot = result.sections.find((item) => item.key === 'snapshot');
    expect(snapshot?.included).toBe(true);
    expect(snapshot?.truncated).toBe(true);
    expect(result.text).toContain('事实快照');
    expect(result.overBudget).toBe(true);
  });
});

describe('trimSnapshotToBudget', () => {
  const payload = {
    ...emptySnapshot(3),
    characters: Array.from({ length: 20 }, (_, index) => ({
      id: `ent_${index}`,
      name: `角色${index}`,
      state: { realm: '筑基', note: '状态描述'.repeat(10) },
    })),
    registry: Array.from({ length: 20 }, (_, index) => ({
      id: `ent_${index}`,
      kind: 'character',
      aliases: [`别名${index}`],
    })),
    items: Array.from({ length: 10 }, (_, index) => ({ id: `item_${index}`, holder: 'ent_0' })),
  };

  it('超预算时逐条降级且保留至少一个角色', () => {
    const full = JSON.stringify(payload, null, 2).length;
    const result = trimSnapshotToBudget(payload, 600);

    expect(result.trimmed).toBe(true);
    expect(result.payload.characters.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(result.payload, null, 2).length).toBeLessThan(full);
  });

  it('预算足够时原样返回', () => {
    const result = trimSnapshotToBudget(payload, 100_000);
    expect(result.trimmed).toBe(false);
    expect(result.payload.characters).toHaveLength(20);
  });
});

describe('trimMessagesToBudget', () => {
  it('优先截断工具结果，不删除消息', () => {
    const messages: ChatMessage[] = [
      { role: 'user', content: '请写第一章。' },
      { role: 'assistant', content: '先查快照。', toolCalls: [{ id: 'c1', name: 'read_fact_snapshot', argsRaw: '{}' }] },
      { role: 'tool', toolCallId: 'c1', content: '张三筑基。'.repeat(800) },
      { role: 'user', content: '继续。' },
    ];

    const result = trimMessagesToBudget(messages, 500, '系统提示'.repeat(50));

    expect(result.trimmed).toBeGreaterThan(0);
    expect(result.messages).toHaveLength(messages.length);
    const tool = result.messages.find((message) => message.role === 'tool');
    expect(tool && 'content' in tool ? tool.content.length : 0).toBeLessThan(400);
    expect(result.messages.at(-1)).toMatchObject({ role: 'user', content: '继续。' });
  });

  it('未超预算时不改动', () => {
    const messages: ChatMessage[] = [{ role: 'user', content: '短消息' }];
    const result = trimMessagesToBudget(messages, 10_000, '系统');
    expect(result.trimmed).toBe(0);
  });
});

describe('providers 的窗口字段', () => {
  it('保存并读回上下文窗口与输出上限', async () => {
    const { db } = await createTestDb();
    await saveActiveProvider(db, {
      name: '测试',
      kind: 'compatible',
      model: 'GLM-5.2',
      baseUrl: 'https://example.test/v1',
      contextWindow: 262_144,
      maxOutputTokens: 131_072,
    });

    const row = await getActiveProvider(db);
    expect(row?.contextWindow).toBe(262_144);
    expect(row?.maxOutputTokens).toBe(131_072);
  });
});

describe('buildChapterContext 按窗口组装', () => {
  async function setup() {
    const { db } = await createTestDb();
    await db.insert(works).values({
      id: 'w_1',
      title: '测试书',
      hardRulesJson: '["凡人不可飞行"]',
      targetWordsPerChapter: 300,
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert(chapters).values({
      id: 'ch_1',
      workId: 'w_1',
      idx: 1,
      title: '第1章',
      status: 'planned',
    });
    await db.insert(chapterBlueprints).values({
      id: 'bp_1',
      chapterId: 'ch_1',
      version: 1,
      goal: '推进渡口线',
      sceneBeatsJson: JSON.stringify([{ idx: 1, beat: '渡口遇袭' }]),
      targetWords: 300,
      createdAt: 1,
      isActive: 1,
    });
    return db;
  }

  it('窗口大时不超预算，窗口小时标记超预算', async () => {
    const db = await setup();
    const params = { db, workId: 'w_1', chapterId: 'ch_1', chapterIdx: 1, targetWords: 300 };

    const wide = await buildChapterContext({ ...params, contextWindow: 32_000 });
    expect(wide.overBudget).toBe(false);
    expect(wide.budget).toBe(32_000 - 450 - 400);

    const narrow = await buildChapterContext({ ...params, contextWindow: 600 });
    expect(narrow.overBudget).toBe(true);
  });
});