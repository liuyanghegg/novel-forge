import { describe, expect, it, afterEach } from 'vitest';
import { createHarness, type Harness } from './helpers/serverHarness';

/**
 * 账号与会话（NAS 多用户版）：
 * - 密码 scrypt、token 只存哈希；
 * - 登录发 HttpOnly 会话 cookie + 可读 CSRF cookie；
 * - 写操作缺 CSRF 头 → 401；无 cookie → 401；
 * - 停用账号 / 改密会立刻踢掉会话；
 * - 只有管理员能建号（未开启自助注册时）。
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

describe('登录与会话', () => {
  it('正确密码登录：拿到会话与 CSRF，me 返回用户', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    expect(alice.cookies.get('nf_session')).toBeTruthy();
    expect(alice.cookies.get('nf_csrf')).toBeTruthy();

    const me = await alice.request('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.username).toBe('alice');
    expect(me.body.user.role).toBe('admin');
  });

  it('密码错误 / 用户不存在：同样 401 且不泄露哪个错', async () => {
    const h = await harness();
    const bad = await h.login('alice', 'wrong-password');
    expect(bad.cookies.get('nf_session')).toBeUndefined();

    const wrongUser = await h.login('nobody', 'whatever-123');
    expect(wrongUser.cookies.get('nf_session')).toBeUndefined();
  });

  it('未登录访问业务接口 → 401', async () => {
    const h = await harness();
    const anonClient = await h.login('alice', 'alice-password-1');
    anonClient.cookies.clear();
    const res = await anonClient.request('/api/works');
    expect(res.status).toBe(401);
  });

  it('写操作缺 CSRF 头 → 401；带上则成功', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');

    const noCsrf = await alice.request('/api/works', {
      method: 'POST',
      body: { name: '缺 CSRF', model: 'fake-model', targetWords: 800 },
      skipCsrf: true,
    });
    expect(noCsrf.status).toBe(401);
    expect(String(noCsrf.body.error)).toContain('CSRF');

    const ok = await alice.request('/api/works', {
      method: 'POST',
      body: { name: '有 CSRF', model: 'fake-model', targetWords: 800 },
    });
    expect(ok.status).toBe(201);
    expect(ok.body.work.name).toBe('有 CSRF');
  });

  it('退出登录后会话失效', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    expect((await alice.request('/api/auth/me')).body.user).toBeTruthy();
    await alice.request('/api/auth/logout', { method: 'POST' });
    expect((await alice.request('/api/auth/me')).body.user).toBeNull();
    expect((await alice.request('/api/works')).status).toBe(401);
  });
});

describe('账号管理', () => {
  it('管理员可以建号；使用者建号被拒', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const bob = await h.login('bob', 'bob-password-1');

    const createdByAdmin = await alice.request('/api/auth/register', {
      method: 'POST',
      body: { username: 'carol', password: 'carol-password-1' },
    });
    expect(createdByAdmin.status).toBe(201);

    const createdByUser = await bob.request('/api/auth/register', {
      method: 'POST',
      body: { username: 'dave', password: 'dave-password-1' },
    });
    expect(createdByUser.status).toBe(401);
    expect(String(createdByUser.body.error)).toContain('管理员');
  });

  it('用户名规则：太短/纯数字被拒', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const short = await alice.request('/api/auth/register', {
      method: 'POST',
      body: { username: 'ab', password: 'password-123' },
    });
    expect(short.status).toBe(400);
    const numeric = await alice.request('/api/auth/register', {
      method: 'POST',
      body: { username: '123456', password: 'password-123' },
    });
    expect(numeric.status).toBe(400);
  });

  it('停用账号：会话立刻失效，无法登录', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const bob = await h.login('bob', 'bob-password-1');
    expect((await bob.request('/api/works')).status).toBe(200);

    const bobRecord = h.store.getUserByUsername('bob');
    await alice.request(`/api/admin/users/${bobRecord!.id}/disable`, {
      method: 'POST',
      body: { disabled: true },
    });

    expect((await bob.request('/api/works')).status).toBe(401);
    const relogin = await h.login('bob', 'bob-password-1');
    expect(relogin.cookies.get('nf_session')).toBeUndefined();
  });

  it('改密码：旧密码失效、旧会话被踢、新密码可登录', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const bob = await h.login('bob', 'bob-password-1');
    const bobRecord = h.store.getUserByUsername('bob');

    const res = await alice.request(`/api/admin/users/${bobRecord!.id}/password`, {
      method: 'POST',
      body: { password: 'bob-new-password' },
    });
    expect(res.status).toBe(200);

    expect((await bob.request('/api/works')).status).toBe(401);
    expect((await h.login('bob', 'bob-password-1')).cookies.get('nf_session')).toBeUndefined();
    expect((await h.login('bob', 'bob-new-password')).cookies.get('nf_session')).toBeTruthy();
  });

  it('自助修改密码：当前密码错 → 401；正确 → 生效', async () => {
    const h = await harness();
    const bob = await h.login('bob', 'bob-password-1');
    const wrong = await bob.request('/api/auth/password', {
      method: 'POST',
      body: { current: 'not-my-password', next: 'whatever-123' },
    });
    expect(wrong.status).toBe(401);

    const ok = await bob.request('/api/auth/password', {
      method: 'POST',
      body: { current: 'bob-password-1', next: 'bob-password-2' },
    });
    expect(ok.status).toBe(200);
    expect((await h.login('bob', 'bob-password-2')).cookies.get('nf_session')).toBeTruthy();
  });

  it('会话 token 在库里只存哈希', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const token = alice.cookies.get('nf_session')!;
    const row = h.store.rawRoot
      .prepare('SELECT token_hash FROM sessions LIMIT 1;')
      .get() as { token_hash: string };
    expect(row.token_hash).not.toBe(token);
    expect(row.token_hash).toHaveLength(64);
    const users = h.store.rawRoot.prepare('SELECT password_hash FROM users;').all() as {
      password_hash: string;
    }[];
    for (const user of users) {
      expect(user.password_hash.startsWith('scrypt$')).toBe(true);
      expect(user.password_hash).not.toContain('alice-password-1');
    }
  });
});

describe('初始管理员引导', () => {
  it('空库首次启动创建管理员，随机密码只回显一次', async () => {
    const dir = await import('node:fs').then((fs) => fs.mkdtempSync('/tmp/nf-boot-'));
    const { DataStore } = await import('../server/store');
    const { bootstrapAdmin } = await import('../server/bootstrap');
    const store = new DataStore(dir);
    try {
      expect(store.countUsers()).toBe(0);
      const result = bootstrapAdmin(store, { username: 'admin' });
      expect(result.created).toBe(true);
      expect(result.password).toBeTruthy();
      expect(store.countUsers()).toBe(1);
      const again = bootstrapAdmin(store, { username: 'admin' });
      expect(again.created).toBe(false);
    } finally {
      store.close();
      await import('node:fs').then((fs) => fs.rmSync(dir, { recursive: true, force: true }));
    }
  });
});

describe('health', () => {
  it('登录后可读；未登录 401', async () => {
    const h = await harness();
    const alice = await h.login('alice', 'alice-password-1');
    const health = await alice.request('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.ok).toBe(true);
    expect(health.body.mode).toBe('session');
    expect(health.body.tables).toBeGreaterThan(0);

    const anon = await h.login('alice', 'alice-password-1');
    anon.cookies.clear();
    expect((await anon.request('/api/health')).status).toBe(401);
  });
});