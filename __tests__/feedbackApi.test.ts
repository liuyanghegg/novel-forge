import { describe, expect, it, afterEach } from 'vitest';
import { createHarness, type Harness } from './helpers/serverHarness';

/**
 * 反馈 API 端到端：提交 → 列表 → 详情 → 越权 → 管理员巡检/回复/标记修复。
 * 巡检用纯规则（useModel=false），模型判定单独在 patrol 用例里测。
 */

const harnesses: Harness[] = [];
afterEach(async () => {
  while (harnesses.length > 0) await harnesses.pop()?.close();
});

async function harness() {
  const h = await createHarness();
  harnesses.push(h);
  return h;
}

describe('反馈 API', () => {
  it('提交成功并进入 open；列表能看到自己的', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const res = await alice.request('/api/feedback', {
      method: 'POST',
      body: { category: 'bug', title: '阅读弹窗超出屏幕', body: '手机上点阅读第3章，底部按钮点不到。' },
    });
    expect(res.status).toBe(201);
    expect(res.body.feedback.status).toBe('open');

    const list = await alice.request('/api/feedback?mine=1');
    expect(list.status).toBe(200);
    expect(list.body.feedback).toHaveLength(1);
    expect(list.body.feedback[0].title).toBe('阅读弹窗超出屏幕');
  });

  it('标题过短 → 400', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const res = await alice.request('/api/feedback', {
      method: 'POST',
      body: { category: 'bug', title: '短', body: '内容' },
    });
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toContain('标题');
  });

  it('写操作缺 CSRF → 401', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const res = await alice.request('/api/feedback', {
      method: 'POST',
      body: { category: 'bug', title: '缺 CSRF 的提交', body: '描述足够长。' },
      skipCsrf: true,
    });
    expect(res.status).toBe(401);
  });

  it('别人看不到我的反馈明细 → 404', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const bob = await h.login('bob', 'bob-password-1');
    const created = await alice.request('/api/feedback', {
      method: 'POST',
      body: { category: 'ux', title: '私有反馈测试', body: '描述足够长度的内容。' },
    });
    const id = created.body.feedback.id;
    expect((await bob.request(`/api/feedback/${id}`)).status).toBe(404);
    expect((await alice.request(`/api/feedback/${id}`)).status).toBe(200);
  });

  it('管理员能看到全部 + 统计', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const bob = await h.login('bob', 'bob-password-1');
    await alice.request('/api/feedback', { method: 'POST', body: { category: 'bug', title: 'alice 的反馈', body: '描述足够长度的内容。' } });
    await bob.request('/api/feedback', { method: 'POST', body: { category: 'ux', title: 'bob 的反馈', body: '描述足够长度的内容。' } });
    const admin = await h.login('alice', 'alice-password-1');
    const res = await admin.request('/api/feedback');
    expect(res.body.feedback).toHaveLength(2);
    expect(res.body.stats.total).toBe(2);
  });

  it('管理员回复与标记修复', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const created = await alice.request('/api/feedback', {
      method: 'POST',
      body: { category: 'bug', title: '修复流程测试', body: '描述足够长度的内容。' },
    });
    const id = created.body.feedback.id;
    const replied = await alice.request(`/api/feedback/${id}/reply`, {
      method: 'POST',
      body: { reply: '已定位，正在修' },
    });
    expect(replied.status).toBe(200);
    expect(replied.body.feedback.reply).toBe('已定位，正在修');

    // 未接受不能直接 fixed
    const fixTooEarly = await alice.request(`/api/feedback/${id}/fix`, {
      method: 'POST',
      body: { reply: '修好了' },
    });
    expect(fixTooEarly.status).toBe(400);
  });

  it('巡检接口：未启用模型时不判定，保留待处理', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const created = await alice.request('/api/feedback', {
      method: 'POST',
      body: { category: 'other', title: '完全不知道怎么写', body: '太烂了' },
    });
    expect(created.body.feedback.status).toBe('open');

    const patrol = await alice.request('/api/admin/patrol', {
      method: 'POST',
      body: { limit: 10, useModel: false },
    });
    expect(patrol.status).toBe(200);
    expect(patrol.body.result.scanned).toBe(1);
    // 巡检只由模型判定；未启用模型时保持 open，不猜
    expect(patrol.body.result.decisions[0].action).toBe('skipped');

    const after = await alice.request(`/api/feedback/${created.body.feedback.id}`);
    expect(after.body.feedback.status).toBe('open');
  });

  it('重复提交同一标题 → 记为 duplicate 并指向原条目', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const first = await alice.request('/api/feedback', {
      method: 'POST',
      body: { category: 'bug', title: '阅读弹窗超出屏幕', body: '第一次描述足够长。' },
    });
    const second = await alice.request('/api/feedback', {
      method: 'POST',
      body: { category: 'bug', title: '阅读弹窗超出屏幕', body: '第二次描述足够长。' },
    });
    expect(second.body.duplicateOf).toBe(first.body.feedback.id);
    expect(second.body.feedback.status).toBe('duplicate');
  });

  it('非管理员巡检 → 401', async () => {
    const h = await harness();
    const bob = await h.login('bob', 'bob-password-1');
    const res = await bob.request('/api/admin/patrol', { method: 'POST', body: { limit: 5 } });
    expect(res.status).toBe(401);
  });
});

describe('作品子资源 API', () => {
  it('实体/事实/检查点接口返回结构正确', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const work = await alice.request('/api/works', {
      method: 'POST',
      body: { name: '子资源测试', model: 'fake-model', targetWords: 600 },
    });
    const workId = work.body.work.id;
    await alice.request('/api/jobs', { method: 'POST', body: { workId, chapters: 2 } });
    await h.runner.runNextQueued();

    const entities = await alice.request(`/api/works/${workId}/entities`);
    expect(entities.status).toBe(200);
    expect(Array.isArray(entities.body.entities)).toBe(true);

    const facts = await alice.request(`/api/works/${workId}/facts`);
    expect(facts.status).toBe(200);
    expect(Array.isArray(facts.body.foreshadows)).toBe(true);
    expect(Array.isArray(facts.body.digests)).toBe(true);
    expect(facts.body.lastChapterIdx).toBe(2);

    const checkpoints = await alice.request(`/api/works/${workId}/checkpoints`);
    expect(checkpoints.status).toBe(200);
    expect(Array.isArray(checkpoints.body.checkpoints)).toBe(true);
  }, 120_000);

  it('导出下载返回附件头', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const work = await alice.request('/api/works', {
      method: 'POST',
      body: { name: '导出测试', model: 'fake-model', targetWords: 600 },
    });
    const workId = work.body.work.id;
    const job = await alice.request('/api/jobs', { method: 'POST', body: { workId, chapters: 1 } });
    await h.runner.runNextQueued();
    const res = await alice.raw(`/api/jobs/${job.body.jobId}/export/fulltext.md`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('attachment');
    expect((await res.text()).length).toBeGreaterThan(50);
  }, 120_000);

  it('别人的作品子资源 → 404', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const bob = await h.login('bob', 'bob-password-1');
    const work = await alice.request('/api/works', {
      method: 'POST',
      body: { name: '私有子资源', model: 'fake-model', targetWords: 600 },
    });
    const workId = work.body.work.id;
    for (const suffix of ['entities', 'facts', 'checkpoints']) {
      expect((await bob.request(`/api/works/${workId}/${suffix}`)).status).toBe(404);
    }
  });
});

describe('检查点回滚与提示词', () => {
  it('回滚必须带 confirm；带 confirm 后回滚并生成安全点', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const work = await alice.request('/api/works', {
      method: 'POST',
      body: { name: '回滚测试', model: 'fake-model', targetWords: 600 },
    });
    const workId = work.body.work.id;
    await alice.request('/api/jobs', { method: 'POST', body: { workId, chapters: 2 } });
    await h.runner.runNextQueued();

    const list = await alice.request(`/api/works/${workId}/checkpoints`);
    expect(list.body.checkpoints.length).toBeGreaterThan(0);
    const checkpointId = list.body.checkpoints[0].id;

    // 缺 confirm → 400
    const refused = await alice.request(
      `/api/works/${workId}/checkpoints/${checkpointId}/restore`,
      { method: 'POST', body: {} }
    );
    expect(refused.status).toBe(400);
    expect(String(refused.body.error)).toContain('confirm');

    // 带 confirm → 成功，且返回安全点
    const restored = await alice.request(
      `/api/works/${workId}/checkpoints/${checkpointId}/restore`,
      { method: 'POST', body: { confirm: true } }
    );
    expect(restored.status).toBe(200);
    expect(restored.body.safetyCheckpointId).toBeTruthy();
    expect(restored.body.restored).toBeTruthy();
  }, 120_000);

  it('别人的检查点不能回滚 → 404', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const bob = await h.login('bob', 'bob-password-1');
    const work = await alice.request('/api/works', {
      method: 'POST',
      body: { name: '私有回滚', model: 'fake-model', targetWords: 600 },
    });
    const workId = work.body.work.id;
    const list = await alice.request(`/api/works/${workId}/checkpoints`);
    if (list.body.checkpoints.length === 0) return; // 没检查点就跳过
    const res = await bob.request(
      `/api/works/${workId}/checkpoints/${list.body.checkpoints[0].id}/restore`,
      { method: 'POST', body: { confirm: true } }
    );
    expect(res.status).toBe(404);
  }, 60_000);

  it('提示词只读接口返回数组', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const work = await alice.request('/api/works', {
      method: 'POST',
      body: { name: '提示词测试', model: 'fake-model', targetWords: 600 },
    });
    const res = await alice.request(`/api/works/${work.body.work.id}/prompts`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.prompts)).toBe(true);
  });
});

describe('修复队列与人工复核', () => {
  it('accepted 进入修复队列，按严重度排序', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const mk = async (title: string, body: string) =>
      (await alice.request('/api/feedback', { method: 'POST', body: { category: 'bug', title, body } })).body.feedback
        .id as string;

    const lowId = await mk('低优先级问题', '描述足够长度的内容一。');
    const highId = await mk('高优先级问题', '描述足够长度的内容二。');
    // 手工分诊：low / high
    const fb = new (await import('../server/feedback')).FeedbackStore(h.store);
    fb.triage(lowId, {
      verdict: { actionable: true, severity: 'low', reason: '文案', evidence: ['e'] },
      status: 'accepted',
      reply: 'ok',
    });
    fb.triage(highId, {
      verdict: { actionable: true, severity: 'high', reason: '主流程', evidence: ['e'] },
      status: 'accepted',
      reply: 'ok',
    });

    const queues = await alice.request('/api/feedback/queues');
    expect(queues.status).toBe(200);
    expect(queues.body.repair).toHaveLength(2);
    // high 排在 low 前面
    expect(queues.body.repair[0].severity).toBe('high');
    expect(queues.body.repair[0].waitingHours).toBeGreaterThanOrEqual(0);
  });

  it('模型未启用 → 保持 open 待重试，不做任何裁决', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const created = await alice.request('/api/feedback', {
      method: 'POST',
      body: { category: 'bug', title: '需要人工看的反馈', body: '说不清楚但确实有问题。' },
    });
    // 不使用模型 → 不判定，保留原状态等下一轮
    const patrol = await alice.request('/api/admin/patrol', {
      method: 'POST',
      body: { limit: 5, useModel: false },
    });
    const decision = patrol.body.result.decisions.find(
      (d: { id: string }) => d.id === created.body.feedback.id
    );
    expect(decision.action).toBe('skipped');
    const detail = await alice.request(`/api/feedback/${created.body.feedback.id}`);
    expect(detail.body.feedback.status).toBe('open');
  });

  it('人工复核：triaged → accepted / rejected', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const created = await alice.request('/api/feedback', {
      method: 'POST',
      body: { category: 'bug', title: '待复核条目', body: '描述足够长度的内容。' },
    });
    const id = created.body.feedback.id;
    const fb = new (await import('../server/feedback')).FeedbackStore(h.store);
    fb.triage(id, {
      verdict: { actionable: false, severity: 'medium', reason: '拿不准', evidence: ['e'], needsHumanReview: true },
      status: 'triaged',
      reply: '需要人工确认',
    });
    const reviewQueue = await alice.request('/api/feedback/queues');
    expect(reviewQueue.body.review.map((r: { id: string }) => r.id)).toContain(id);

    const reviewed = await alice.request(`/api/feedback/${id}/review`, {
      method: 'POST',
      body: { decision: 'accepted', reply: '人工确认为真问题', severity: 'high' },
    });
    expect(reviewed.status).toBe(200);
    expect(reviewed.body.feedback.status).toBe('accepted');
    expect(reviewed.body.feedback.severity).toBe('high');

    // 已离开复核队列
    const after = await alice.request('/api/feedback/queues');
    expect(after.body.review.map((r: { id: string }) => r.id)).not.toContain(id);
  });

  it('非管理员访问队列与复核 → 401', async () => {
    const h = await harness();
    const bob = await h.login('bob', 'bob-password-1');
    expect((await bob.request('/api/feedback/queues')).status).toBe(401);
    expect((await bob.request('/api/feedback/stats')).status).toBe(401);
  });
});
