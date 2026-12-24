// 作品核心路由：列表/创建/章节/验收/漂移/交稿/导出/实体/事实/维度/检查点。
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { JobRunner } from '../jobs';
import { BadRequest, NotFound } from '../errors';
import { json, readJson } from '../httpKit';

type SessionLike = { userId: string; username: string; role: string };

export type WorksRouteCtx = {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  path: string;
  runner?: JobRunner | null;
  getUser: () => SessionLike;
  csrf: () => void;
};

export async function handleWorksRoutes(ctx: WorksRouteCtx): Promise<boolean> {
  const { req, res, url, path, runner } = ctx;

  if (path === '/api/works/trash' && req.method === 'GET') {
    const user = ctx.getUser();
    json(res, 200, { ok: true, works: runner?.listTrashedWorks(user.userId) ?? [] });
    return true;
  }

  const restoreM = /^\/api\/works\/([^/]+)\/restore$/.exec(path);
  if (restoreM && req.method === 'POST') {
    const user = ctx.getUser();
    ctx.csrf();
    runner?.restoreWork(user.userId, decodeURIComponent(restoreM[1]));
    json(res, 200, { ok: true });
    return true;
  }

  const purgeM = /^\/api\/works\/([^/]+)\/purge$/.exec(path);
  if (purgeM && req.method === 'DELETE') {
    const user = ctx.getUser();
    ctx.csrf();
    runner?.purgeWork(user.userId, decodeURIComponent(purgeM[1]));
    json(res, 200, { ok: true });
    return true;
  }

  if (path === '/api/works' && req.method === 'GET') {
    const user = ctx.getUser();
    json(res, 200, { ok: true, works: runner?.listWorks(user.userId) ?? [] });
    return true;
  }

  if (path === '/api/works' && req.method === 'POST') {
    const user = ctx.getUser();
    ctx.csrf();
    const body = await readJson(req);
    const work = await runner?.createWork(user.userId, {
      name: String(body.name ?? ''),
      genre: body.genre ? String(body.genre) : null,
      premise: body.premise ? String(body.premise) : null,
      model: String(body.model ?? ''),
      targetWords: body.targetWords === undefined ? undefined : Number(body.targetWords),
      planChapters: body.planChapters === undefined ? undefined : Number(body.planChapters),
      protagonist: body.protagonist ? String(body.protagonist) : null,
      inspiration: body.inspiration ? String(body.inspiration) : null,
      narrativePerson: body.narrativePerson ? String(body.narrativePerson) : undefined,
      narrativeVoice: body.narrativeVoice ? String(body.narrativeVoice) : undefined,
      hardRules: Array.isArray(body.hardRules) ? body.hardRules.map(String) : undefined,
      styleSample: body.styleSample ? String(body.styleSample) : null,
      styleJson: body.styleJson ?? undefined,
      entityCounts: body.entityCounts && typeof body.entityCounts === 'object'
        ? (body.entityCounts as Record<string, number>)
        : undefined,
      entities: Array.isArray(body.entities)
        ? (body.entities as { name: string; kind: string; role?: string; summary?: string }[])
        : undefined,
    });
    json(res, 201, { ok: true, work });
    return true;
  }

  const workChaptersMatch = /^\/api\/works\/([^/]+)\/chapters$/.exec(path);
  if (workChaptersMatch && req.method === 'GET') {
    const user = ctx.getUser();
    const workId = decodeURIComponent(workChaptersMatch[1]);
    json(res, 200, { ok: true, chapters: runner?.listWorkChapters(user.userId, workId) ?? [] });
    return true;
  }

  const acceptanceMatch = /^\/api\/works\/([^/]+)\/acceptance$/.exec(path);
  if (acceptanceMatch && req.method === 'GET') {
    const user = ctx.getUser();
    const workId = decodeURIComponent(acceptanceMatch[1]);
    const expected = Number(url.searchParams.get('expected') ?? 0);
    const report = await runner?.getAcceptance(user.userId, workId, {
      expectedChapters: Number.isFinite(expected) && expected > 0 ? expected : undefined,
      minWords: Number(url.searchParams.get('minWords') ?? 0) || undefined,
    });
    if (!report) throw new NotFound('作品不存在');
    json(res, 200, { ok: true, report });
    return true;
  }

  const driftMatch = /^\/api\/works\/([^/]+)\/drift$/.exec(path);
  if (driftMatch && req.method === 'GET') {
    const user = ctx.getUser();
    const workId = decodeURIComponent(driftMatch[1]);
    const windowSize = Number(url.searchParams.get('window') ?? 10);
    const report = await runner?.getDriftReport(user.userId, workId, {
      windowSize: Number.isFinite(windowSize) && windowSize > 0 ? windowSize : 10,
    });
    if (!report) throw new NotFound('作品不存在');
    json(res, 200, { ok: true, report });
    return true;
  }

  const submissionMatch = /^\/api\/works\/([^/]+)\/submission-check$/.exec(path);
  if (submissionMatch && req.method === 'GET') {
    const user = ctx.getUser();
    const workId = decodeURIComponent(submissionMatch[1]);
    if (!runner?.getWork(user.userId, workId)) throw new NotFound('作品不存在');
    json(res, 200, { ok: true, ...runner!.analyzeSubmission(user.userId, workId) });
    return true;
  }

  const workExportMatch = /^\/api\/works\/([^/]+)\/export$/.exec(path);
  if (workExportMatch && req.method === 'GET') {
    const user = ctx.getUser();
    const workId = decodeURIComponent(workExportMatch[1]);
    if (!runner?.getWork(user.userId, workId)) throw new NotFound('作品不存在');
    const num = (key: string) => {
      const raw = url.searchParams.get(key);
      if (raw === null || raw === '') return undefined;
      const n = Number(raw);
      return Number.isFinite(n) ? n : undefined;
    };
    const result = runner!.exportWork(user.userId, workId, {
      format: url.searchParams.get('format') ?? 'md',
      fromIdx: num('fromIdx'),
      toIdx: num('toIdx'),
      onlyCanonical: url.searchParams.get('onlyCanonical') === '1',
      includeOutline: url.searchParams.get('includeOutline') === '1',
    });
    res.writeHead(200, {
      'Content-Type': result.mime,
      'Content-Disposition': `attachment; filename="${encodeURIComponent(result.filename)}"`,
      'Cache-Control': 'no-store',
    });
    res.end(result.content);
    return true;
  }

  const acceptanceMdMatch = /^\/api\/works\/([^/]+)\/acceptance\.md$/.exec(path);
  if (acceptanceMdMatch && req.method === 'GET') {
    const user = ctx.getUser();
    const workId = decodeURIComponent(acceptanceMdMatch[1]);
    const expected = Number(url.searchParams.get('expected') ?? 0);
    const markdown = await runner?.getAcceptanceMarkdown(user.userId, workId, {
      expectedChapters: Number.isFinite(expected) && expected > 0 ? expected : undefined,
      minWords: Number(url.searchParams.get('minWords') ?? 0) || undefined,
    });
    if (markdown === null || markdown === undefined) throw new NotFound('作品不存在');
    res.writeHead(200, {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename="${workId}-acceptance.md"`,
    });
    res.end(markdown);
    return true;
  }

  const entitiesMatch = /^\/api\/works\/([^/]+)\/entities$/.exec(path);
  if (entitiesMatch && req.method === 'GET') {
    const user = ctx.getUser();
    const workId = decodeURIComponent(entitiesMatch[1]);
    if (!runner?.getWork(user.userId, workId)) throw new NotFound('作品不存在');
    json(res, 200, { ok: true, entities: runner.listEntities(user.userId, workId) });
    return true;
  }

  const factsMatch = /^\/api\/works\/([^/]+)\/facts$/.exec(path);
  if (factsMatch && req.method === 'GET') {
    const user = ctx.getUser();
    const workId = decodeURIComponent(factsMatch[1]);
    if (!runner?.getWork(user.userId, workId)) throw new NotFound('作品不存在');
    json(res, 200, { ok: true, ...runner.listFacts(user.userId, workId) });
    return true;
  }

  const dimensionsMatch = /^\/api\/works\/([^/]+)\/dimensions$/.exec(path);
  if (dimensionsMatch && req.method === 'GET') {
    const user = ctx.getUser();
    const workId = decodeURIComponent(dimensionsMatch[1]);
    if (!runner?.getWork(user.userId, workId)) throw new NotFound('作品不存在');
    json(res, 200, { ok: true, dimensions: runner.listDimensions(user.userId, workId) });
    return true;
  }

  const checkpointsMatch = /^\/api\/works\/([^/]+)\/checkpoints$/.exec(path);
  if (checkpointsMatch && req.method === 'GET') {
    const user = ctx.getUser();
    const workId = decodeURIComponent(checkpointsMatch[1]);
    if (!runner?.getWork(user.userId, workId)) throw new NotFound('作品不存在');
    json(res, 200, { ok: true, checkpoints: runner.listCheckpoints(user.userId, workId) });
    return true;
  }

  const restoreMatch = /^\/api\/works\/([^/]+)\/checkpoints\/([^/]+)\/restore$/.exec(path);
  if (restoreMatch && req.method === 'POST') {
    const user = ctx.getUser();
    ctx.csrf();
    const workId = decodeURIComponent(restoreMatch[1]);
    const checkpointId = decodeURIComponent(restoreMatch[2]);
    const body = await readJson(req);
    if (body.confirm !== true) throw new BadRequest('回滚会覆盖当前章节与快照，请带 confirm: true 二次确认');
    json(res, 200, { ok: true, ...(await runner?.restoreCheckpoint(user.userId, workId, checkpointId)) });
    return true;
  }

  return false;
}
