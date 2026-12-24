// 反馈相关路由（提交 / 列表 / 队列 / 复核 / 回复 / 标记修复 / 附件）。
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DataStore } from '../store';
import { FeedbackStore } from '../feedback';
import { BadRequest, NotFound, Unauthorized } from '../errors';
import { json, readJson } from '../httpKit';

type SessionLike = { userId: string; username: string; role: string };

export type FeedbackRouteCtx = {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  path: string;
  store: DataStore;
  feedbackAttachmentRoot?: string;
  getUser: () => SessionLike;
  csrf: () => void;
};

export async function handleFeedbackRoutes(ctx: FeedbackRouteCtx): Promise<boolean> {
  const { req, res, url, path, store } = ctx;
  const feedback = new FeedbackStore(store, ctx.feedbackAttachmentRoot);

  if (path === '/api/feedback' && req.method === 'POST') {
    const user = ctx.getUser();
    ctx.csrf();
    const body = await readJson(req);
    const submitted = feedback.submit({
      userId: user.userId,
      username: user.username,
      category: String(body.category ?? 'other'),
      title: String(body.title ?? ''),
      body: String(body.body ?? ''),
      workId: body.workId ? String(body.workId) : null,
      chapterIdx: body.chapterIdx === undefined || body.chapterIdx === null ? null : Number(body.chapterIdx),
      jobId: body.jobId ? String(body.jobId) : null,
      page: body.page ? String(body.page) : null,
    });
    json(res, 201, { ok: true, feedback: submitted.record, duplicateOf: submitted.duplicateOf });
    return true;
  }

  if (path === '/api/feedback' && req.method === 'GET') {
    const user = ctx.getUser();
    const isAdmin = user.role === 'admin';
    const mineOnly = url.searchParams.get('mine') === '1';
    const status = url.searchParams.get('status');
    const limit = Number(url.searchParams.get('limit') ?? 50);
    json(res, 200, {
      ok: true,
      feedback: feedback.list({
        userId: mineOnly ? user.userId : undefined,
        admin: isAdmin && !mineOnly,
        status: status ? (status as never) : undefined,
        limit: Number.isFinite(limit) ? limit : 50,
      }),
      stats: isAdmin ? feedback.stats() : undefined,
    });
    return true;
  }

  if (path === '/api/feedback/queues' && req.method === 'GET') {
    const user = ctx.getUser();
    if (user.role !== 'admin') throw new Unauthorized('需要管理员权限');
    json(res, 200, { ok: true, repair: feedback.repairQueue(), review: feedback.reviewQueue() });
    return true;
  }

  const reviewMatch = /^\/api\/feedback\/([^/]+)\/review$/.exec(path);
  if (reviewMatch && req.method === 'POST') {
    const user = ctx.getUser();
    ctx.csrf();
    if (user.role !== 'admin') throw new Unauthorized('需要管理员权限');
    const body = await readJson(req);
    const decision = body.decision === 'accepted' ? 'accepted' : 'rejected';
    json(res, 200, {
      ok: true,
      feedback: feedback.review(reviewMatch[1], {
        decision,
        reply: String(body.reply ?? ''),
        actor: `admin:${user.username}`,
        severity: body.severity ? (String(body.severity) as never) : undefined,
      }),
    });
    return true;
  }

  if (path === '/api/feedback/stats' && req.method === 'GET') {
    const user = ctx.getUser();
    if (user.role !== 'admin') throw new Unauthorized('需要管理员权限');
    json(res, 200, {
      ok: true,
      stats: { ...feedback.stats(), repairQueue: feedback.repairQueue().length, reviewQueue: feedback.reviewQueue().length },
    });
    return true;
  }

  const feedbackMatch = /^\/api\/feedback\/([^/]+)(\/.*)?$/.exec(path);
  if (feedbackMatch) {
    const user = ctx.getUser();
    const feedbackId = decodeURIComponent(feedbackMatch[1]);
    const rest = feedbackMatch[2] ?? '';
    const record = feedback.get(feedbackId);
    if (!record) throw new NotFound('反馈不存在');
    const isOwner = record.userId === user.userId || user.role === 'admin';
    if (!isOwner && !(req.method === 'GET' && url.searchParams.get('public') === '1')) throw new NotFound('反馈不存在');
    if (rest === '' && req.method === 'GET') {
      json(res, 200, {
        ok: true,
        feedback: record,
        events: feedback.events(feedbackId),
        attachments: isOwner ? feedback.listAttachments(feedbackId) : [],
      });
      return true;
    }
    if (rest === '/reply' && req.method === 'POST') {
      ctx.csrf();
      if (user.role !== 'admin') throw new Unauthorized('只有管理员可以回复反馈');
      const body = await readJson(req);
      json(res, 200, { ok: true, feedback: feedback.reply(feedbackId, { reply: String(body.reply ?? ''), actor: `admin:${user.username}` }) });
      return true;
    }
    if (rest === '/fix' && req.method === 'POST') {
      ctx.csrf();
      if (user.role !== 'admin') throw new Unauthorized('只有管理员可以标记修复');
      const body = await readJson(req);
      json(res, 200, {
        ok: true,
        feedback: feedback.markFixed(feedbackId, {
          reply: String(body.reply ?? '已修复'),
          actor: `admin:${user.username}`,
          fixRef: body.fixRef ? String(body.fixRef) : undefined,
        }),
      });
      return true;
    }
  }

  const attachMatch = /^\/api\/feedback\/([^/]+)\/attachments(\/([^/]+))?$/.exec(path);
  if (attachMatch) {
    const user = ctx.getUser();
    const feedbackId = decodeURIComponent(attachMatch[1]);
    const attachmentId = attachMatch[3] ? decodeURIComponent(attachMatch[3]) : null;
    const record = feedback.get(feedbackId);
    if (!record) throw new NotFound('反馈不存在');
    if (record.userId !== user.userId && user.role !== 'admin') throw new NotFound('反馈不存在');
    if (!attachmentId && req.method === 'GET') {
      json(res, 200, { ok: true, attachments: feedback.listAttachments(feedbackId) });
      return true;
    }
    if (!attachmentId && req.method === 'POST') {
      ctx.csrf();
      const body = await readJson(req);
      const base64 = String(body.data ?? '');
      if (!base64) throw new BadRequest('缺少 data（base64）');
      const buffer = Buffer.from(base64, 'base64');
      const attachment = await feedback.addAttachment(feedbackId, {
        filename: String(body.filename ?? 'screenshot.png'),
        mime: String(body.mime ?? 'image/png'),
        data: buffer,
      });
      json(res, 201, { ok: true, attachment });
      return true;
    }
    if (attachmentId && req.method === 'GET') {
      const file = await feedback.readAttachment(feedbackId, attachmentId);
      if (!file) throw new NotFound('附件不存在');
      res.writeHead(200, {
        'Content-Type': file.mime,
        'Content-Length': file.data.byteLength,
        'Cache-Control': 'private, max-age=300',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(file.data);
      return true;
    }
  }

  return false;
}
