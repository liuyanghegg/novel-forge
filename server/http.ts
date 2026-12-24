import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { checkAuth } from './auth';
import { BadRequest, NotFound, isTerminal, type JobEvent, type JobRunner, type JobStatus } from './jobs';
import { Unauthorized } from './errors';
import { handleFeedbackRoutes } from './routes/feedback';
import { handleWorkExtrasRoutes } from './routes/workExtras';
import { handleWorksRoutes } from './routes/works';
import { handleWorkEditorRoutes } from './routes/workEditor';
import { handleSearchRoutes } from './routes/search';
import { handleJobsRoutes } from './routes/jobs';
import { handleAdminRoutes } from './routes/admin';
import { handleAuthoringRoutes } from './routes/authoring';
import { json, sleep, randomToken, cookie, readJson } from './httpKit';
import { createSseWriter } from './sse';
import type { DataStore } from './store';
import { FeedbackStore, FeedbackError } from './feedback';
import { runPatrol } from './patrol';
import { issueSessionToken, validateUsername } from './accounts';
import { testModel } from '@/domain/services/modelTest';
import { providerForKind } from './session';

/** 生产入口从这里把真实队列事件接到页面，无 runner → HTTP 反向依赖。 */
export const jobEventBridge: { emit: AppHandle['emit'] | null } = { emit: null };

/**
 * 路由（Web 控制台 + JSON API）。
 *
 * 二选一鉴权（每次请求只走其中一条，不做「任一通过」的模糊判断）：
 *   A. 会话 cookie `nf_session=<token>`（浏览器；HttpOnly + SameSite=Strict + Secure）
 *   B. `Authorization: Bearer <token>`（curl/脚本；仅配置了 SERVER_TOKEN 时启用）
 *
 * 会话模式的写操作额外校验 `X-CSRF-Token` 与 cookie `nf_csrf` 一致（双提交防护）；
 * 业务数据全部按会话 userId 隔离，接口里不存在「跨用户查询」这条路径。
 */

export type SessionUser = { userId: string; username: string; role: 'admin' | 'user' };

export type AuthContext =
  | ({ mode: 'session' } & SessionUser)
  | { mode: 'token' }
  | { mode: 'none' };

export type AppOptions = {
  runner: JobRunner | null;
  store: DataStore;
  /** 兼容模式：配置了 SERVER_TOKEN 时允许 Bearer 访问（脚本/CI）。 */
  token?: string;
  version?: string;
  heartbeatMs?: number;
  /** 静态资源根目录（web/）。 */
  webRoot?: string;
  /** 是否允许登录用户在页面自助注册（默认关闭，管理员建号）。 */
  allowRegistration?: boolean;
  /** 新建作品时预填的默认模型名。 */
  defaultModel?: string;
  /** 上游模型配置（管理员可见，Key 已脱敏）。 */
  modelConfig?: { protocol: string; baseUrl?: string; model: string; apiKey?: string; timeoutMs?: number };
  /** 巡检间隔（毫秒），仅用于展示。 */
  patrolIntervalMs?: number;
  /** 反馈附件目录（默认 <dataDir>/feedback）。 */
  feedbackAttachmentRoot?: string;
  /** 反馈巡检用的模型（可选；不配则只跑规则层）。 */
  patrolProvider?: import('@/agent/providers/types').Provider;
  patrolConfig?: import('@/agent/providers/types').ProviderConfig;
  patrolModel?: string;
  /** 生产入口注入作业事件转发器；直接引用模块不会形成循环依赖。 */
  onJobEvent?: (emit: (jobId: string, event: JobEvent) => void) => void;
  /** 按 userId 解析模型的作者会话（局部改稿 / AI 建书 / 文风 / Agent 对话）。 */
  authorSessionResolver?: import('./session').ProviderSessionResolver;
  now?: () => number;
};

export type AppHandle = {
  server: Server;
  listen(port: number, host?: string): Promise<{ port: number; url: string }>;
  close(): Promise<void>;
  emit(jobId: string, event: JobEvent): void;
};

type Listener = (event: JobEvent) => void;

const COOKIE_SESSION = 'nf_session';
const COOKIE_CSRF = 'nf_csrf';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

declare const __NOVEL_FORGE_VERSION__: string;
const packageVersion = typeof __NOVEL_FORGE_VERSION__ === 'undefined' ? '0.1.0-beta.1' : __NOVEL_FORGE_VERSION__;

export function createApp(options: AppOptions): AppHandle {
  const listeners = new Map<string, Set<Listener>>();
  const version = options.version ?? packageVersion;
  const heartbeatMs = options.heartbeatMs ?? 15_000;
  const store = options.store;
  const emit = (jobId: string, event: JobEvent) => {
    const set = listeners.get(jobId);
    if (!set) return;
    for (const listener of set) listener(event);
  };
  // 真实服务使用 onJobEvent 将 runner 的进度接到 SSE。
  options.onJobEvent?.(emit);

  // 供路由模块订阅单个作业的事件（SSE）。
  const subscribe = (jobId: string, listener: (event: JobEvent) => void): (() => void) => {
    const set = listeners.get(jobId) ?? new Set<Listener>();
    listeners.set(jobId, set);
    set.add(listener as unknown as Listener);
    return () => { set.delete(listener as unknown as Listener); };
  };

  const server = createServer(async (req, res) => {
    try {
      await route(req, res);
    } catch (error) {
      const status =
        error instanceof FeedbackError
          ? 400
          : error instanceof Unauthorized
            ? 401
          : error instanceof BadRequest
            ? 400
            : error instanceof NotFound
              ? 404
              : 500;
      const message = error instanceof Error ? error.message : String(error);
      if (!res.headersSent) {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      }
      res.end(JSON.stringify({ ok: false, error: message }));
    }
  });

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    const auth = authenticate(req);

    if (path === '/api/ping' && req.method === 'GET') return json(res, 200, { ok: true, version });

    if (path.startsWith('/api/auth/')) return handleAuth(auth, req, res, path);
    if (path.startsWith('/api/')) return handleApi(auth, req, res, url);

    return serveStatic(req, res, path);
  }

  // ---------------- 鉴权 ----------------

  /** 只有确实走 HTTPS（含反代 x-forwarded-proto）时才加 Secure；LAN 直连 HTTP 不能用。 */
  function isSecureRequest(req: IncomingMessage): boolean {
    if (process.env.COOKIE_SECURE === '1') return true;
    if (process.env.COOKIE_SECURE === '0') return false;
    const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase();
    if (proto === 'https') return true;
    const socket = req.socket as { encrypted?: boolean };
    return Boolean(socket?.encrypted);
  }

  function readCookie(req: IncomingMessage, name: string): string | undefined {
    const raw = req.headers.cookie;
    if (!raw) return undefined;
    for (const part of raw.split(';')) {
      const [key, ...rest] = part.trim().split('=');
      if (key === name) return decodeURIComponent(rest.join('='));
    }
    return undefined;
  }

  function authenticate(req: IncomingMessage): AuthContext {
    const raw = readCookie(req, COOKIE_SESSION);
    if (raw) {
      const session = store.getSession(raw);
      if (session) {
        const user = store.getUserById(session.userId);
        if (user && user.disabled !== 1) {
          return { mode: 'session', userId: user.id, username: user.username, role: user.role };
        }
      }
    }
    if (options.token && checkAuth(req.headers.authorization, options.token).ok) {
      return { mode: 'token' };
    }
    return { mode: 'none' };
  }

  function requireSession(auth: AuthContext): SessionUser {
    if (auth.mode !== 'session') {
      throw new Unauthorized('需要登录会话（Bearer token 只用于脚本接口）');
    }
    return auth;
  }

  function requireLogin(auth: AuthContext): void {
    if (auth.mode === 'none') throw new Unauthorized('未登录');
  }

  function requireCsrf(auth: AuthContext, req: IncomingMessage): void {
    if (auth.mode !== 'session') return;
    const header = req.headers['x-csrf-token'];
    const cookie = readCookie(req, COOKIE_CSRF);
    if (!header || !cookie || String(header) !== cookie) {
      throw new Unauthorized('CSRF 校验失败，请刷新页面重试');
    }
  }

  // ---------------- 账号与会话 ----------------

  async function handleAuth(
    auth: AuthContext,
    req: IncomingMessage,
    res: ServerResponse,
    path: string
  ): Promise<void> {
    if (path === '/api/auth/me' && req.method === 'GET') {
      if (auth.mode === 'none') return json(res, 200, { ok: true, user: null });
      if (auth.mode === 'token') {
        return json(res, 200, { ok: true, user: { id: 'token', username: 'token', role: 'admin' } });
      }
      return json(res, 200, {
        ok: true,
        user: { id: auth.userId, username: auth.username, role: auth.role },
      });
    }

    if (path === '/api/auth/login' && req.method === 'POST') {
      const body = await readJson(req);
      const user = store.authenticate(String(body.username ?? ''), String(body.password ?? ''));
      if (!user) {
        // 固定延迟，避免通过响应时间枚举用户名
        await sleep(120);
        throw new Unauthorized('用户名或密码不正确');
      }
      const session = issueSessionToken(30);
      store.createSession(user.id, session.tokenHash, session.expiresAt, req.headers['user-agent']);
      const csrf = randomToken();
      const secure = isSecureRequest(req);
      res.setHeader('Set-Cookie', [
        cookie(COOKIE_SESSION, session.token, { maxAge: 30 * 24 * 3600, secure }),
        // CSRF cookie 必须可被 JS 读到（双提交模式）：JS 读 cookie → 放进 X-CSRF-Token
        cookie(COOKIE_CSRF, csrf, { maxAge: 30 * 24 * 3600, httpOnly: false, secure }),
      ]);
      return json(res, 200, {
        ok: true,
        user: { id: user.id, username: user.username, role: user.role },
        csrf,
      });
    }

    if (path === '/api/auth/register' && req.method === 'POST') {
      const body = await readJson(req);
      const username = String(body.username ?? '');
      const password = String(body.password ?? '');
      const problem = validateUsername(username);
      if (problem) throw new BadRequest(problem);
      const first = store.countUsers() === 0;
      // 首个用户自动成为管理员（引导）；之后只有管理员能建号，除非显式开启自助注册
      if (!first) {
        if (options.allowRegistration) {
          if (auth.mode === 'session') requireCsrf(auth, req);
        } else {
          const user = requireSession(auth);
          requireCsrf(auth, req);
          if (user.role !== 'admin') throw new Unauthorized('只有管理员可以创建账号');
        }
      }
      const user = store.createUser({ username, password, role: first ? 'admin' : 'user' });
      return json(res, 201, {
        ok: true,
        user: { id: user.id, username: user.username, role: user.role },
      });
    }

    if (path === '/api/auth/logout' && req.method === 'POST') {
      if (auth.mode === 'session') requireCsrf(auth, req);
      const token = readCookie(req, COOKIE_SESSION);
      if (token) store.deleteSession(token);
      res.setHeader('Set-Cookie', [
        cookie(COOKIE_SESSION, '', { maxAge: 0, secure: isSecureRequest(req) }),
        cookie(COOKIE_CSRF, '', { maxAge: 0, secure: isSecureRequest(req) }),
      ]);
      return json(res, 200, { ok: true });
    }

    if (path === '/api/auth/password' && req.method === 'POST') {
      const user = requireSession(auth);
      requireCsrf(auth, req);
      const body = await readJson(req);
      if (!store.authenticate(user.username, String(body.current ?? ''))) {
        throw new Unauthorized('当前密码不正确');
      }
      const next = String(body.next ?? '');
      if (next.length < 8) throw new BadRequest('新密码至少 8 位');
      store.setPassword(user.userId, next);
      return json(res, 200, { ok: true });
    }

    throw new NotFound(`未知路由 ${req.method} ${path}`);
  }

  // ---------------- 业务 API ----------------

  async function handleApi(
    auth: AuthContext,
    req: IncomingMessage,
    res: ServerResponse,
    url: URL
  ): Promise<void> {
    requireLogin(auth);
    const path = url.pathname;
    const runner = options.runner;

    if (path === '/api/health' && req.method === 'GET') {
      const stats = runner?.stats() ?? { tables: 0, schemaVersion: 0 };
      return json(res, 200, {
        ok: true,
        version,
        mode: auth.mode,
        tables: stats.tables,
        schemaVersion: stats.schemaVersion,
        queue: runner?.countQueued() ?? 0,
        running: runner?.isRunning() ? 1 : 0,
        uptimeSec: Math.round(process.uptime()),
      });
    }

    if (path === '/api/models' && req.method === 'GET') {
      const user = requireSession(auth);
      const providers = options.store.listUserProviders(user.userId);
      const mask = (value?: string): string => {
        if (!value) return '（未配置）';
        return value.length <= 4 ? '****' : `****${value.slice(-4)}`;
      };
      // 用户自配 provider 是最重要的信息；管理员额外看到全局 env 兜底。
      const adminConfig = user.role === 'admin'
        ? {
            protocol: options.modelConfig?.protocol,
            baseUrl: options.modelConfig?.baseUrl ?? null,
            model: options.modelConfig?.model,
            apiKeyMasked: mask(options.modelConfig?.apiKey),
            timeoutMs: options.modelConfig?.timeoutMs ?? null,
          }
        : null;
      return json(res, 200, {
        ok: true,
        default: options.defaultModel ?? '',
        providers,
        hasUserProvider: providers.some((p) => p.isActive === 1),
        config: adminConfig,
        patrol: user.role === 'admin' ? {
          enabled: options.patrolModel ? true : false,
          model: options.patrolModel ?? null,
          intervalMs: options.patrolIntervalMs ?? null,
        } : undefined,
      });
    }

    if (await handleAuthoringRoutes({
      req,
      res,
      path,
      runner,
      getUser: () => requireSession(auth),
      csrf: () => requireCsrf(auth, req),
    })) {
      return;
    }

    // 用户保存/删除自己的模型配置
    if (path === '/api/models' && req.method === 'POST') {
      const user = requireSession(auth);
      requireCsrf(auth, req);
      const body = await readJson(req);
      const kind = String(body.kind ?? 'compatible');
      if (!['openai', 'compatible', 'anthropic', 'gemini'].includes(kind)) throw new BadRequest('不支持的协议');
      const apiKey = String(body.apiKey ?? '');
      if (!apiKey.trim()) throw new BadRequest('API Key 不能为空');
      if (!String(body.model ?? '').trim()) throw new BadRequest('模型名不能为空');
      const saved = options.store.saveUserProvider(user.userId, {
        name: String(body.name ?? '自定义'),
        kind,
        baseUrl: body.baseUrl ? String(body.baseUrl) : undefined,
        model: String(body.model),
        apiKey: apiKey.trim(),
        contextWindow: body.contextWindow ? Number(body.contextWindow) : undefined,
        maxOutputTokens: body.maxOutputTokens ? Number(body.maxOutputTokens) : undefined,
        roleModels: body.roleModels && typeof body.roleModels === 'object'
          ? Object.fromEntries(
              Object.entries(body.roleModels as Record<string, unknown>)
                .filter(([, value]) => typeof value === 'string' && String(value).trim())
                .map(([role, value]) => [role, String(value).trim()])
            )
          : undefined,
      });
      return json(res, 201, { ok: true, ...saved });
    }

    if (path === '/api/models/delete' && req.method === 'POST') {
      const user = requireSession(auth);
      requireCsrf(auth, req);
      const body = await readJson(req);
      options.store.deleteUserProvider(user.userId, String(body.providerId ?? ''));
      return json(res, 200, { ok: true });
    }

    // 连通性测试：优先用 body 里的临时配置，否则用用户当前配置
    if (path === '/api/models/test' && req.method === 'POST') {
      const user = requireSession(auth);
      requireCsrf(auth, req);
      const body = await readJson(req);
      const kind = (body.kind ?? 'compatible') as import('@/agent/providers/types').ProviderKind;
      const apiKey = String(body.apiKey ?? '');
      const baseUrl = body.baseUrl ? String(body.baseUrl) : undefined;
      const model = String(body.model ?? '');
      let provider = options.authorSessionResolver?.(user.userId);
      if (apiKey && (baseUrl || provider === null)) {
        provider = {
          providerId: 'test',
          provider: providerForKind(kind),
          config: { apiKey, baseUrl },
          model: model || 'default',
          roleModels: {},
        };
      }
      if (!provider) throw new BadRequest('还没有配置模型');
      const result = await testModel(provider.provider, provider.config, provider.model);
      return json(res, 200, { ok: result.ok, latencyMs: result.latencyMs, message: result.message });
    }

    if (await handleSearchRoutes({
      req, res, url, path, store,
      getUser: () => requireSession(auth),
      csrf: () => requireCsrf(auth, req),
    })) {
      return;
    }

    if (await handleWorksRoutes({
      req, res, url, path, runner,
      getUser: () => requireSession(auth),
      csrf: () => requireCsrf(auth, req),
    })) {
      return;
    }

    if (await handleWorkExtrasRoutes({
      req, res, path, runner,
      getUser: () => requireSession(auth),
      csrf: () => requireCsrf(auth, req),
    })) {
      return;
    }

    const exportMatch = /^\/api\/jobs\/([^/]+)\/export\/([^/]+)$/.exec(path);
    if (exportMatch && req.method === 'GET') {
      const user = requireSession(auth);
      const jobId = decodeURIComponent(exportMatch[1]);
      const name = decodeURIComponent(exportMatch[2]);
      const content = await runner?.getArtifactAsync(user.userId, jobId, name);
      if (content === null || content === undefined) throw new NotFound('产物不存在');
      const filename = `${jobId}-${name}`;
      res.writeHead(200, {
        'Content-Type': name.endsWith('.json') ? 'application/json; charset=utf-8' : 'text/markdown; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      });
      res.end(content);
      return;
    }

    if (await handleWorkEditorRoutes({
      req, res, path, runner,
      getUser: () => requireSession(auth),
      csrf: () => requireCsrf(auth, req),
      getSession: (userId) => options.authorSessionResolver?.(userId) ?? null,
    })) {
      return;
    }

    if (await handleJobsRoutes({
      req, res, url, path, runner,
      getUser: () => requireSession(auth),
      csrf: () => requireCsrf(auth, req),
      heartbeatMs,
      subscribe,
      isTerminal: (status: string) => isTerminal(status as JobStatus),
      isTerminalEvent,
    })) {
      return;
    }

    // ---------------- 反馈 ----------------
    if (
      await handleFeedbackRoutes({
        req,
        res,
        url,
        path,
        store,
        feedbackAttachmentRoot: options.feedbackAttachmentRoot,
        getUser: () => requireSession(auth),
        csrf: () => requireCsrf(auth, req),
      })
    ) {
      return;
    }

    if (await handleAdminRoutes({
      req, res, path, store,
      getUser: () => requireSession(auth),
      csrf: () => requireCsrf(auth, req),
      patrol: { provider: options.patrolProvider, config: options.patrolConfig, model: options.patrolModel },
    })) {
      return;
    }

    throw new NotFound(`未知路由 ${req.method} ${path}`);
  }

  // ---------------- 静态资源 ----------------

  async function serveStatic(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    if (!options.webRoot) return json(res, 404, { ok: false, error: 'Web 控制台未配置' });
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return json(res, 405, { ok: false, error: '不支持的方法' });
    }
    const clean = path === '/' ? '/index.html' : path;
    if (clean.includes('..')) return json(res, 400, { ok: false, error: '非法路径' });
    const file = `${options.webRoot.replace(/\/$/, '')}${clean}`;
    try {
      const content = await readFile(file);
      res.writeHead(200, {
        'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
        'Cache-Control': clean.endsWith('.html') ? 'no-store' : 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      });
      res.end(req.method === 'HEAD' ? undefined : content);
    } catch {
      // 只有无扩展名的页面路由回退；缺失 JS/CSS/图标应暴露为 404。
      if (extname(clean)) return json(res, 404, { ok: false, error: '静态资源不存在' });
      try {
        const index = await readFile(`${options.webRoot.replace(/\/$/, '')}/index.html`);
        res.writeHead(200, {
          'Content-Type': MIME['.html'],
          'Cache-Control': 'no-store',
        });
        res.end(req.method === 'HEAD' ? undefined : index);
      } catch {
        return json(res, 404, { ok: false, error: '页面不存在' });
      }
    }
  }

  jobEventBridge.emit = emit;
  return {
    server,
    listen(port, host = '0.0.0.0') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          const address = server.address();
          const actual = typeof address === 'object' && address ? address.port : port;
          resolve({ port: actual, url: `http://${host}:${actual}` });
        });
      });
    },
    close() {
      return new Promise((resolve) => {
        for (const set of listeners.values()) {
          for (const listener of set) {
            listener({
              seq: Number.MAX_SAFE_INTEGER,
              type: 'end',
              message: null,
              payload: null,
              createdAt: Date.now(),
            });
          }
          set.clear();
        }
        server.close(() => resolve());
      });
    },
    emit,
  };
}

function isTerminalEvent(event: JobEvent): boolean {
  return ['done', 'failed', 'cancelled', 'interrupted'].includes(event.type);
}

