// 管理端路由：巡检触发、用户管理。
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DataStore } from '../store';
import { runPatrol } from '../patrol';
import { Unauthorized } from '../errors';
import { json, readJson } from '../httpKit';

type SessionLike = { userId: string; username: string; role: string };

export type AdminRouteCtx = {
  req: IncomingMessage;
  res: ServerResponse;
  path: string;
  store: DataStore;
  getUser: () => SessionLike;
  csrf: () => void;
  patrol: {
    provider?: unknown;
    config?: unknown;
    model?: string | null;
  };
};

export async function handleAdminRoutes(ctx: AdminRouteCtx): Promise<boolean> {
  const { req, res, path, store } = ctx;

  if (path === '/api/admin/patrol' && req.method === 'POST') {
    const user = ctx.getUser();
    ctx.csrf();
    if (user.role !== 'admin') throw new Unauthorized('需要管理员权限');
    const body = await readJson(req);
    const result = await runPatrol(store, {
      limit: Number(body.limit ?? 10),
      batchSize: body.batchSize ? Number(body.batchSize) : undefined,
      useModel: body.useModel === true && Boolean(ctx.patrol.provider),
      provider: ctx.patrol.provider as never,
      config: ctx.patrol.config as never,
      model: ctx.patrol.model ?? undefined,
    });
    json(res, 200, { ok: true, result });
    return true;
  }

  if (path === '/api/admin/users' && req.method === 'GET') {
    const user = ctx.getUser();
    if (user.role !== 'admin') throw new Unauthorized('需要管理员权限');
    json(res, 200, { ok: true, users: store.listUsers() });
    return true;
  }

  const adminUserMatch = /^\/api\/admin\/users\/([^/]+)(\/.*)?$/.exec(path);
  if (adminUserMatch) {
    const user = ctx.getUser();
    ctx.csrf();
    if (user.role !== 'admin') throw new Unauthorized('需要管理员权限');
    const targetId = decodeURIComponent(adminUserMatch[1]);
    const rest = adminUserMatch[2] ?? '';
    if (rest === '/disable' && req.method === 'POST') {
      const body = await readJson(req);
      store.setDisabled(targetId, Boolean(body.disabled));
      json(res, 200, { ok: true });
      return true;
    }
    if (rest === '/password' && req.method === 'POST') {
      const body = await readJson(req);
      store.setPassword(targetId, String(body.password ?? ''));
      json(res, 200, { ok: true });
      return true;
    }
    if (rest === '' && req.method === 'DELETE') {
      store.deleteUser(targetId);
      json(res, 200, { ok: true });
      return true;
    }
  }

  return false;
}
