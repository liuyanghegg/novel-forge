import { describe, expect, it, afterEach } from 'vitest';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHarness, type Harness } from './helpers/serverHarness';

/**
 * 删除作品：作品列表与作业记录必须消失，且不留孤儿数据；
 * 磁盘正文库按“防误删”策略保留，但接口层不再可见。
 */

const harnesses: Harness[] = [];
afterEach(async () => {
  while (harnesses.length > 0) await harnesses.pop()?.close();
});

async function seedGenerated(h: Harness) {
  const admin = await h.login('alice', 'alice-password-1');
  const created = await admin.request('/api/works', {
    method: 'POST',
    body: { name: '待删作品', model: 'fake-model', targetWords: 600 },
  });
  expect(created.status).toBe(201);
  const workId = created.body.work.id as string;
  await admin.request('/api/jobs', { method: 'POST', body: { workId, chapters: 1 } });
  await h.runner.runNextQueued();
  return { admin, workId };
}

describe('删除作品', () => {
  it('删除后作品从列表消失，再访问 404', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const { admin, workId } = await seedGenerated(h);

    const jobsBefore = await admin.request('/api/jobs?limit=100');
    expect(jobsBefore.body.jobs.some((j: { workId: string }) => j.workId === workId)).toBe(true);

    const del = await admin.request(`/api/works/${workId}`, { method: 'DELETE' });
    expect(del.status).toBe(200);

    const list = await admin.request('/api/works');
    expect(list.body.works.some((w: { id: string }) => w.id === workId)).toBe(false);

    const again = await admin.request(`/api/works/${workId}`);
    expect(again.status).toBe(404);
  });

  it('删除后作业记录不再出现（无孤儿作业）', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const { admin, workId } = await seedGenerated(h);

    await admin.request(`/api/works/${workId}`, { method: 'DELETE' });

    const jobs = await admin.request('/api/jobs?limit=100');
    expect(jobs.body.jobs.some((j: { workId: string }) => j.workId === workId)).toBe(false);
  });

  it('磁盘正文库按防误删策略保留', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const { admin, workId } = await seedGenerated(h);

    // 删除前：能通过目录扫描找到这本书的正文库
    const worksRoot = join(h.dir, 'users');
    const findWorkDb = () => {
      for (const user of readdirSync(worksRoot)) {
        const candidate = join(worksRoot, user, 'works', workId, 'novel.db');
        if (existsSync(candidate)) return candidate;
      }
      return null;
    };
    expect(findWorkDb()).not.toBeNull();

    await admin.request(`/api/works/${workId}`, { method: 'DELETE' });

    // 删除后：接口层不可见，但磁盘文件按防误删策略保留
    const list = await admin.request('/api/works');
    expect(list.body.works.some((w: { id: string }) => w.id === workId)).toBe(false);
    expect(findWorkDb()).not.toBeNull();
  });

  it('别人的作品不能删（404 且不生效）', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const { admin, workId } = await seedGenerated(h);
    const bob = await h.login('bob', 'bob-password-1');

    const del = await bob.request(`/api/works/${workId}`, { method: 'DELETE' });
    expect(del.status).toBe(404);

    const still = await admin.request('/api/works');
    expect(still.body.works.some((w: { id: string }) => w.id === workId)).toBe(true);
  });

  it('删除不存在的作品返回 404', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const admin = await h.login('alice', 'alice-password-1');
    const del = await admin.request('/api/works/w_not_exist', { method: 'DELETE' });
    expect(del.status).toBe(404);
  });

  it('缺少 CSRF 时拒绝删除', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const { admin, workId } = await seedGenerated(h);

    const del = await admin.request(`/api/works/${workId}`, { method: 'DELETE', skipCsrf: true });
    expect(del.status).toBe(401);

    const still = await admin.request('/api/works');
    expect(still.body.works.some((w: { id: string }) => w.id === workId)).toBe(true);
  });
});