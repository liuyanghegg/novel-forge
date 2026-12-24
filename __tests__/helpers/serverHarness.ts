import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { registerCoreTools } from '@/agent/tools/defs';
import { DataStore } from '../../server/store';
import { JobRunner } from '../../server/jobs';
import { createApp, type AppHandle } from '../../server/http';
import { createFakeProvider, type FakeOptions } from '../../server/fakeProvider';

/**
 * 多账号服务端测试台：
 * - 每次测试一个临时数据目录（账号库 + 用户库 + 作品库 + 作业目录）；
 * - 默认建 alice（管理员）/ bob（使用者）两个账号，用于隔离断言；
 * - 返回带 cookie 的客户端，模拟浏览器会话（含 CSRF 双提交）。
 */

export type HarnessOptions = {
  fake?: FakeOptions;
  users?: { username: string; password: string; role?: 'admin' | 'user' }[];
  chapterTimeoutMs?: number;
  webRoot?: string;
  authorSession?: import('@/agent/runtime/session').ProviderSession;
  /** 需要“按用户解析”的测试用；优先于 authorSession。 */
  authorSessionResolver?: import('../../server/session').ProviderSessionResolver;
};

export type ApiResult<T> = { status: number; body: T };

export type ApiClient = {
  username: string;
  cookies: Map<string, string>;
  request<T = any>(
    path: string,
    init?: { method?: string; body?: unknown; skipCsrf?: boolean }
  ): Promise<ApiResult<T>>;
  raw(path: string, init?: { method?: string; body?: unknown; skipCsrf?: boolean }): Promise<Response>;
};

export type Harness = {
  dir: string;
  store: DataStore;
  runner: JobRunner;
  app: AppHandle;
  url: string;
  events: { userId: string; jobId: string; type: string; message: string | null }[];
  login(username: string, password: string): Promise<ApiClient>;
  close(): Promise<void>;
};

export async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  registerCoreTools();
  const dir = mkdtempSync(join(tmpdir(), 'nf-web-'));
  const store = new DataStore(dir);

  for (const user of options.users ?? [
    { username: 'alice', password: 'alice-password-1', role: 'admin' as const },
    { username: 'bob', password: 'bob-password-1', role: 'user' as const },
  ]) {
    store.createUser(user);
  }

  const events: Harness['events'] = [];
  const runner = new JobRunner({
    store,
    provider: createFakeProvider(options.fake),
    providerConfig: { apiKey: 'fake' },
    chapterTimeoutMs: options.chapterTimeoutMs,
    onEvent: (userId, jobId, event) => {
      events.push({ userId, jobId, type: event.type, message: event.message });
    },
  });

  const app = createApp({
    runner,
    store,
    webRoot: options.webRoot ?? resolve(process.cwd(), 'web'),
    defaultModel: 'fake-model',
    heartbeatMs: 500,
    authorSessionResolver:
      options.authorSessionResolver ??
      (options.authorSession ? () => options.authorSession ?? null : undefined),
  });
  const { url, port } = await app.listen(0, '127.0.0.1');
  void port;

  return {
    dir,
    store,
    runner,
    app,
    url,
    events,
    async login(username, password) {
      const client = createClient(url);
      // 登录失败不抛异常：返回没有会话 cookie 的客户端，便于断言「未登录」行为
      await client.raw('/api/auth/login', { method: 'POST', body: { username, password } });
      client.username = username;
      return client;
    },
    async close() {
      await app.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function createClient(baseUrl: string): ApiClient {
  const cookies = new Map<string, string>();

  const cookieHeader = () =>
    [...cookies.entries()].map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('; ');

  const readCookies = (res: Response) => {
    for (const rawCookie of res.headers.getSetCookie?.() ?? []) {
      const [pair] = rawCookie.split(';');
      const [key, ...rest] = pair.split('=');
      const value = decodeURIComponent(rest.join('='));
      if (value === '') cookies.delete(key);
      else cookies.set(key, value);
    }
  };

  const raw = async (path: string, init: { method?: string; body?: unknown; skipCsrf?: boolean } = {}) => {
    const method = init.method ?? 'GET';
    const headers: Record<string, string> = {};
    if (cookieHeader()) headers.Cookie = cookieHeader();
    if (method !== 'GET' && method !== 'HEAD') {
      headers['Content-Type'] = 'application/json';
      const csrf = cookies.get('nf_csrf');
      if (csrf && !init.skipCsrf) headers['X-CSRF-Token'] = csrf;
    }
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      redirect: 'manual',
    });
    readCookies(res);
    return res;
  };

  const client: ApiClient = {
    username: '',
    cookies,
    raw,
    async request<T = any>(path: string, init: { method?: string; body?: unknown; skipCsrf?: boolean } = {}) {
      const res = await raw(path, init);
      let body: T | null = null;
      try {
        body = (await res.json()) as T;
      } catch {
        body = null;
      }
      return { status: res.status, body: body as T };
    },
  };
  return client;
}