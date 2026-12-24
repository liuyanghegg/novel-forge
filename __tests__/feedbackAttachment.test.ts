import { describe, expect, it, afterEach } from 'vitest';
import { createHarness, type Harness } from './helpers/serverHarness';

/** 反馈附件：上传/列表/下载/类型与大小校验/越权。 */
const harnesses: Harness[] = [];
afterEach(async () => {
  while (harnesses.length > 0) await harnesses.pop()?.close();
});

// 1x1 PNG
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('反馈附件', () => {
  it('上传 png → 列表可见 → 可下载且字节一致', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const alice = await h.login('alice', 'alice-password-1');
    const created = await alice.request('/api/feedback', {
      method: 'POST',
      body: { category: 'bug', title: '带截图的反馈', body: '按钮错位，见截图。' },
    });
    const id = created.body.feedback.id;
    const upload = await alice.request(`/api/feedback/${id}/attachments`, {
      method: 'POST',
      body: { filename: 'shot.png', mime: 'image/png', data: PNG_BASE64 },
    });
    expect(upload.status).toBe(201);
    expect(upload.body.attachment.sizeBytes).toBeGreaterThan(0);

    const list = await alice.request(`/api/feedback/${id}/attachments`);
    expect(list.body.attachments).toHaveLength(1);
    expect(list.body.attachments[0].mime).toBe('image/png');

    const download = await alice.raw(`/api/feedback/${id}/attachments/${upload.body.attachment.id}`);
    expect(download.status).toBe(200);
    expect(download.headers.get('content-type')).toBe('image/png');
    const buffer = Buffer.from(await download.arrayBuffer());
    expect(buffer.toString('base64')).toBe(PNG_BASE64);
  });

  it('非图片类型被拒（400）', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const alice = await h.login('alice', 'alice-password-1');
    const created = await alice.request('/api/feedback', {
      method: 'POST',
      body: { category: 'other', title: '类型校验测试', body: '描述足够长度的内容。' },
    });
    const res = await alice.request(`/api/feedback/${created.body.feedback.id}/attachments`, {
      method: 'POST',
      body: { filename: 'evil.html', mime: 'text/html', data: PNG_BASE64 },
    });
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toContain('不支持');
  });

  it('超过 5MB 被拒（400）', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const alice = await h.login('alice', 'alice-password-1');
    const created = await alice.request('/api/feedback', {
      method: 'POST',
      body: { category: 'other', title: '大小校验测试', body: '描述足够长度的内容。' },
    });
    const big = Buffer.alloc(5 * 1024 * 1024 + 1024, 1).toString('base64');
    const res = await alice.request(`/api/feedback/${created.body.feedback.id}/attachments`, {
      method: 'POST',
      body: { filename: 'big.png', mime: 'image/png', data: big },
    });
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toContain('过大');
  });

  it('别人不能看/传我的附件 → 404', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const alice = await h.login('alice', 'alice-password-1');
    const bob = await h.login('bob', 'bob-password-1');
    const created = await alice.request('/api/feedback', {
      method: 'POST',
      body: { category: 'bug', title: '私有附件测试', body: '描述足够长度的内容。' },
    });
    const id = created.body.feedback.id;
    expect((await bob.request(`/api/feedback/${id}/attachments`)).status).toBe(404);
    const upload = await bob.request(`/api/feedback/${id}/attachments`, {
      method: 'POST',
      body: { filename: 'x.png', mime: 'image/png', data: PNG_BASE64 },
    });
    expect(upload.status).toBe(404);
  });

  it('文件名里的路径字符被清洗，不产生穿越', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const alice = await h.login('alice', 'alice-password-1');
    const created = await alice.request('/api/feedback', {
      method: 'POST',
      body: { category: 'bug', title: '穿越文件名测试', body: '描述足够长度的内容。' },
    });
    const res = await alice.request(`/api/feedback/${created.body.feedback.id}/attachments`, {
      method: 'POST',
      body: { filename: '../../etc/passwd.png', mime: 'image/png', data: PNG_BASE64 },
    });
    expect(res.status).toBe(201);
    expect(res.body.attachment.filename).not.toContain('..');
    expect(res.body.attachment.filename).not.toContain('/');
  });

  it('详情接口会带出附件列表', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const alice = await h.login('alice', 'alice-password-1');
    const created = await alice.request('/api/feedback', {
      method: 'POST',
      body: { category: 'ux', title: '详情带附件测试', body: '描述足够长度的内容。' },
    });
    const id = created.body.feedback.id;
    await alice.request(`/api/feedback/${id}/attachments`, {
      method: 'POST',
      body: { filename: 'a.png', mime: 'image/png', data: PNG_BASE64 },
    });
    const detail = await alice.request(`/api/feedback/${id}`);
    expect(detail.body.attachments).toHaveLength(1);
  });
});
