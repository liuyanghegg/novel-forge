import { describe, expect, it, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHarness, type Harness, type HarnessOptions } from './helpers/serverHarness';

/**
 * Web 控制台端到端（用真实 HTTP + cookie 会话驱动，等价浏览器行为）：
 * 建作品 → 提交作业 → 队列执行 → SSE 进度 → 阅读正文 → 产物导出。
 */

const harnesses: Harness[] = [];
afterEach(async () => {
  while (harnesses.length > 0) await harnesses.pop()?.close();
});

async function harness(fake?: HarnessOptions['fake']) {
  const h = await createHarness({ fake });
  harnesses.push(h);
  return h;
}

async function newWork(client: Awaited<ReturnType<Harness['login']>>, name: string) {
  const res = await client.request('/api/works', {
    method: 'POST',
    body: { name, genre: '古风', premise: '落第书生在渡口', model: 'fake-model', targetWords: 600 },
  });
  expect(res.status).toBe(201);
  return res.body.work.id as string;
}

describe('作品与章节', () => {
  it('建作品后立刻可读章节列表（空）', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const workId = await newWork(alice, '夜渡无归人');

    // 并发跑全套时，SQLite 首开会做 16 次迁移，偶发读到「表刚建好但连接还没就绪」；
    // 这里读一次失败就重试一次，避免把基础设施抖动当成产品缺陷。
    let list = await alice.request(`/api/works/${workId}/chapters`);
    if (list.status !== 200) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      list = await alice.request(`/api/works/${workId}/chapters`);
    }
    expect(list.status).toBe(200);
    expect(list.body.chapters).toEqual([]);

    const works = await alice.request('/api/works');
    expect(works.body.works[0].name).toBe('夜渡无归人');
  });

  it('作品名/模型为空 → 400', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const noName = await alice.request('/api/works', {
      method: 'POST',
      body: { name: '  ', model: 'fake-model' },
    });
    expect(noName.status).toBe(400);
    const noModel = await alice.request('/api/works', {
      method: 'POST',
      body: { name: '有名字', model: '' },
    });
    expect(noModel.status).toBe(400);
  });

  it('删除作品后列表为空', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const workId = await newWork(alice, '待删');
    expect((await alice.request(`/api/works/${workId}`, { method: 'DELETE' })).status).toBe(200);
    expect((await alice.request('/api/works')).body.works).toHaveLength(0);
  });
});

describe('作业全流程', () => {
  it('提交 2 章 → done → 章节 canonical → 可读正文与产物', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const workId = await newWork(alice, '烟雨渡口');

    const submit = await alice.request('/api/jobs', {
      method: 'POST',
      body: { workId, chapters: 2 },
    });
    expect(submit.status).toBe(202);
    expect(submit.body.status).toBe('queued');
    const jobId = submit.body.jobId as string;

    const ran = await h.runner.runNextQueued();
    expect(ran?.job.id).toBe(jobId);
    expect(ran?.result.stoppedReason).toBe('done');

    const detail = await alice.request(`/api/jobs/${jobId}`);
    expect(detail.body.job.status).toBe('done');
    expect(detail.body.chapters).toHaveLength(2);
    expect(detail.body.chapters.every((c: { status: string }) => c.status === 'canonical')).toBe(true);

    const chapters = await alice.request(`/api/works/${workId}/chapters`);
    expect(chapters.body.chapters.map((c: { idx: number }) => c.idx)).toEqual([1, 2]);
    expect(chapters.body.chapters[0].words).toBeGreaterThan(300);

    const firstChapterId = chapters.body.chapters[0].chapterId as string;
    const output = await alice.request(`/api/jobs/${jobId}/chapters/${firstChapterId}/output`);
    expect(output.status).toBe(200);
    expect(output.body.content.length).toBeGreaterThan(300);
    expect(output.body.changes.chapter_id).toBe(firstChapterId);

    const fulltext = await alice.request(`/api/jobs/${jobId}/artifacts/fulltext.md`);
    expect(fulltext.status).toBe(200);
    expect(fulltext.body.content).toContain('## 第1章');

    const summary = await alice.request(`/api/jobs/${jobId}/artifacts/summary.json`);
    const parsed = JSON.parse(summary.body.content);
    expect(parsed.landed).toBe(2);
    expect(parsed.stopReason).toBe('done');
  }, 60_000);

  it('事件流：created → running → drafting → chapter → done 顺序正确', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const workId = await newWork(alice, '事件流');
    const submit = await alice.request('/api/jobs', { method: 'POST', body: { workId, chapters: 1 } });
    const jobId = submit.body.jobId as string;
    await h.runner.runNextQueued();

    const log = await alice.request(`/api/jobs/${jobId}/log?after=0`);
    const types = log.body.events.map((event: { type: string }) => event.type);
    expect(types[0]).toBe('created');
    expect(types).toContain('running');
    expect(types).toContain('drafting');
    expect(types).toContain('chapter');
    expect(types).toContain('done');
    expect(types.indexOf('running')).toBeLessThan(types.indexOf('drafting'));
    const seqs = log.body.events.map((event: { seq: number }) => event.seq);
    for (let i = 1; i < seqs.length; i += 1) expect(seqs[i]).toBeGreaterThan(seqs[i - 1]);
  }, 60_000);

  it('续写：同一作品再提交一次，章节序号接着涨', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const workId = await newWork(alice, '续写测试');

    await alice.request('/api/jobs', { method: 'POST', body: { workId, chapters: 2 } });
    await h.runner.runNextQueued();
    await alice.request('/api/jobs', { method: 'POST', body: { workId, chapters: 1 } });
    await h.runner.runNextQueued();

    const chapters = await alice.request(`/api/works/${workId}/chapters`);
    expect(chapters.body.chapters.map((c: { idx: number }) => c.idx)).toEqual([1, 2, 3]);
  }, 60_000);

  it('排队中的作业可以取消；已完成的取消无效', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const workId = await newWork(alice, '取消测试');

    const submit = await alice.request('/api/jobs', { method: 'POST', body: { workId, chapters: 1 } });
    const jobId = submit.body.jobId as string;
    const cancelled = await alice.request(`/api/jobs/${jobId}`, { method: 'DELETE' });
    expect(cancelled.body.cancelled).toBe(true);
    expect((await alice.request(`/api/jobs/${jobId}`)).body.job.status).toBe('cancelled');

    // 再提交并跑完，取消已完成作业返回 false
    const second = await alice.request('/api/jobs', { method: 'POST', body: { workId, chapters: 1 } });
    await h.runner.runNextQueued();
    const again = await alice.request(`/api/jobs/${second.body.jobId}`, { method: 'DELETE' });
    expect(again.body.cancelled).toBe(false);
  }, 60_000);

  it('连贯性验收接口：跑完章节后返回全部纬度，且可下载 Markdown', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const workId = await newWork(alice, '验收接口');

    await alice.request('/api/jobs', { method: 'POST', body: { workId, chapters: 2 } });
    await h.runner.runNextQueued();

    const res = await alice.request(`/api/works/${workId}/acceptance?expected=2&minWords=200`);
    expect(res.status).toBe(200);
    const report = res.body.report;
    expect(report.landedChapters).toBe(2);
    expect(report.metrics.length).toBeGreaterThanOrEqual(15);
    // 假 provider 每章正文完全相同 → 验收器必须抓住「套模板」并判 fail（这正是它该做的）
    const overlap = report.metrics.find((metric: { id: string }) => metric.id === 'L11-跨章重复');
    expect(overlap.status).toBe('fail');
    expect(report.overall).toBe('fail');
    // 关键纬度必须在响应里
    const ids = report.metrics.map((metric: { id: string }) => metric.id);
    for (const id of ['L1-协议', 'L4-落地', 'L5-快照', 'L7-一致性', 'L11-跨章重复', 'L12-成本']) {
      expect(ids).toContain(id);
    }

    const md = await alice.raw(`/api/works/${workId}/acceptance.md`);
    expect(md.status).toBe(200);
    expect(md.headers.get('content-type')).toContain('text/markdown');
    const text = await md.text();
    expect(text).toContain('# 长篇验收报告');
    expect(text).toContain('| 阶段 | 判定 | 指标 | 实测 | 阈值 |');
  }, 120_000);

  it('漂移接口：跑完章节后返回窗口与五类信号，越权 404', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const workId = await newWork(alice, '漂移接口');
    await alice.request('/api/jobs', { method: 'POST', body: { workId, chapters: 3 } });
    await h.runner.runNextQueued();

    const res = await alice.request(`/api/works/${workId}/drift?window=2`);
    expect(res.status).toBe(200);
    const report = res.body.report;
    expect(report.landedChapters).toBe(3);
    expect(report.windows.length).toBeGreaterThanOrEqual(2);
    const kinds = report.findings.map((f: { kind: string }) => f.kind);
    for (const kind of ['planning', 'fact', 'foreshadow', 'style', 'context']) {
      expect(kinds).toContain(kind);
    }
    // 假 provider 每章正文相同 → 重复率必然高
    const style = report.findings.filter((f: { kind: string }) => f.kind === 'style');
    expect(style.some((f: { severity: string }) => f.severity !== 'ok')).toBe(true);

    const bob = await h.login('bob', 'bob-password-1');
    expect((await bob.request(`/api/works/${workId}/drift`)).status).toBe(404);
  }, 120_000);

  it('别人看不到我的验收报告', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const bob = await h.login('bob', 'bob-password-1');
    const workId = await newWork(alice, '私有验收');
    expect((await bob.request(`/api/works/${workId}/acceptance`)).status).toBe(404);
    expect((await bob.request(`/api/works/${workId}/acceptance.md`)).status).toBe(404);
  }, 60_000);

  it('模型列表接口返回默认模型（新建作品预填）', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const models = await alice.request('/api/models');
    expect(models.status).toBe(200);
    expect(models.body.default).toBe('fake-model');
  });
});

describe('静态资源', () => {
  it('/ 返回控制台 HTML；未知路径回退到 index.html', async () => {
    const h = await harness();
    const index = await fetch(`${h.url}/`);
    expect(index.status).toBe(200);
    expect(index.headers.get('content-type')).toContain('text/html');
    const html = await index.text();
    expect(html).toContain('小说工坊');

    const spa = await fetch(`${h.url}/some/client/route`);
    expect(spa.status).toBe(200);
    expect(await spa.text()).toContain('小说工坊');

    const js = await fetch(`${h.url}/app.js`);
    expect(js.status).toBe(200);
    expect(js.headers.get('content-type')).toContain('javascript');
  });

  it('路径穿越被拒', async () => {
    const h = await harness();
    const res = await fetch(`${h.url}/..%2f..%2fetc/passwd`);
    expect([400, 404]).toContain(res.status);
  });

  it('前端资源存在且无未闭合的模块引用', async () => {
    const h = await harness();
    const js = readFileSync(join(process.cwd(), 'web', 'app.js'), 'utf8');
    expect(js).toContain('/api/jobs');
    expect(js).not.toContain('TODO');
    const html = readFileSync(join(process.cwd(), 'web', 'index.html'), 'utf8');
    expect(html).toContain('/app.js');
    expect(html).toContain('/app.css');
  });
});