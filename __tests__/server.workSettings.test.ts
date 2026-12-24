import { describe, expect, it, afterEach } from 'vitest';
import { createHarness, type Harness } from './helpers/serverHarness';
import { getTool } from '@/agent/tools/registry';
import { registerCoreTools } from '@/agent/tools/defs';
import { createTestDb } from './helpers/testDb';
import { works } from '@/db/schema';

/**
 * 本轮修复的回归：
 * 1. 零章节时也能写蓝图（自动建 planned 章节）；
 * 2. 新建作品写入完整设置（计划章节数 / 硬规则 / 主角 / 叙事约定）；
 * 3. 作品设置可修改；
 * 4. AI 建书产出的初始资料在建库时落盘。
 */

const harnesses: Harness[] = [];
afterEach(async () => {
  while (harnesses.length > 0) await harnesses.pop()?.close();
});

describe('零章节写蓝图', () => {
  it('write_blueprint 传 chapter_idx 时自动建章并写入', async () => {
    registerCoreTools();
    const { db } = await createTestDb();
    // 先建作品行
    await db.insert(works).values({
      id: 'w_test', title: '零章节书', hardRulesJson: '[]',
      targetWordsPerChapter: 3000, narrativePerson: 'third', narrativeVoice: 'limited',
      createdAt: Date.now(), updatedAt: Date.now(),
    });

    const tool = getTool('write_blueprint');
    expect(tool).toBeTruthy();
    const result = await tool!.execute(
      {
        chapter_idx: 1,
        goal: '主角第一次尝试改动历史',
        scene_beats: [{ beat: '醒来' }, { beat: '确认时间' }],
      },
      { db, workId: 'w_test', role: 'planner', now: () => Date.now() }
    ) as { chapter_id: string; version: number; scene_beats: number };

    expect(result.chapter_id).toBeTruthy();
    expect(result.version).toBe(1);
    expect(result.scene_beats).toBe(2);
  });

  it('既无 chapterId 也无 chapter_idx 时给出可操作错误', async () => {
    registerCoreTools();
    const { db } = await createTestDb();
    await db.insert(works).values({
      id: 'w_test2', title: '无上下文', hardRulesJson: '[]',
      targetWordsPerChapter: 3000, narrativePerson: 'third', narrativeVoice: 'limited',
      createdAt: Date.now(), updatedAt: Date.now(),
    });
    const tool = getTool('write_blueprint');
    await expect(
      tool!.execute(
        { goal: 'g', scene_beats: [{ beat: 'b' }] },
        { db, workId: 'w_test2', role: 'planner', now: () => Date.now() }
      )
    ).rejects.toThrow(/chapter_idx/);
  });
});

describe('作品完整设置', () => {
  it('新建时写入计划章节数 / 硬规则 / 主角 / 叙事约定', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const admin = await h.login('alice', 'alice-password-1');
    const created = await admin.request('/api/works', {
      method: 'POST',
      body: {
        name: '设置书', model: 'fake-model', targetWords: 3000,
        planChapters: 100, protagonist: '陈默',
        hardRules: ['重生记忆不衰减', '改历史必付代价'],
        narrativePerson: 'first', narrativeVoice: 'omniscient',
        inspiration: '重生改历史',
      },
    });
    expect(created.status).toBe(201);
    const workId = created.body.work.id as string;

    const settings = await admin.request(`/api/works/${workId}/settings`);
    expect(settings.status).toBe(200);
    expect(settings.body.planChapters).toBe(100);
    expect(settings.body.protagonist).toBe('陈默');
    expect(settings.body.hardRules).toEqual(['重生记忆不衰减', '改历史必付代价']);
    expect(settings.body.narrativePerson).toBe('first');
    expect(settings.body.narrativeVoice).toBe('omniscient');
    expect(settings.body.targetWords).toBe(3000);
  });

  it('设置可修改（章节数 / 硬规则 / 书名）', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const admin = await h.login('alice', 'alice-password-1');
    const created = await admin.request('/api/works', {
      method: 'POST', body: { name: '旧名', model: 'fake-model', targetWords: 3000, planChapters: 60 },
    });
    const workId = created.body.work.id as string;

    const patched = await admin.request(`/api/works/${workId}`, {
      method: 'PATCH',
      body: { name: '新名', planChapters: 200, hardRules: ['规则一'] },
    });
    expect(patched.status).toBe(200);
    expect(patched.body.work.name).toBe('新名');

    const settings = await admin.request(`/api/works/${workId}/settings`);
    expect(settings.body.planChapters).toBe(200);
    expect(settings.body.hardRules).toEqual(['规则一']);
  });

  it('阶段设定可保存到作品并重新读取', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const admin = await h.login('alice', 'alice-password-1');
    const created = await admin.request('/api/works', {
      method: 'POST',
      body: { name: '阶段设定书', model: 'fake-model', targetWords: 2000, planChapters: 80 },
    });
    const workId = created.body.work.id as string;
    const saved = await admin.request(`/api/works/${workId}/settings`, {
      method: 'PUT',
      body: {
        stageNotes: {
          story_design: '主角必须主动选择，终局承诺是公开真相',
          book_route: '四卷，每卷一次代价升级',
        },
      },
    });
    expect(saved.status).toBe(200);
    expect(saved.body.stageNotes.story_design).toContain('终局承诺');
    const settings = await admin.request(`/api/works/${workId}/settings`);
    expect(settings.body.stageNotes.book_route).toContain('四卷');
  });

  it('AI 建书产出的初始资料在建库时落盘', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const admin = await h.login('alice', 'alice-password-1');
    const created = await admin.request('/api/works', {
      method: 'POST',
      body: {
        name: '带资料', model: 'fake-model', targetWords: 3000,
        entities: [
          { name: '陈默', kind: 'character', role: '主角', summary: '重生者' },
          { name: '城南网吧', kind: 'location', summary: '关键场景' },
          { name: '陈默', kind: 'character' },
        ],
      },
    });
    const workId = created.body.work.id as string;

    const entities = await admin.request(`/api/works/${workId}/entities`);
    expect(entities.status).toBe(200);
    const names = entities.body.entities.map((e: { name: string }) => e.name);
    expect(names).toContain('陈默');
    expect(names).toContain('城南网吧');
    // 重名去重
    expect(names.filter((n: string) => n === '陈默')).toHaveLength(1);
  });

  it('修改设置不存在的作品 404', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const admin = await h.login('alice', 'alice-password-1');
    const res = await admin.request('/api/works/w_nope', { method: 'PATCH', body: { name: 'x' } });
    expect(res.status).toBe(404);
  });
});
