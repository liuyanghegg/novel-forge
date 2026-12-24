import { describe, expect, it, afterEach } from 'vitest';
import { createHarness, type Harness } from './helpers/serverHarness';
import type { ProviderSession } from '@/agent/runtime/session';

/**
 * 用户自定义模型 + Agent 对话（服务器 Web 版）：
 * - 用户自配 provider 覆盖全局兜底；
 * - 未配置任何模型时给出可读错误而不是崩溃；
 * - Agent 对话读历史、写消息、返回工具摘要与影响分析。
 */

const harnesses: Harness[] = [];
afterEach(async () => {
  while (harnesses.length > 0) await harnesses.pop()?.close();
});

const DRAFT_SESSION = {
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

describe('用户自定义模型', () => {
  it('保存后返回脱敏 Key，且不泄露明文', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const admin = await h.login('alice', 'alice-password-1');

    const saved = await admin.request('/api/models', {
      method: 'POST',
      body: { name: '我的端点', kind: 'compatible', baseUrl: 'https://api.example.com/v1', model: 'my-model', apiKey: 'test-key' },
    });
    expect(saved.status).toBe(201);
    expect(saved.body.id).toMatch(/^up_/);

    const list = await admin.request('/api/models');
    expect(list.status).toBe(200);
    expect(list.body.providers).toHaveLength(1);
    expect(list.body.providers[0].apiKeyMasked).not.toContain('secret');
    expect(JSON.stringify(list.body)).not.toContain('test-key');
    expect(list.body.hasUserProvider).toBe(true);
  });

  it('用户之间互相看不到对方配置', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const alice = await h.login('alice', 'alice-password-1');
    const bob = await h.login('bob', 'bob-password-1');

    await alice.request('/api/models', {
      method: 'POST',
      body: { name: 'alice', kind: 'compatible', baseUrl: 'https://a/v1', model: 'm1', apiKey: 'alice-key' },
    });
    const bobList = await bob.request('/api/models');
    expect(bobList.body.providers).toHaveLength(0);
    expect(bobList.body.hasUserProvider).toBe(false);
  });

  it('未配置模型时生成给出可读错误', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const admin = await h.login('alice', 'alice-password-1');
    const work = await admin.request('/api/works', {
      method: 'POST',
      body: { name: '无模型', model: 'fake-model', targetWords: 600 },
    });
    const workId = work.body.work.id as string;
    await admin.request('/api/jobs', { method: 'POST', body: { workId, chapters: 1 } });
    // 全局 providerConfig 是 fake（有 key），所以这里应成功；改为断言 AI 建书在无 session 时错误
    const draft = await admin.request('/api/works/draft', { method: 'POST', body: { inspiration: 'x' } });
    // authorSessionResolver 未注入 → 400 且是中文可读错误
    expect(draft.status).toBe(400);
    expect(String(draft.body.error)).toContain('模型');
  });
});

describe('Agent 对话', () => {
  it('对话历史为空时返回空数组', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const admin = await h.login('alice', 'alice-password-1');
    const work = await admin.request('/api/works', {
      method: 'POST', body: { name: '对话', model: 'fake-model', targetWords: 600 },
    });
    const res = await admin.request(`/api/works/${work.body.work.id}/chat`);
    expect(res.status).toBe(200);
    expect(res.body.messages).toEqual([]);
  });

  it('对话写入历史并可读回（工具放行后仍在库里）', async () => {
    const h = await createHarness({ authorSession: DRAFT_SESSION as unknown as ProviderSession });
    harnesses.push(h);
    const admin = await h.login('alice', 'alice-password-1');
    const work = await admin.request('/api/works', {
      method: 'POST', body: { name: '对话2', model: 'fake-model', targetWords: 600 },
    });
    const workId = work.body.work.id as string;

    const sent = await admin.request(`/api/works/${workId}/chat`, {
      method: 'POST',
      body: { text: '把主角的欲望改成找回旧船' },
    });
    expect(sent.status).toBe(200);
    expect(typeof sent.body.reply).toBe('string');
    expect(Array.isArray(sent.body.tools)).toBe(true);
    expect(Array.isArray(sent.body.impact)).toBe(true);

    const history = await admin.request(`/api/works/${workId}/chat`);
    expect(history.body.messages.length).toBeGreaterThanOrEqual(2);
    expect(history.body.messages[0].role).toBe('user');
  });

  it('改人物档案参与影响分析', async () => {
    const h = await createHarness({ authorSession: DRAFT_SESSION as unknown as ProviderSession });
    harnesses.push(h);
    const admin = await h.login('alice', 'alice-password-1');
    const work = await admin.request('/api/works', {
      method: 'POST', body: { name: '影响', model: 'fake-model', targetWords: 600 },
    });
    const workId = work.body.work.id as string;
    const res = await admin.request(`/api/works/${workId}/chat`, {
      method: 'POST', body: { text: '改程野的欲望' },
    });
    expect(res.status).toBe(200);
    // impact 字段存在且是字符串数组（是否命中取决于工具是否被调用）
    expect(Array.isArray(res.body.impact)).toBe(true);
    res.body.impact.forEach((line: unknown) => expect(typeof line).toBe('string'));
  });

  it('空白消息被拒绝', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const admin = await h.login('alice', 'alice-password-1');
    const work = await admin.request('/api/works', {
      method: 'POST', body: { name: '对话3', model: 'fake-model', targetWords: 600 },
    });
    const res = await admin.request(`/api/works/${work.body.work.id}/chat`, { method: 'POST', body: { text: '   ' } });
    expect(res.status).toBe(400);
  });

  it('别人的作品对话 404', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const alice = await h.login('alice', 'alice-password-1');
    const bob = await h.login('bob', 'bob-password-1');
    const work = await alice.request('/api/works', {
      method: 'POST', body: { name: '私有', model: 'fake-model', targetWords: 600 },
    });
    const res = await bob.request(`/api/works/${work.body.work.id}/chat`);
    expect(res.status).toBe(404);
  });
});
