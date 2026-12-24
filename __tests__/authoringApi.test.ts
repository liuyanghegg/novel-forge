import { afterEach, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from './helpers/serverHarness';

const harnesses: Harness[] = [];

afterEach(async () => {
  while (harnesses.length > 0) await harnesses.pop()?.close();
});

async function getHarness() {
  const harness = await createHarness();
  harnesses.push(harness);
  return harness;
}

describe('创作流程 API', () => {
  it('生成故事设计候选，人工采用后进入下一阶段承诺', async () => {
    const h = await getHarness();
    const alice = await h.login('alice', 'alice-password-1');
    const created = await alice.request('/api/works', {
      method: 'POST',
      body: {
        name: '雨渡',
        model: 'fake-model',
        premise: '沈舟回到旧渡口追查父亲失踪的旧船',
        targetWords: 800,
        planChapters: 100,
      },
    });
    expect(created.status).toBe(201);
    const workId = created.body.work.id;
    const policy = await alice.request(`/api/works/${workId}/decision-policies/story_design`, {
      method: 'PUT',
      body: { mode: 'wait_accept', timeoutMs: 600000 },
    });
    expect(policy.status).toBe(200);
    const generated = await alice.request(`/api/works/${workId}/lifecycle/generate`, {
      method: 'POST',
      body: { stage: 'story_design', authorInput: '写一个雨夜渡口悬疑长篇' },
    });
    expect(generated.status).toBe(201);
    expect(generated.body.proposalStatus).toBe('pending');

    const decided = await alice.request(
      `/api/works/${workId}/proposals/${generated.body.proposalId}/decide`,
      { method: 'POST', body: { accept: true } }
    );
    expect(decided.status).toBe(200);
    expect(decided.body.status).toBe('accepted');
    const lifecycle = await alice.request(`/api/works/${workId}/lifecycle`);
    expect(lifecycle.body.lifecycle.stage).toBe('story_design');
    expect(lifecycle.body.lifecycle.promises).toHaveLength(3);
  });

  it('策略可设置无等待，参考素材和完本检查可读', async () => {
    const h = await getHarness();
    const alice = await h.login('alice', 'alice-password-1');
    const created = await alice.request('/api/works', {
      method: 'POST',
      body: { name: '对照', model: 'fake-model', targetWords: 800, planChapters: 10 },
    });
    const workId = created.body.work.id;
    const policy = await alice.request(
      `/api/works/${workId}/decision-policies/chapter_blueprint`,
      { method: 'PUT', body: { mode: 'auto', timeoutMs: 600000 } }
    );
    expect(policy.status).toBe(200);
    expect(policy.body.policy.mode).toBe('auto');

    const reference = await alice.request(`/api/works/${workId}/references`, {
      method: 'POST',
      body: {
        title: '自有参考',
        rights: 'owned',
        format: 'txt',
        dimensions: ['narrative', 'dialogue', 'pacing'],
        text: '第一章 雨夜\n\n他推开门，雨水从袖口滴到地板上。门外没有人，只有一把倒着的伞。\n\n第二章 渡口\n\n船夫没有抬头，问他：“你还回来做什么？”',
      },
    });
    expect(reference.status).toBe(201);
    expect(reference.body.insights).toBeGreaterThan(0);
    const refs = await alice.request(`/api/works/${workId}/references`);
    expect(refs.body.sources).toHaveLength(1);

    const completion = await alice.request(`/api/works/${workId}/completion`);
    expect(completion.status).toBe(200);
    expect(completion.body.report.ready).toBe(false);
  });

  it('从故事设计、全书路线和开篇计划走到第一章正式正文', async () => {
    const h = await getHarness();
    const alice = await h.login('alice', 'alice-password-1');
    const created = await alice.request('/api/works', {
      method: 'POST',
      body: { name: '落地测试', model: 'fake-model', targetWords: 600, planChapters: 100 },
    });
    const workId = created.body.work.id;
    await alice.request(`/api/works/${workId}/decision-policies/chapter_final`, {
      method: 'PUT',
      body: { mode: 'auto' },
    });
    for (const [stage, step] of [
      ['story_design', 'story_design'],
      ['book_route', 'book_route'],
      ['opening_prep', 'chapter_batch'],
    ]) {
      const generated = await alice.request(`/api/works/${workId}/lifecycle/generate`, {
        method: 'POST',
        body: { stage, authorInput: '雨夜渡口悬疑长篇' },
      });
      expect(generated.status).toBe(201);
      const decided = await alice.request(
        `/api/works/${workId}/proposals/${generated.body.proposalId}/decide`,
        { method: 'POST', body: { accept: true } }
      );
      expect(decided.body.status).toBe('accepted');
      void step;
    }
    const chaptersBefore = await alice.request(`/api/works/${workId}/chapters`);
    expect(chaptersBefore.body.chapters).toHaveLength(5);

    const job = await alice.request('/api/jobs', {
      method: 'POST',
      body: { workId, chapters: 1 },
    });
    expect(job.status).toBe(202);
    const ran = await h.runner.runNextQueued();
    expect(ran?.result.stoppedReason).toBe('done');
    const chaptersAfter = await alice.request(`/api/works/${workId}/chapters`);
    expect(chaptersAfter.body.chapters[0].status).toBe('canonical');

    const review = await alice.request(`/api/works/${workId}/reader-review`, {
      method: 'POST',
      body: { fromIdx: 1, toIdx: 1, authorFocus: '开篇是否有行动抓手' },
    });
    expect(review.status).toBe(201);
    expect(Array.isArray(review.body.review.findings)).toBe(true);
  });
});
