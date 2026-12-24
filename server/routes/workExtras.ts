// 作品扩展路由：提示词 / 写作Skill / 反AI规则 / 导入 / 参考资料 / 审稿 / 上下文 / 影响。
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { JobRunner } from '../jobs';
import { ROLES, type RoleName } from '@/agent/roles/roleToolsets';
import { validatePromptContent } from '@/domain/prompts/loader';
import { BadRequest, NotFound } from '../errors';
import { json, readJson } from '../httpKit';

type SessionLike = { userId: string; username: string; role: string };

export type WorkExtrasCtx = {
  req: IncomingMessage;
  res: ServerResponse;
  path: string;
  runner?: JobRunner | null;
  getUser: () => SessionLike;
  csrf: () => void;
};

export async function handleWorkExtrasRoutes(ctx: WorkExtrasCtx): Promise<boolean> {
  const { req, res, path, runner } = ctx;

  const promptsMatch = /^\/api\/works\/([^/]+)\/prompts$/.exec(path);
  if (promptsMatch && req.method === 'GET') {
    const user = ctx.getUser();
    const workId = decodeURIComponent(promptsMatch[1]);
    if (!runner?.getWork(user.userId, workId)) throw new NotFound('作品不存在');
    json(res, 200, { ok: true, prompts: runner.listPrompts(user.userId, workId) });
    return true;
  }

  const promptResetMatch = /^\/api\/works\/([^/]+)\/prompts\/([^/]+)\/reset$/.exec(path);
  if (promptResetMatch && req.method === 'POST') {
    const user = ctx.getUser();
    ctx.csrf();
    const workId = decodeURIComponent(promptResetMatch[1]);
    const role = decodeURIComponent(promptResetMatch[2]);
    if (!runner?.getWork(user.userId, workId)) throw new NotFound('作品不存在');
    if (!(ROLES as readonly string[]).includes(role)) throw new BadRequest('未知流程角色');
    json(res, 200, { ok: true, ...runner!.resetWorkPrompt(user.userId, workId, role) });
    return true;
  }

  const promptRoleMatch = /^\/api\/works\/([^/]+)\/prompts\/([^/]+)$/.exec(path);
  if (promptRoleMatch && req.method === 'PUT') {
    const user = ctx.getUser();
    ctx.csrf();
    const workId = decodeURIComponent(promptRoleMatch[1]);
    const role = decodeURIComponent(promptRoleMatch[2]);
    if (!runner?.getWork(user.userId, workId)) throw new NotFound('作品不存在');
    if (!(ROLES as readonly string[]).includes(role)) throw new BadRequest('未知流程角色');
    const body = await readJson(req);
    const content = String(body.content ?? '');
    if (!content.trim()) throw new BadRequest('提示词不能为空');
    const errors = validatePromptContent(role as RoleName, content);
    if (errors.length) throw new BadRequest(errors.join(' '));
    json(res, 200, { ok: true, ...runner!.saveWorkPrompt(user.userId, workId, role, content) });
    return true;
  }

  const importMatch = /^\/api\/works\/([^/]+)\/import$/.exec(path);
  if (importMatch && req.method === 'POST') {
    const user = ctx.getUser();
    ctx.csrf();
    const workId = decodeURIComponent(importMatch[1]);
    if (!runner?.getWork(user.userId, workId)) throw new NotFound('作品不存在');
    const body = await readJson(req);
    const mode = body.mode === 'reference' ? 'reference' : 'manuscript';
    json(res, 200, { ok: true, ...(await runner!.importChapters(user.userId, workId, { mode, content: String(body.content ?? '') })) });
    return true;
  }

  const referenceMatch = /^\/api\/works\/([^/]+)\/reference$/.exec(path);
  if (referenceMatch && req.method === 'GET') {
    const user = ctx.getUser();
    const workId = decodeURIComponent(referenceMatch[1]);
    if (!runner?.getWork(user.userId, workId)) throw new NotFound('作品不存在');
    json(res, 200, { ok: true, reference: runner.listReference(user.userId, workId) });
    return true;
  }

  const graphMatch = /^\/api\/works\/([^/]+)\/graph$/.exec(path);
  if (graphMatch && req.method === 'GET') {
    const user = ctx.getUser();
    const workId = decodeURIComponent(graphMatch[1]);
    if (!runner?.getWork(user.userId, workId)) throw new NotFound('作品不存在');
    json(res, 200, { ok: true, ...runner!.storyGraph(user.userId, workId) });
    return true;
  }

  const gateReportsMatch = /^\/api\/works\/([^/]+)\/chapters\/([^/]+)\/gate-reports$/.exec(path);
  if (gateReportsMatch && req.method === 'GET') {
    const user = ctx.getUser();
    const workId = decodeURIComponent(gateReportsMatch[1]);
    const chapterId = decodeURIComponent(gateReportsMatch[2]);
    if (!runner?.getWork(user.userId, workId)) throw new NotFound('作品不存在');
    json(res, 200, { ok: true, ...runner.listGateReports(user.userId, workId, chapterId) });
    return true;
  }

  const chapterRewriteMatch = /^\/api\/works\/([^/]+)\/chapters\/([^/]+)\/rewrite$/.exec(path);
  if (chapterRewriteMatch && req.method === 'POST') {
    const user = ctx.getUser();
    ctx.csrf();
    const workId = decodeURIComponent(chapterRewriteMatch[1]);
    const chapterId = decodeURIComponent(chapterRewriteMatch[2]);
    const result = await runner?.regenerateChapter(user.userId, workId, chapterId);
    json(res, 200, { ok: true, ...result });
    return true;
  }

  const chapterRunsMatch = /^\/api\/works\/([^/]+)\/chapters\/([^/]+)\/runs$/.exec(path);
  if (chapterRunsMatch && req.method === 'GET') {
    const user = ctx.getUser();
    const workId = decodeURIComponent(chapterRunsMatch[1]);
    const chapterId = decodeURIComponent(chapterRunsMatch[2]);
    json(res, 200, { ok: true, runs: runner?.listChapterRuns(user.userId, workId, chapterId) ?? [] });
    return true;
  }

  const contextSourcesMatch = /^\/api\/works\/([^/]+)\/chapters\/([^/]+)\/context$/.exec(path);
  if (contextSourcesMatch && req.method === 'GET') {
    const user = ctx.getUser();
    const workId = decodeURIComponent(contextSourcesMatch[1]);
    const chapterId = decodeURIComponent(contextSourcesMatch[2]);
    if (!runner?.getWork(user.userId, workId)) throw new NotFound('作品不存在');
    json(res, 200, { ok: true, context: runner.getChapterContextSources(user.userId, workId, chapterId) });
    return true;
  }

  const impactMatch = /^\/api\/works\/([^/]+)\/chapters\/([^/]+)\/impact$/.exec(path);
  if (impactMatch && req.method === 'GET') {
    const user = ctx.getUser();
    const workId = decodeURIComponent(impactMatch[1]);
    const chapterId = decodeURIComponent(impactMatch[2]);
    if (!runner?.getWork(user.userId, workId)) throw new NotFound('作品不存在');
    json(res, 200, { ok: true, ...(await runner!.analyzeChapterImpact(user.userId, workId, chapterId)) });
    return true;
  }

  return false;
}
