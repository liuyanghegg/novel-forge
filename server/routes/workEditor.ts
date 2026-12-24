// 作品编辑路由：详情/设置/正文保存/修订/蓝图/局部改稿/资料库/助手对话(SSE)/建书/文风。
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { JobRunner } from '../jobs';
import type { ProviderSession } from '@/agent/runtime/session';
import { generateLocalCandidate, buildCandidateDocument, type LocalEditAction } from '@/domain/services/localEdit';
import { completeWorkDraftWithSession, chatWorkDraftWithSession, extractWorkStyleWithSession } from '@/domain/workDraftSession';
import { BadRequest, NotFound } from '../errors';
import { json, readJson } from '../httpKit';

type SessionLike = { userId: string; username: string; role: string };

export type WorkEditorCtx = {
  req: IncomingMessage;
  res: ServerResponse;
  path: string;
  runner?: JobRunner | null;
  getUser: () => SessionLike;
  csrf: () => void;
  getSession: (userId: string) => ProviderSession | null;
};

export async function handleWorkEditorRoutes(ctx: WorkEditorCtx): Promise<boolean> {
  const { req, res, path, runner } = ctx;

  const workMatch = /^\/api\/works\/([^/]+)$/.exec(path);
  if (workMatch) {
    const user = ctx.getUser();
    const workId = decodeURIComponent(workMatch[1]);
    if (req.method === 'GET') {
      const work = runner?.getWork(user.userId, workId);
      if (!work) throw new NotFound('作品不存在');
      json(res, 200, { ok: true, work });
      return true;
    }
    if (req.method === 'PATCH') {
      ctx.csrf();
      const body = await readJson(req);
      const work = await runner?.updateWork(user.userId, workId, {
        name: body.name === undefined ? undefined : String(body.name),
        genre: body.genre === undefined ? undefined : (body.genre ? String(body.genre) : null),
        premise: body.premise === undefined ? undefined : (body.premise ? String(body.premise) : null),
        model: body.model === undefined ? undefined : String(body.model),
        targetWords: body.targetWords === undefined ? undefined : Number(body.targetWords),
        planChapters: body.planChapters === undefined ? undefined : Number(body.planChapters),
        protagonist: body.protagonist === undefined ? undefined : (body.protagonist ? String(body.protagonist) : null),
        inspiration: body.inspiration === undefined ? undefined : (body.inspiration ? String(body.inspiration) : null),
        narrativePerson: body.narrativePerson === undefined ? undefined : String(body.narrativePerson),
        narrativeVoice: body.narrativeVoice === undefined ? undefined : String(body.narrativeVoice),
        hardRules: Array.isArray(body.hardRules) ? body.hardRules.map(String) : undefined,
        locks: Array.isArray(body.locks) ? body.locks.map(String) : undefined,
        styleSample: body.styleSample === undefined ? undefined : (body.styleSample ? String(body.styleSample) : null),
        styleJson: body.styleJson,
      });
      json(res, 200, { ok: true, work });
      return true;
    }
    if (req.method === 'DELETE') {
      ctx.csrf();
      runner?.deleteWork(user.userId, workId);
      json(res, 200, { ok: true });
      return true;
    }
  }

  const settingsMatch = /^\/api\/works\/([^/]+)\/settings$/.exec(path);
  if (settingsMatch && req.method === 'GET') {
    const user = ctx.getUser();
    const workId = decodeURIComponent(settingsMatch[1]);
    const settings = await runner?.getWorkSettings(user.userId, workId);
    if (!settings) throw new NotFound('作品不存在');
    json(res, 200, { ok: true, ...settings });
    return true;
  }
  if (settingsMatch && req.method === 'PUT') {
    const user = ctx.getUser();
    ctx.csrf();
    const workId = decodeURIComponent(settingsMatch[1]);
    const body = await readJson(req);
    const stageNotes =
      body.stageNotes && typeof body.stageNotes === 'object' && !Array.isArray(body.stageNotes)
        ? body.stageNotes as Record<string, string>
        : {};
    const saved = await runner?.saveWorkStageNotes(user.userId, workId, stageNotes);
    if (!saved) throw new NotFound('作品不存在');
    json(res, 200, { ok: true, stageNotes: saved });
    return true;
  }

  const chapterContentMatch = /^\/api\/works\/([^/]+)\/chapters\/([^/]+)\/content$/.exec(path);
  if (chapterContentMatch && req.method === 'PUT') {
    const user = ctx.getUser();
    ctx.csrf();
    const workId = decodeURIComponent(chapterContentMatch[1]);
    const chapterId = decodeURIComponent(chapterContentMatch[2]);
    const body = await readJson(req);
    const source = body.source === 'ai-candidate' ? 'ai-candidate' : 'manual-edit';
    const result = await runner?.saveChapterContent(
      user.userId, workId, chapterId, String(body.content ?? ''), source,
      body.baseContent === undefined ? undefined : String(body.baseContent)
    );
    json(res, 200, { ok: true, ...result });
    return true;
  }

  const chapterRevisionsMatch = /^\/api\/works\/([^/]+)\/chapters\/([^/]+)\/revisions$/.exec(path);
  if (chapterRevisionsMatch && req.method === 'GET') {
    const user = ctx.getUser();
    const workId = decodeURIComponent(chapterRevisionsMatch[1]);
    const chapterId = decodeURIComponent(chapterRevisionsMatch[2]);
    json(res, 200, { ok: true, revisions: runner?.listChapterRevisions(user.userId, workId, chapterId) ?? [] });
    return true;
  }

  const revisionContentMatch = /^\/api\/works\/([^/]+)\/chapters\/([^/]+)\/revisions\/([^/]+)$/.exec(path);
  if (revisionContentMatch && req.method === 'GET') {
    const user = ctx.getUser();
    const workId = decodeURIComponent(revisionContentMatch[1]);
    const chapterId = decodeURIComponent(revisionContentMatch[2]);
    const revisionId = decodeURIComponent(revisionContentMatch[3]);
    const content = runner?.getChapterRevisionContent(user.userId, workId, chapterId, revisionId);
    if (content === null || content === undefined) throw new NotFound('版本不存在');
    json(res, 200, { ok: true, content });
    return true;
  }

  const blueprintMatch = /^\/api\/works\/([^/]+)\/chapters\/([^/]+)\/blueprint$/.exec(path);
  if (blueprintMatch) {
    const user = ctx.getUser();
    const workId = decodeURIComponent(blueprintMatch[1]);
    const chapterId = decodeURIComponent(blueprintMatch[2]);
    if (req.method === 'GET') {
      json(res, 200, { ok: true, blueprint: await runner?.getChapterBlueprint(user.userId, workId, chapterId) });
      return true;
    }
    if (req.method === 'PUT') {
      ctx.csrf();
      const body = await readJson(req);
      const entities = Array.isArray(body.entities) ? body.entities : [];
      const version = await runner?.saveChapterBlueprint(user.userId, workId, chapterId, {
        goal: String(body.goal ?? ''),
        beats: Array.isArray(body.beats) ? body.beats.map(String) : [],
        entities: entities.map((entity: Record<string, unknown>) => ({
          name: String(entity.name ?? ''),
          kind: String(entity.kind ?? 'character'),
          role: String(entity.role ?? ''),
          change: String(entity.change ?? ''),
        })),
        targetWords: body.targetWords === undefined ? undefined : Number(body.targetWords),
        baseVersion: body.baseVersion === undefined ? undefined : Number(body.baseVersion),
      });
      json(res, 200, { ok: true, version });
      return true;
    }
  }

  const localEditMatch = /^\/api\/works\/([^/]+)\/chapters\/([^/]+)\/local-edit$/.exec(path);
  if (localEditMatch && req.method === 'POST') {
    const user = ctx.getUser();
    ctx.csrf();
    const session = ctx.getSession(user.userId);
    if (!session) throw new BadRequest('还没有配置模型：请先在「模型设置」填入你的端点与 Key');
    const workId = decodeURIComponent(localEditMatch[1]);
    const chapterId = decodeURIComponent(localEditMatch[2]);
    const body = await readJson(req);
    const original = String(body.original ?? '');
    const start = Number(body.selectionStart);
    const end = Number(body.selectionEnd);
    const action = (body.action ?? 'rewrite') as LocalEditAction;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > original.length) {
      throw new BadRequest('选区无效');
    }
    if (!runner?.getWork(user.userId, workId)) throw new NotFound('作品不存在');
    const candidate = await generateLocalCandidate({
      session,
      original,
      selectionStart: start,
      selectionEnd: end,
      action,
      instruction: body.instruction ? String(body.instruction) : undefined,
    });
    void chapterId;
    json(res, 200, { ok: true, candidate, fullText: buildCandidateDocument({ original, start, end, action, candidate }) });
    return true;
  }

  const libraryMatch = /^\/api\/works\/([^/]+)\/library$/.exec(path);
  if (libraryMatch && req.method === 'GET') {
    const user = ctx.getUser();
    const workId = decodeURIComponent(libraryMatch[1]);
    if (!runner?.getWork(user.userId, workId)) throw new NotFound('作品不存在');
    json(res, 200, { ok: true, entries: (await runner?.listLibrary(user.userId, workId)) ?? [] });
    return true;
  }

  const chatMatch = /^\/api\/works\/([^/]+)\/chat$/.exec(path);
  if (chatMatch) {
    const user = ctx.getUser();
    const workId = decodeURIComponent(chatMatch[1]);
    if (!runner?.getWork(user.userId, workId)) throw new NotFound('作品不存在');
    if (req.method === 'GET') {
      json(res, 200, { ok: true, messages: (await runner?.listChatHistory(user.userId, workId)) ?? [] });
      return true;
    }
    if (req.method === 'POST') {
      ctx.csrf();
      const body = await readJson(req);
      const text = String(body.text ?? '').trim();
      if (!text) throw new BadRequest('消息不能为空');
      const stream = body.stream === true || String(req.headers.accept ?? '').includes('text/event-stream');
      if (!stream) {
        json(res, 200, { ok: true, ...(await runner?.runAssistantTurn(user.userId, workId, text)) });
        return true;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      let heartbeat: NodeJS.Timeout | null = null;
      let closed = false;
      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (heartbeat) clearInterval(heartbeat);
        try {
          res.write('data: {"type":"end"}\n\n');
          res.end();
        } catch {
          /* 客户端已断开 */
        }
      };
      res.on('close', () => {
        if (heartbeat) clearInterval(heartbeat);
        closed = true;
      });
      heartbeat = setInterval(() => {
        if (!closed) {
          try {
            res.write(': keep-alive\n\n');
          } catch {
            /* 忽略 */
          }
        }
      }, 15000);
      const send = (event: Record<string, unknown>) => {
        if (closed) return;
        try {
          res.write(`data: ${JSON.stringify(event)}\n\n`);
        } catch {
          closed = true;
        }
      };
      try {
        const result = await runner?.runAssistantTurn(user.userId, workId, text, {
          onEvent: (event) => send(event as Record<string, unknown>),
        });
        if (result) send({ type: 'result', tools: result.tools, impact: result.impact });
        cleanup();
      } catch (error) {
        send({ type: 'error', message: error instanceof Error ? error.message : String(error) });
        cleanup();
      }
      return true;
    }
  }

  if (path === '/api/works/draft' && req.method === 'POST') {
    const user = ctx.getUser();
    ctx.csrf();
    const session = ctx.getSession(user.userId);
    if (!session) throw new BadRequest('还没有配置模型：请先在「模型设置」填入你的端点与 Key');
    const body = await readJson(req);
    const draft = await completeWorkDraftWithSession(session, {
      title: body.title ? String(body.title) : undefined,
      genre: body.genre ? String(body.genre) : undefined,
      inspiration: body.inspiration ? String(body.inspiration) : undefined,
      protagonist: body.protagonist ? String(body.protagonist) : undefined,
      premise: body.premise ? String(body.premise) : undefined,
      planChapters: body.planChapters ? Number(body.planChapters) : undefined,
      targetWords: body.targetWords ? Number(body.targetWords) : undefined,
      narrativePerson: body.narrativePerson === 'first' ? 'first' : body.narrativePerson === 'third' ? 'third' : undefined,
      narrativeVoice: body.narrativeVoice === 'omniscient' ? 'omniscient' : body.narrativeVoice === 'limited' ? 'limited' : undefined,
      entityCounts: body.entityCounts && typeof body.entityCounts === 'object'
        ? (body.entityCounts as Partial<import('@/domain/workDraftSchema').EntityCounts>)
        : undefined,
    });
    json(res, 200, { ok: true, draft });
    return true;
  }
  if (path === '/api/works/draft-chat' && req.method === 'POST') {
    const user = ctx.getUser();
    ctx.csrf();
    const session = ctx.getSession(user.userId);
    if (!session) throw new BadRequest('还没有配置模型：请先在「模型设置」填入你的端点与 Key');
    const body = await readJson(req);
    const history = Array.isArray(body.history) ? body.history : [];
    const result = await chatWorkDraftWithSession(session, history as { role: 'user' | 'assistant'; content: string }[], {
      ...(body.current && typeof body.current === 'object' ? body.current : {}),
    });
    json(res, 200, { ok: true, ...result });
    return true;
  }
  if (path === '/api/works/style' && req.method === 'POST') {
    const user = ctx.getUser();
    ctx.csrf();
    const session = ctx.getSession(user.userId);
    if (!session) throw new BadRequest('还没有配置模型：请先在「模型设置」填入你的端点与 Key');
    const body = await readJson(req);
    const style = await extractWorkStyleWithSession(session, String(body.sample ?? ''));
    json(res, 200, { ok: true, style });
    return true;
  }

  return false;
}
