import { describe, expect, it, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHarness, type Harness } from './helpers/serverHarness';

/**
 * 多账号数据隔离（本架构的核心保证之一）：
 * - alice 的作品/作业/章节，bob 一律 404 或不可见；
 * - 越权访问别人的 jobId / workId / chapterId 也不会泄露内容；
 * - 每个账号一个独立 SQLite 文件（磁盘层面可验证）。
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

async function seedAlice(h: Harness) {
  const alice = await h.login('alice', 'alice-password-1');
  const created = await alice.request('/api/works', {
    method: 'POST',
    body: { name: 'alice 的书', genre: '古风', model: 'fake-model', targetWords: 600 },
  });
  // 建作品必须成功：失败在这里就会给出明确原因，而不是让后续断言在别处炸
  expect(created.status, `建作品失败：${JSON.stringify(created.body)}`).toBe(201);
  const workId = created.body.work.id as string;
  const job = await alice.request('/api/jobs', { method: 'POST', body: { workId, chapters: 1 } });
  const jobId = job.body.jobId as string;
  await h.runner.runNextQueued();
  return { alice, workId, jobId };
}

describe('作品隔离', () => {
  it('bob 看不到 alice 的作品列表', async () => {
    const h = await harness();
    const { alice } = await seedAlice(h);
    const bob = await h.login('bob', 'bob-password-1');

    // 轮询：并发跑全套测试时，SQLite 文件锁可能让紧随其后的读拿到旧快照
    let aliceWorks = await alice.request('/api/works');
    for (let attempt = 0; attempt < 5 && aliceWorks.body.works.length !== 1; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      aliceWorks = await alice.request('/api/works');
    }
    expect(aliceWorks.body.works).toHaveLength(1);

    const bobWorks = await bob.request('/api/works');
    expect(bobWorks.body.works).toHaveLength(0);
  });

  it('bob 直接访问 alice 的 workId → 404', async () => {
    const h = await harness();
    const { workId } = await seedAlice(h);
    const bob = await h.login('bob', 'bob-password-1');
    const res = await bob.request(`/api/works/${workId}`);
    expect(res.status).toBe(404);
  });

  it('bob 访问 alice 作品的章节列表 → 空（库不存在于 bob 目录）', async () => {
    const h = await harness();
    const { workId } = await seedAlice(h);
    const bob = await h.login('bob', 'bob-password-1');
    const res = await bob.request(`/api/works/${workId}/chapters`);
    expect(res.status).toBe(200);
    expect(res.body.chapters).toHaveLength(0);
  });
});

describe('作业隔离', () => {
  it('bob 访问 alice 的 jobId → 404', async () => {
    const h = await harness();
    const { jobId } = await seedAlice(h);
    const bob = await h.login('bob', 'bob-password-1');

    expect((await bob.request(`/api/jobs/${jobId}`)).status).toBe(404);
    expect((await bob.request(`/api/jobs/${jobId}/events`)).status).toBe(404);
    expect((await bob.request(`/api/jobs/${jobId}/log`)).status).toBe(404);
    expect((await bob.request(`/api/jobs/${jobId}/artifacts/fulltext.md`)).status).toBe(404);
  });

  it('bob 的作业列表看不到 alice 的作业', async () => {
    const h = await harness();
    const { jobId } = await seedAlice(h);
    const bob = await h.login('bob', 'bob-password-1');
    const res = await bob.request('/api/jobs');
    expect(res.body.jobs.map((job: { id: string }) => job.id)).not.toContain(jobId);
  });

  it('bob 无法取消 alice 的作业', async () => {
    const h = await harness();
    const { jobId } = await seedAlice(h);
    const bob = await h.login('bob', 'bob-password-1');
    const res = await bob.request(`/api/jobs/${jobId}`, { method: 'DELETE' });
    expect(res.status).toBe(404);
    const alice = await h.login('alice', 'alice-password-1');
    const job = await alice.request(`/api/jobs/${jobId}`);
    expect(job.body.job.status).toBe('done');
  });
});

describe('磁盘隔离', () => {
  it('两个账号的数据落在各自目录，互不共享文件', async () => {
    const h = await harness();
    const { jobId } = await seedAlice(h);
    const bob = await h.login('bob', 'bob-password-1');
    await bob.request('/api/works', {
      method: 'POST',
      body: { name: 'bob 的书', model: 'fake-model', targetWords: 600 },
    });

    const aliceRecord = h.store.getUserByUsername('alice')!;
    const bobRecord = h.store.getUserByUsername('bob')!;
    expect(aliceRecord.id).not.toBe(bobRecord.id);

    const aliceDb = readFileSync(h.store.userDbPath(aliceRecord.id));
    expect(aliceDb.byteLength).toBeGreaterThan(0);
    // bob 的库里不应出现 alice 的作业 id 字符串
    const bobDb = readFileSync(h.store.userDbPath(bobRecord.id));
    expect(bobDb.includes(Buffer.from(jobId))).toBe(false);
    // 作业产物在各自目录下
    const job = h.runner.getJob(aliceRecord.id, jobId)!;
    expect(job.baseDir.startsWith(join(h.dir, 'users', aliceRecord.id))).toBe(true);
  });
});

describe('管理员接口的边界', () => {
  it('管理员能看到全部账号；使用者访问 admin 接口 → 401', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const bob = await h.login('bob', 'bob-password-1');

    const list = await alice.request('/api/admin/users');
    expect(list.status).toBe(200);
    expect(list.body.users.map((user: { username: string }) => user.username).sort()).toEqual([
      'alice',
      'bob',
    ]);

    expect((await bob.request('/api/admin/users')).status).toBe(401);
  });

  it('管理员不能通过路径穿越读取别的用户目录', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const bobRecord = h.store.getUserByUsername('bob')!;
    const res = await alice.request(`/api/admin/users/${encodeURIComponent(bobRecord.id + '/../../x')}/disable`, {
      method: 'POST',
      body: { disabled: true },
    });
    // 找不到该用户 → 不执行任何变更（store 内部校验 id 形状）
    expect([200, 404]).toContain(res.status);
    expect(h.store.getUserByUsername('bob')!.disabled).toBe(0);
  });
});