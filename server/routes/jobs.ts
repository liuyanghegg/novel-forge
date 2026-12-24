// 作业路由：创建/列表/详情/事件(SSE)/日志/章节输出/产物/取消/继续。
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { JobEvent, JobRunner } from '../jobs';
import { BadRequest, NotFound } from '../errors';
import { json, readJson } from '../httpKit';
import { createSseWriter } from '../sse';

type SessionLike = { userId: string; username: string; role: string };
type JobEventLike = JobEvent;

export type JobsRouteCtx = {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  path: string;
  runner?: JobRunner | null;
  getUser: () => SessionLike;
  csrf: () => void;
  heartbeatMs: number;
  subscribe: (jobId: string, listener: (event: JobEventLike) => void) => () => void;
  isTerminal: (status: string) => boolean;
  isTerminalEvent: (event: JobEventLike) => boolean;
};

export async function handleJobsRoutes(ctx: JobsRouteCtx): Promise<boolean> {
  const { req, res, url, path, runner } = ctx;

  if (path === '/api/jobs' && req.method === 'POST') {
    const user = ctx.getUser();
    ctx.csrf();
    const body = await readJson(req);
    const job = runner?.createJob(user.userId, {
      workId: String(body.workId ?? ''),
      chapters: body.chapters === undefined ? undefined : Number(body.chapters),
      planFirst: Boolean(body.planFirst),
      parallelPlanning: Boolean(body.parallelPlanning),
      planBuffer: body.planBuffer === undefined ? undefined : Number(body.planBuffer),
      mode: body.mode === 'step' ? 'step' : 'auto',
    });
    json(res, 202, { ok: true, jobId: job?.id, status: job?.status });
    return true;
  }

  if (path === '/api/jobs' && req.method === 'GET') {
    const user = ctx.getUser();
    const limit = Number(url.searchParams.get('limit') ?? 20);
    json(res, 200, { ok: true, jobs: runner?.listJobs(user.userId, Number.isFinite(limit) ? limit : 20) ?? [] });
    return true;
  }

  const jobMatch = /^\/api\/jobs\/([^/]+)(\/.*)?$/.exec(path);
  if (jobMatch) {
    const user = ctx.getUser();
    const jobId = decodeURIComponent(jobMatch[1]);
    const rest = jobMatch[2] ?? '';
    const job = runner?.getJob(user.userId, jobId);
    if (!job) throw new NotFound('作业不存在');

    if (rest === '' && req.method === 'GET') {
      json(res, 200, { ok: true, job, chapters: runner?.listChapters(user.userId, jobId) ?? [] });
      return true;
    }

    if (rest === '/events' && req.method === 'GET') {
      const after = Number(req.headers['last-event-id'] ?? url.searchParams.get('after') ?? 0);
      const writer = createSseWriter(res);
      let unsubscribe: (() => void) | null = null;
      let heartbeat: NodeJS.Timeout | null = null;
      let closed = false;
      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (heartbeat) clearInterval(heartbeat);
        unsubscribe?.();
        res.off('close', cleanup);
      };
      const listener = (event: JobEventLike) => {
        if (writer.closed) return;
        if (event.seq <= after) return;
        writer.send(event);
        if (ctx.isTerminalEvent(event)) {
          cleanup();
          setTimeout(() => writer.close(), 50);
        }
      };
      for (const event of runner?.listEvents(user.userId, jobId, Number.isFinite(after) ? after : 0) ?? []) {
        writer.send(event);
      }
      if (ctx.isTerminal(job.status)) {
        setTimeout(() => writer.close(), 10);
        return true;
      }
      unsubscribe = ctx.subscribe(jobId, listener);
      heartbeat = setInterval(() => writer.heartbeat(), ctx.heartbeatMs);
      res.on('close', cleanup);
      return true;
    }

    if (rest === '/log' && req.method === 'GET') {
      const after = Number(url.searchParams.get('after') ?? 0);
      json(res, 200, { ok: true, events: runner?.listEvents(user.userId, jobId, Number.isFinite(after) ? after : 0) ?? [] });
      return true;
    }

    const outputMatch = /^\/chapters\/([^/]+)\/output$/.exec(rest);
    if (outputMatch && req.method === 'GET') {
      const chapterId = decodeURIComponent(outputMatch[1]);
      const output = runner?.getChapterOutput(user.userId, jobId, chapterId);
      if (!output) throw new NotFound('该章节还没有正文修订');
      json(res, 200, { ok: true, ...output });
      return true;
    }

    if (rest.startsWith('/artifacts/') && req.method === 'GET') {
      const name = decodeURIComponent(rest.slice('/artifacts/'.length));
      if (!/^[a-zA-Z0-9_.-]+$/.test(name)) throw new BadRequest('非法的产物名');
      const content = await runner?.getArtifactAsync(user.userId, jobId, name);
      if (content === null || content === undefined) throw new NotFound('产物不存在');
      json(res, 200, { ok: true, name, content });
      return true;
    }

    if (rest === '' && req.method === 'DELETE') {
      ctx.csrf();
      json(res, 200, { ok: true, cancelled: runner?.cancel(user.userId, jobId) ?? false });
      return true;
    }

    if (rest === '/resume' && req.method === 'POST') {
      ctx.csrf();
      const resumed = runner?.resume(user.userId, jobId) ?? false;
      if (!resumed) throw new BadRequest('作业未在等待确认');
      json(res, 200, { ok: true });
      return true;
    }
  }

  return false;
}
