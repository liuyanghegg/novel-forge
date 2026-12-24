// 查找/跨作品检索/替换路由。
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DataStore } from '../store';
import { replaceInWork, searchWorks } from '../workSearch';
import { json, readJson } from '../httpKit';

type SessionLike = { userId: string; username: string; role: string };

export type SearchRouteCtx = {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  path: string;
  store: DataStore;
  getUser: () => SessionLike;
  csrf: () => void;
};

export async function handleSearchRoutes(ctx: SearchRouteCtx): Promise<boolean> {
  const { req, res, url, path, store } = ctx;
  if (path === '/api/search' && req.method === 'GET') {
    const user = ctx.getUser();
    const q = url.searchParams.get('q') ?? '';
    const workId = url.searchParams.get('workId') || undefined;
    json(res, 200, { ok: true, matches: searchWorks(store, user.userId, q, { workId }) });
    return true;
  }
  const m = /^\/api\/works\/([^/]+)\/replace$/.exec(path);
  if (m && req.method === 'POST') {
    const user = ctx.getUser();
    ctx.csrf();
    const body = await readJson(req);
    const result = await replaceInWork(store, user.userId, decodeURIComponent(m[1]), String(body.find ?? ''), String(body.replace ?? ''));
    json(res, 200, { ok: true, ...result });
    return true;
  }
  return false;
}
