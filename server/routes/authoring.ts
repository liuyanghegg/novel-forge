import type { IncomingMessage, ServerResponse } from 'node:http';
import type { JobRunner } from '../jobs';
import { BadRequest, NotFound } from '../errors';
import { json, readJson } from '../httpKit';
import {
  isCreationStage,
  type StoryPromiseInput,
  type StoryPromiseStatus,
} from '@/domain/creation/lifecycle';
import {
  isDecisionStep,
  type DecisionMode,
} from '@/domain/creation/proposals';
import {
  isReferenceDimension,
  type ReferenceDimension,
  type ReferenceRights,
} from '@/domain/references/analysis';

type SessionLike = { userId: string; username: string; role: string };

export type AuthoringRouteCtx = {
  req: IncomingMessage;
  res: ServerResponse;
  path: string;
  runner?: JobRunner | null;
  getUser: () => SessionLike;
  csrf: () => void;
};

function requireRunner(runner?: JobRunner | null): JobRunner {
  if (!runner) throw new BadRequest('作业服务未启动');
  return runner;
}

function workIdFrom(path: string, suffix: string): string | null {
  const escaped = suffix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`^/api/works/([^/]+)/${escaped}$`).exec(path);
  return match ? decodeURIComponent(match[1]) : null;
}

export async function handleAuthoringRoutes(ctx: AuthoringRouteCtx): Promise<boolean> {
  const { req, res, path, runner } = ctx;
  const user = ctx.getUser();

  const lifecycleWorkId = workIdFrom(path, 'lifecycle');
  if (lifecycleWorkId && req.method === 'GET') {
    json(res, 200, {
      ok: true,
      lifecycle: await requireRunner(runner).getCreationLifecycle(user.userId, lifecycleWorkId),
    });
    return true;
  }

  const lifecycleGenerateWorkId = workIdFrom(path, 'lifecycle/generate');
  if (lifecycleGenerateWorkId && req.method === 'POST') {
    ctx.csrf();
    const body = await readJson(req);
    if (!isCreationStage(body.stage)) throw new BadRequest('未知创作阶段');
    const result = await requireRunner(runner).generateCreationPlan(user.userId, lifecycleGenerateWorkId, {
      stage: body.stage,
      authorInput: body.authorInput === undefined ? undefined : String(body.authorInput),
      chapterIdx: body.chapterIdx === undefined ? undefined : Number(body.chapterIdx),
    });
    json(res, 201, { ok: true, ...result });
    return true;
  }

  const lifecycleStageWorkId = workIdFrom(path, 'lifecycle/stage');
  if (lifecycleStageWorkId && req.method === 'PATCH') {
    ctx.csrf();
    const body = await readJson(req);
    if (!isCreationStage(body.stage)) throw new BadRequest('未知创作阶段');
    const lifecycle = await requireRunner(runner).setCreationStage(
      user.userId,
      lifecycleStageWorkId,
      body.stage,
      {
        status: body.status === undefined ? undefined : String(body.status),
        blockers: Array.isArray(body.blockers) ? body.blockers.map(String) : undefined,
        nextAction: body.nextAction === undefined ? undefined : String(body.nextAction),
      }
    );
    json(res, 200, { ok: true, lifecycle });
    return true;
  }

  const proposalsWorkId = workIdFrom(path, 'proposals');
  if (proposalsWorkId && req.method === 'GET') {
    json(res, 200, {
      ok: true,
      proposals: await requireRunner(runner).listCreationProposals(user.userId, proposalsWorkId),
    });
    return true;
  }

  const proposalMatch = /^\/api\/works\/([^/]+)\/proposals\/([^/]+)$/.exec(path);
  if (proposalMatch && req.method === 'GET') {
    const proposal = await requireRunner(runner).getCreationProposal(
      user.userId,
      decodeURIComponent(proposalMatch[1]),
      decodeURIComponent(proposalMatch[2])
    );
    if (!proposal) throw new NotFound('候选变更不存在');
    json(res, 200, { ok: true, proposal });
    return true;
  }

  const decideMatch = /^\/api\/works\/([^/]+)\/proposals\/([^/]+)\/decide$/.exec(path);
  if (decideMatch && req.method === 'POST') {
    ctx.csrf();
    const body = await readJson(req);
    if (typeof body.accept !== 'boolean') throw new BadRequest('accept 必须是布尔值');
    const result = await requireRunner(runner).decideCreationProposal(
      user.userId,
      decodeURIComponent(decideMatch[1]),
      decodeURIComponent(decideMatch[2]),
      body.accept
    );
    json(res, 200, { ok: result.status === 'accepted', ...result });
    return true;
  }

  const policiesWorkId = workIdFrom(path, 'decision-policies');
  if (policiesWorkId && req.method === 'GET') {
    json(res, 200, {
      ok: true,
      policies: await requireRunner(runner).getDecisionPolicies(user.userId, policiesWorkId),
    });
    return true;
  }

  const policyMatch = /^\/api\/works\/([^/]+)\/decision-policies\/([^/]+)$/.exec(path);
  if (policyMatch && req.method === 'PUT') {
    ctx.csrf();
    const step = decodeURIComponent(policyMatch[2]);
    if (!isDecisionStep(step)) throw new BadRequest('未知确认步骤');
    const body = await readJson(req);
    const mode = String(body.mode ?? '') as DecisionMode;
    if (!['wait_accept', 'wait_reject', 'auto'].includes(mode)) throw new BadRequest('未知采用策略');
    const policy = await requireRunner(runner).saveDecisionPolicy(
      user.userId,
      decodeURIComponent(policyMatch[1]),
      {
        step,
        mode,
        timeoutMs: body.timeoutMs === undefined ? undefined : Number(body.timeoutMs),
      }
    );
    json(res, 200, { ok: true, policy });
    return true;
  }

  const referencesWorkId = workIdFrom(path, 'references');
  if (referencesWorkId && req.method === 'GET') {
    json(res, 200, {
      ok: true,
      sources: await requireRunner(runner).listReferences(user.userId, referencesWorkId),
    });
    return true;
  }
  if (referencesWorkId && req.method === 'POST') {
    ctx.csrf();
    const body = await readJson(req);
    const rights = String(body.rights ?? '') as ReferenceRights;
    if (!['owned', 'authorized', 'third_party'].includes(rights)) {
      throw new BadRequest('必须声明素材权属：owned / authorized / third_party');
    }
    const format = body.format === 'md' ? 'md' : 'txt';
    const dimensions = Array.isArray(body.dimensions)
      ? body.dimensions.map(String).filter(isReferenceDimension)
      : undefined;
    const result = await requireRunner(runner).importReference(user.userId, referencesWorkId, {
      title: String(body.title ?? ''),
      text: String(body.text ?? ''),
      rights,
      format,
      dimensions: dimensions as ReferenceDimension[] | undefined,
    });
    json(res, 201, { ok: true, ...result });
    return true;
  }

  const semanticWorkId = workIdFrom(path, 'semantic/rebuild');
  if (semanticWorkId && req.method === 'POST') {
    ctx.csrf();
    const result = await requireRunner(runner).rebuildSemanticIndex(user.userId, semanticWorkId);
    json(res, 200, { ok: true, ...result });
    return true;
  }

  const insightMatch = /^\/api\/works\/([^/]+)\/references\/insights\/([^/]+)$/.exec(path);
  if (insightMatch && req.method === 'PATCH') {
    ctx.csrf();
    const body = await readJson(req);
    const result = await requireRunner(runner).updateReferenceInsight(
      user.userId,
      decodeURIComponent(insightMatch[1]),
      decodeURIComponent(insightMatch[2]),
      {
        enabled: body.enabled === undefined ? undefined : Boolean(body.enabled),
        weight: body.weight === undefined ? undefined : Number(body.weight),
      }
    );
    json(res, 200, result);
    return true;
  }

  const completionWorkId = workIdFrom(path, 'completion');
  if (completionWorkId && req.method === 'GET') {
    json(res, 200, {
      ok: true,
      report: await requireRunner(runner).getCompletionReport(user.userId, completionWorkId),
    });
    return true;
  }

  const reviewWorkId = workIdFrom(path, 'reader-review');
  if (reviewWorkId && req.method === 'POST') {
    ctx.csrf();
    const body = await readJson(req);
    json(res, 201, {
      ok: true,
      ...(await requireRunner(runner).reviewReaderExperience(user.userId, reviewWorkId, {
        fromIdx: body.fromIdx === undefined ? undefined : Number(body.fromIdx),
        toIdx: body.toIdx === undefined ? undefined : Number(body.toIdx),
        authorFocus: body.authorFocus === undefined ? undefined : String(body.authorFocus),
      })),
    });
    return true;
  }

  const completionAdoptWorkId = workIdFrom(path, 'completion/adopt');
  if (completionAdoptWorkId && req.method === 'POST') {
    ctx.csrf();
    const body = await readJson(req);
    if (body.confirm !== true) throw new BadRequest('完本会冻结普通续写，请带 confirm: true');
    json(res, 200, {
      ok: true,
      ...(await requireRunner(runner).adoptCompletion(user.userId, completionAdoptWorkId)),
    });
    return true;
  }

  const promiseMatch = /^\/api\/works\/([^/]+)\/promises$/.exec(path);
  if (promiseMatch && req.method === 'POST') {
    ctx.csrf();
    const workId = decodeURIComponent(promiseMatch[1]);
    if (!runner?.getWork(user.userId, workId)) throw new NotFound('作品不存在');
    const body = await readJson(req);
    const input = body as Partial<StoryPromiseInput>;
    if (!input.kind || !input.title || !input.description) {
      throw new BadRequest('剧情承诺必须提供 kind、title、description');
    }
    const result = await runner.addStoryPromise(user.userId, workId, {
      kind: input.kind,
      title: String(input.title),
      description: String(input.description),
      targetChapter: input.targetChapter === undefined ? undefined : Number(input.targetChapter),
      evidence: input.evidence,
    });
    json(res, 201, { ok: true, ...result });
    return true;
  }

  const promiseUpdateMatch = /^\/api\/works\/([^/]+)\/promises\/([^/]+)$/.exec(path);
  if (promiseUpdateMatch && req.method === 'PATCH') {
    ctx.csrf();
    const body = await readJson(req);
    const status = String(body.status ?? '');
    if (!['open', 'fulfilled', 'open_ended', 'dropped'].includes(status)) {
      throw new BadRequest('未知剧情承诺状态');
    }
    const result = await requireRunner(runner).updateStoryPromise(
      user.userId,
      decodeURIComponent(promiseUpdateMatch[1]),
      decodeURIComponent(promiseUpdateMatch[2]),
      {
        status: status as StoryPromiseStatus,
        evidence: body.evidence,
      }
    );
    json(res, 200, result);
    return true;
  }

  return false;
}
