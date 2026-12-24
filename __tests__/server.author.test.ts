import { describe, expect, it, afterEach } from 'vitest';
import { createHarness, type Harness } from './helpers/serverHarness';

/**
 * 服务器端作者交互集成测试：
 * 正文版本化编辑、蓝图编辑、局部候选（不落库）、AI 一句话建书、资料库导航。
 * 复用真实 HTTP + 真实 JobRunner + 内存作品库，模型用注入的假 session。
 */

const harnesses: Harness[] = [];
afterEach(async () => {
  while (harnesses.length > 0) await harnesses.pop()?.close();
});

const DOC_SESSION = {
  providerId: 'server:test',
  provider: {
    kind: 'compatible' as const,
    async *stream() {
      yield { type: 'text' as const, delta: '{"title":"雾港","genre":"悬疑","inspiration":"摆渡人","protagonist":"沈舟","premise":"找回旧船","planChapters":60,"targetWords":3000,"narrativePerson":"third","narrativeVoice":"limited","hardRules":[]}' };
      yield { type: 'done' as const, finishReason: 'stop' as const };
    },
  },
  config: { apiKey: 'test' },
  model: 'fake-model',
  roleModels: {},
};

const CANDIDATE_SESSION = {
  providerId: 'server:test',
  provider: {
    kind: 'compatible' as const,
    async *stream() {
      yield { type: 'text' as const, delta: '更自然的改写' };
      yield { type: 'done' as const, finishReason: 'stop' as const };
    },
  },
  config: { apiKey: 'test' },
  model: 'fake-model',
  roleModels: {},
};

async function seedWork(h: Harness) {
  const admin = await h.login('alice', 'alice-password-1');
  const created = await admin.request('/api/works', {
    method: 'POST',
    body: { name: '雾港', genre: '悬疑', premise: '找回旧船', model: 'fake-model', targetWords: 600 },
  });
  expect(created.status).toBe(201);
  const workId = created.body.work.id as string;
  const job = await admin.request('/api/jobs', { method: 'POST', body: { workId, chapters: 1 } });
  await h.runner.runNextQueued();
  const chapters = await admin.request(`/api/works/${workId}/chapters`);
  const chapterId = chapters.body.chapters[0].chapterId as string;
  return { admin, workId, chapterId };
}

describe('作者交互 · 正文与蓝图', () => {
  it('正文手工编辑产生新修订，不覆盖旧版', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const { admin, workId, chapterId } = await seedWork(h);

    const save = await admin.request(`/api/works/${workId}/chapters/${chapterId}/content`, {
      method: 'PUT',
      body: { content: '作者亲自改写的正文。', source: 'manual-edit' },
    });
    expect(save.status).toBe(200);
    expect(save.body.version).toBeGreaterThanOrEqual(2);

    const revisions = await admin.request(`/api/works/${workId}/chapters/${chapterId}/revisions`);
    expect(revisions.status).toBe(200);
    expect(revisions.body.revisions.length).toBeGreaterThanOrEqual(2);
    const latest = revisions.body.revisions[0];
    expect(latest.source).toBe('manual-edit');

    const content = await admin.request(`/api/works/${workId}/chapters/${chapterId}/revisions/${latest.revisionId}`);
    expect(content.status).toBe(200);
    expect(content.body.content).toBe('作者亲自改写的正文。');
  });

  it('蓝图可读可编辑，保存产生新版本', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const { admin, workId, chapterId } = await seedWork(h);

    const read = await admin.request(`/api/works/${workId}/chapters/${chapterId}/blueprint`);
    expect(read.status).toBe(200);

    const save = await admin.request(`/api/works/${workId}/chapters/${chapterId}/blueprint`, {
      method: 'PUT',
      body: {
        goal: '沈舟决定离港', beats: ['接到旧信', '夜渡', '回头'],
        entities: [{ name: '沈舟', kind: 'character', role: 'main', change: '决定离港' }],
      },
    });
    expect(save.status).toBe(200);
    expect(save.body.version).toBeGreaterThanOrEqual(2);

    const after = await admin.request(`/api/works/${workId}/chapters/${chapterId}/blueprint`);
    expect(after.body.blueprint.goal).toBe('沈舟决定离港');
    expect(after.body.blueprint.beats).toEqual(['接到旧信', '夜渡', '回头']);
  });
});

describe('作者交互 · 局部候选与 AI 建书', () => {
  it('局部改稿只返回候选，不落库', async () => {
    const h = await createHarness({ authorSession: CANDIDATE_SESSION as never });
    harnesses.push(h);
    const { admin, workId, chapterId } = await seedWork(h);

    const before = await admin.request(`/api/works/${workId}/chapters/${chapterId}/revisions`);
    const edit = await admin.request(`/api/works/${workId}/chapters/${chapterId}/local-edit`, {
      method: 'POST',
      body: { original: '开头。原文。结尾。', selectionStart: 3, selectionEnd: 5, action: 'polish' },
    });
    expect(edit.status).toBe(200);
    expect(edit.body.candidate).toBe('更自然的改写');

    const after = await admin.request(`/api/works/${workId}/chapters/${chapterId}/revisions`);
    expect(after.body.revisions.length).toBe(before.body.revisions.length);
  });

  it('AI 一句话建书补全返回草稿', async () => {
    const h = await createHarness({ authorSession: DOC_SESSION as never });
    harnesses.push(h);
    const admin = await h.login('alice', 'alice-password-1');

    const draft = await admin.request('/api/works/draft', {
      method: 'POST',
      body: { inspiration: '摆渡人接到一封旧信' },
    });
    expect(draft.status).toBe(200);
    expect(draft.body.draft.title).toBe('雾港');
    expect(draft.body.draft.protagonist).toBe('沈舟');
  });

  it('统一资料库聚合实体与伏笔', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const { admin, workId } = await seedWork(h);
    const lib = await admin.request(`/api/works/${workId}/library`);
    expect(lib.status).toBe(200);
    expect(Array.isArray(lib.body.entries)).toBe(true);
  });
});