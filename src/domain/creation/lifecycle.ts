import { and, desc, eq } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { newId } from '@/db/ids';
import {
  changeProposals,
  chapterBlueprints,
  chapters,
  creationPlans,
  storyPromises,
  volumes,
  works,
  workflowInstances,
} from '@/db/schema';

export const CREATION_STAGES = [
  'idea',
  'story_design',
  'book_route',
  'opening_prep',
  'opening_trial',
  'serialization',
  'volume_review',
  'finale',
  'completed',
] as const;

export type CreationStage = (typeof CREATION_STAGES)[number];

export const STORY_PROMISE_KINDS = [
  'mainline',
  'ending',
  'character_arc',
  'mystery',
  'foreshadow',
  'open_ending',
] as const;

export type StoryPromiseStatus = 'open' | 'fulfilled' | 'open_ended' | 'dropped';

export type StoryPromiseInput = {
  kind: (typeof STORY_PROMISE_KINDS)[number];
  title: string;
  description: string;
  targetChapter?: number;
  evidence?: unknown;
};

export type LifecycleView = {
  workId: string;
  stage: CreationStage;
  status: string;
  blockers: string[];
  nextAction: string | null;
  plans: {
    stage: string;
    version: number;
    status: string;
    payload: unknown;
    evidence: unknown;
    createdAt: number;
    adoptedAt: number | null;
  }[];
  promises: {
    id: string;
    kind: string;
    title: string;
    description: string;
    targetChapter: number | null;
    status: string;
    evidence: unknown;
  }[];
};

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function nextActionFor(stage: CreationStage): string {
  const actions: Record<CreationStage, string> = {
    idea: '补全题材、读者体验、核心冲突和终局承诺',
    story_design: '确认主角欲望与缺陷、对抗力量和终局条件',
    book_route: '确认主线、人物弧线、分卷职责和阶段转折',
    opening_prep: '生成首卷设计与前五章可执行章纲',
    opening_trial: '完成前三章并提交开篇评审',
    serialization: '按五章滚动规划逐章写作',
    volume_review: '复盘本卷兑现并规划下一卷',
    finale: '核对收束清单并完成结局',
    completed: '归档完本版本；修订或番外需显式开启',
  };
  return actions[stage];
}

export async function ensureLifecycle(db: AppDb, workId: string): Promise<LifecycleView> {
  const rows = await db
    .select()
    .from(workflowInstances)
    .where(eq(workflowInstances.workId, workId))
    .limit(1);
  if (!rows[0]) {
    await db.insert(workflowInstances).values({
      id: newId('wf'),
      workId,
      stage: 'idea',
      status: 'active',
      blockersJson: '[]',
      nextAction: nextActionFor('idea'),
      updatedAt: Date.now(),
    });
  }
  return getLifecycle(db, workId);
}

export async function getLifecycle(db: AppDb, workId: string): Promise<LifecycleView> {
  await ensureLifecycleRow(db, workId);
  const [workflow] = await db
    .select()
    .from(workflowInstances)
    .where(eq(workflowInstances.workId, workId))
    .limit(1);
  const plans = await db
    .select()
    .from(creationPlans)
    .where(eq(creationPlans.workId, workId))
    .orderBy(desc(creationPlans.createdAt));
  const promises = await db
    .select()
    .from(storyPromises)
    .where(eq(storyPromises.workId, workId))
    .orderBy(storyPromises.createdAt);
  return {
    workId,
    stage: workflow.stage as CreationStage,
    status: workflow.status,
    blockers: parseJson<string[]>(workflow.blockersJson, []),
    nextAction: workflow.nextAction,
    plans: plans.map((row) => ({
      stage: row.stage,
      version: row.version,
      status: row.status,
      payload: parseJson<unknown>(row.payloadJson, {}),
      evidence: parseJson<unknown>(row.evidenceJson, []),
      createdAt: row.createdAt,
      adoptedAt: row.adoptedAt,
    })),
    promises: promises.map((row) => ({
      id: row.id,
      kind: row.kind,
      title: row.title,
      description: row.description,
      targetChapter: row.targetChapter,
      status: row.status,
      evidence: parseJson<unknown>(row.evidenceJson, []),
    })),
  };
}

async function ensureLifecycleRow(db: AppDb, workId: string): Promise<void> {
  const rows = await db
    .select({ id: workflowInstances.id })
    .from(workflowInstances)
    .where(eq(workflowInstances.workId, workId))
    .limit(1);
  if (rows[0]) return;
  await db.insert(workflowInstances).values({
    id: newId('wf'),
    workId,
    stage: 'idea',
    status: 'active',
    blockersJson: '[]',
    nextAction: nextActionFor('idea'),
    updatedAt: Date.now(),
  });
}

export function isCreationStage(value: unknown): value is CreationStage {
  return typeof value === 'string' && (CREATION_STAGES as readonly string[]).includes(value);
}

export async function savePlanCandidate(
  db: AppDb,
  input: {
    workId: string;
    stage: CreationStage;
    payload: unknown;
    evidence?: unknown;
    baseVersion?: number;
  }
): Promise<{ id: string; version: number }> {
  const latest = await db
    .select({ version: creationPlans.version })
    .from(creationPlans)
    .where(and(eq(creationPlans.workId, input.workId), eq(creationPlans.stage, input.stage)))
    .orderBy(desc(creationPlans.version))
    .limit(1);
  const version = (latest[0]?.version ?? 0) + 1;
  const id = newId('plan');
  await db.insert(creationPlans).values({
    id,
    workId: input.workId,
    stage: input.stage,
    version,
    status: 'candidate',
    payloadJson: JSON.stringify(input.payload ?? {}),
    evidenceJson: JSON.stringify(input.evidence ?? []),
    baseVersion: input.baseVersion ?? latest[0]?.version ?? 0,
    createdAt: Date.now(),
  });
  return { id, version };
}

export async function adoptPlan(db: AppDb, planId: string): Promise<{
  planId: string;
  workId: string;
  stage: CreationStage;
  adoptedPromises: number;
  materializedChapters: { created: number; blueprints: number; volumeId: string | null };
}> {
  const rows = await db.select().from(creationPlans).where(eq(creationPlans.id, planId)).limit(1);
  const plan = rows[0];
  if (!plan) throw new Error('创作计划候选不存在');
  if (plan.status === 'adopted') {
    return {
      planId,
      workId: plan.workId,
      stage: plan.stage as CreationStage,
      adoptedPromises: 0,
      materializedChapters: { created: 0, blueprints: 0, volumeId: null },
    };
  }
  if (plan.status !== 'candidate') throw new Error('该创作计划候选已失效');
  const current = await db
    .select({ version: creationPlans.version })
    .from(creationPlans)
    .where(
      and(
        eq(creationPlans.workId, plan.workId),
        eq(creationPlans.stage, plan.stage),
        eq(creationPlans.status, 'adopted')
      )
    )
    .orderBy(desc(creationPlans.version))
    .limit(1);
  const currentVersion = current[0]?.version ?? 0;
  if (plan.baseVersion !== null && plan.baseVersion !== undefined && plan.baseVersion !== currentVersion) {
    await db
      .update(creationPlans)
      .set({ status: 'expired' })
      .where(and(eq(creationPlans.id, plan.id), eq(creationPlans.status, 'candidate')));
    throw new Error('创作计划基于旧版本，已失效，请重新生成');
  }

  const now = Date.now();
  await db
    .update(creationPlans)
    .set({ status: 'superseded' })
    .where(
      and(
        eq(creationPlans.workId, plan.workId),
        eq(creationPlans.stage, plan.stage),
        eq(creationPlans.status, 'adopted')
      )
    );
  await db
    .update(creationPlans)
    .set({ status: 'adopted', adoptedAt: now })
    .where(and(eq(creationPlans.id, plan.id), eq(creationPlans.status, 'candidate')));

  const payload = parseJson<Record<string, unknown>>(plan.payloadJson, {});
  const promises = Array.isArray(payload.promises)
    ? (payload.promises as StoryPromiseInput[]).filter((item) => item && item.title && item.description)
    : [];
  for (const promise of promises) {
    await upsertPromise(db, plan.workId, promise);
  }
  const materialized = await materializePlanChapters(db, plan.workId, plan.stage as CreationStage, payload);

  const stage = plan.stage as CreationStage;
  await ensureLifecycleRow(db, plan.workId);
  await db
    .update(workflowInstances)
    .set({
      stage,
      status: 'active',
      blockersJson: '[]',
      nextAction: nextActionFor(stage),
      updatedAt: now,
    })
    .where(eq(workflowInstances.workId, plan.workId));
  return {
    planId,
    workId: plan.workId,
    stage,
    adoptedPromises: promises.length,
    materializedChapters: materialized,
  };
}

async function materializePlanChapters(
  db: AppDb,
  workId: string,
  stage: CreationStage,
  payload: Record<string, unknown>
): Promise<{ created: number; blueprints: number; volumeId: string | null }> {
  if (!['opening_prep', 'serialization', 'volume_review'].includes(stage)) {
    return { created: 0, blueprints: 0, volumeId: null };
  }
  const specs = Array.isArray(payload.chapters) ? payload.chapters : [];
  if (specs.length === 0) return { created: 0, blueprints: 0, volumeId: null };
  const [workRow] = await db
    .select({ targetWordsPerChapter: works.targetWordsPerChapter })
    .from(works)
    .where(eq(works.id, workId))
    .limit(1);
  const defaultTargetWords = workRow?.targetWordsPerChapter ?? 3000;
  const volumeSpec =
    payload.volume && typeof payload.volume === 'object'
      ? (payload.volume as Record<string, unknown>)
      : {};
  const requestedIdx = Math.max(1, Number(volumeSpec.idx) || 1);
  const allVolumes = await db
    .select()
    .from(volumes)
    .where(eq(volumes.workId, workId))
    .orderBy(volumes.idx);
  let volume = allVolumes.find((item) => item.idx === requestedIdx) ?? null;
  if (!volume) {
    const id = newId('vol');
    await db.insert(volumes).values({
      id,
      workId,
      idx: requestedIdx,
      title: String(volumeSpec.title ?? `第${requestedIdx}卷`),
      arcGoal: String(volumeSpec.goal ?? ''),
      summary: String(volumeSpec.conflict ?? ''),
      targetChapters: specs.length,
      state: 'active',
    });
    volume = {
      id,
      workId,
      idx: requestedIdx,
      title: String(volumeSpec.title ?? `第${requestedIdx}卷`),
      arcGoal: String(volumeSpec.goal ?? ''),
      summary: String(volumeSpec.conflict ?? ''),
      targetChapters: specs.length,
      state: 'active',
    };
  } else {
    await db
      .update(volumes)
      .set({
        title: String(volumeSpec.title ?? volume.title ?? `第${requestedIdx}卷`),
        arcGoal: String(volumeSpec.goal ?? volume.arcGoal ?? ''),
        summary: String(volumeSpec.conflict ?? volume.summary ?? ''),
        targetChapters: specs.length,
        state: 'active',
      })
      .where(eq(volumes.id, volume.id));
  }

  let created = 0;
  let blueprints = 0;
  const requestedStart = Number(payload.startChapterIdx) || 0;
  const firstSpecIdx = Number(
    specs[0] && typeof specs[0] === 'object'
      ? (specs[0] as Record<string, unknown>).idx
      : 0
  );
  const remapStart =
    requestedStart > 0 && firstSpecIdx > 0 && firstSpecIdx < requestedStart
      ? requestedStart
      : 0;
  for (let index = 0; index < specs.length; index += 1) {
    const raw = specs[index];
    if (!raw || typeof raw !== 'object') continue;
    const spec = raw as Record<string, unknown>;
    const idx = remapStart
      ? remapStart + index
      : Math.max(1, Number(spec.idx) || index + 1);
    const title = String(spec.title ?? `第${idx}章`).trim();
    const goal = String(spec.goal ?? '').trim();
    if (!goal) continue;
    const existing = await db
      .select({ id: chapters.id, status: chapters.status })
      .from(chapters)
      .where(and(eq(chapters.workId, workId), eq(chapters.idx, idx)))
      .limit(1);
    let chapterId = existing[0]?.id;
    if (!chapterId) {
      chapterId = newId('ch');
      await db.insert(chapters).values({
        id: chapterId,
        workId,
        volumeId: volume.id,
        idx,
        title,
        status: 'blueprint_ready',
      });
      created += 1;
    } else if (existing[0]!.status === 'canonical') {
      continue;
    } else {
      await db
        .update(chapters)
        .set({
          title: title || undefined,
          volumeId: volume.id,
          status: existing[0]!.status === 'planned' ? 'blueprint_ready' : existing[0]!.status,
        })
        .where(eq(chapters.id, chapterId));
    }
    const latestBlueprint = await db
      .select({ version: chapterBlueprints.version })
      .from(chapterBlueprints)
      .where(eq(chapterBlueprints.chapterId, chapterId))
      .orderBy(desc(chapterBlueprints.version))
      .limit(1);
    await db
      .update(chapterBlueprints)
      .set({ isActive: 0 })
      .where(eq(chapterBlueprints.chapterId, chapterId));
    const beats = Array.isArray(spec.beats)
      ? spec.beats.map((item, beatIndex) =>
          typeof item === 'string'
            ? { idx: beatIndex + 1, beat: item }
            : {
                idx: Number((item as Record<string, unknown>)?.idx) || beatIndex + 1,
                beat: String((item as Record<string, unknown>)?.beat ?? ''),
              }
        )
      : [];
    const mustAppear = Array.isArray(spec.mustAppear) ? spec.mustAppear.map(String) : [];
    await db.insert(chapterBlueprints).values({
      id: newId('bp'),
      chapterId,
      version: (latestBlueprint[0]?.version ?? 0) + 1,
      goal,
      sceneBeatsJson: JSON.stringify(beats),
      mustAppearJson: JSON.stringify([]),
      entitiesJson: JSON.stringify(mustAppear.map((name) => ({ name, kind: 'character', role: '必须出场' }))),
      povEntityId: spec.pov ? String(spec.pov) : null,
      forbiddenJson: JSON.stringify(Array.isArray(spec.forbidden) ? spec.forbidden.map(String) : []),
      targetWords: Number(spec.targetWords) || defaultTargetWords,
      createdAt: Date.now(),
      isActive: 1,
    });
    blueprints += 1;
  }
  return { created, blueprints, volumeId: volume.id };
}

export async function setLifecycleStage(
  db: AppDb,
  workId: string,
  stage: CreationStage,
  input: { status?: string; blockers?: string[]; nextAction?: string } = {}
): Promise<LifecycleView> {
  await ensureLifecycleRow(db, workId);
  await db
    .update(workflowInstances)
    .set({
      stage,
      status: input.status ?? 'active',
      blockersJson: JSON.stringify(input.blockers ?? []),
      nextAction: input.nextAction ?? nextActionFor(stage),
      updatedAt: Date.now(),
    })
    .where(eq(workflowInstances.workId, workId));
  return getLifecycle(db, workId);
}

export async function upsertPromise(
  db: AppDb,
  workId: string,
  input: StoryPromiseInput
): Promise<{ id: string }> {
  if (!input.title?.trim() || !input.description?.trim()) {
    throw new Error('剧情承诺必须有标题和说明');
  }
  const existing = await db
    .select({ id: storyPromises.id })
    .from(storyPromises)
    .where(and(eq(storyPromises.workId, workId), eq(storyPromises.title, input.title.trim())))
    .limit(1);
  const now = Date.now();
  if (existing[0]) {
    await db
      .update(storyPromises)
      .set({
        kind: input.kind,
        description: input.description.trim(),
        targetChapter: input.targetChapter ?? null,
        evidenceJson: JSON.stringify(input.evidence ?? []),
        updatedAt: now,
      })
      .where(eq(storyPromises.id, existing[0].id));
    return { id: existing[0].id };
  }
  const id = newId('promise');
  await db.insert(storyPromises).values({
    id,
    workId,
    kind: input.kind,
    title: input.title.trim(),
    description: input.description.trim(),
    targetChapter: input.targetChapter ?? null,
    status: 'open',
    evidenceJson: JSON.stringify(input.evidence ?? []),
    createdAt: now,
    updatedAt: now,
  });
  return { id };
}

export async function updatePromiseStatus(
  db: AppDb,
  input: {
    workId: string;
    promiseId: string;
    status: StoryPromiseStatus;
    evidence?: unknown;
  }
): Promise<void> {
  const evidence = Array.isArray(input.evidence) ? input.evidence.filter(Boolean) : [];
  if ((input.status === 'fulfilled' || input.status === 'open_ended') && evidence.length === 0) {
    throw new Error('承诺完成或开放结局必须提供正文证据');
  }
  const updated = await db
    .update(storyPromises)
    .set({
      status: input.status,
      evidenceJson: JSON.stringify(evidence),
      updatedAt: Date.now(),
    })
    .where(and(eq(storyPromises.workId, input.workId), eq(storyPromises.id, input.promiseId)));
  void updated;
}

export async function applyProposalEffect(
  db: AppDb,
  effect: Record<string, unknown>
): Promise<unknown> {
  const kind = String(effect.kind ?? '');
  if (kind === 'creation_plan') {
    return adoptPlan(db, String(effect.planId ?? ''));
  }
  if (kind === 'promise_status') {
    await updatePromiseStatus(db, {
      workId: String(effect.workId ?? ''),
      promiseId: String(effect.promiseId ?? ''),
      status: String(effect.status ?? 'open') as StoryPromiseStatus,
      evidence: effect.evidence,
    });
    return { ok: true };
  }
  if (kind === 'lifecycle_stage') {
    return setLifecycleStage(db, String(effect.workId ?? ''), effect.stage as CreationStage, {
      status: effect.status === undefined ? undefined : String(effect.status),
      blockers: Array.isArray(effect.blockers) ? effect.blockers.map(String) : undefined,
      nextAction: effect.nextAction === undefined ? undefined : String(effect.nextAction),
    });
  }
  if (kind === 'blueprint') {
    const chapterId = String(effect.chapterId ?? '');
    const rows = await db
      .select({ id: chapterBlueprints.id, version: chapterBlueprints.version })
      .from(chapterBlueprints)
      .where(eq(chapterBlueprints.chapterId, chapterId))
      .orderBy(desc(chapterBlueprints.version))
      .limit(1);
    await db
      .update(chapterBlueprints)
      .set({ isActive: 0 })
      .where(eq(chapterBlueprints.chapterId, chapterId));
    const nextVersion = (rows[0]?.version ?? 0) + 1;
    const goal = String(effect.goal ?? '').trim();
    if (!goal) throw new Error('蓝图候选缺少章节目标');
    await db.insert(chapterBlueprints).values({
      id: newId('bp'),
      chapterId,
      version: nextVersion,
      goal,
      sceneBeatsJson: JSON.stringify(effect.beats ?? []),
      mustAppearJson: JSON.stringify(effect.mustAppear ?? []),
      entitiesJson: JSON.stringify(effect.entities ?? []),
      povEntityId: effect.povEntityId ? String(effect.povEntityId) : null,
      forbiddenJson: JSON.stringify(effect.forbidden ?? []),
      targetWords: Number(effect.targetWords ?? 3000),
      createdAt: Date.now(),
      isActive: 1,
    });
    await db
      .update(chapters)
      .set({ status: 'blueprint_ready' })
      .where(and(eq(chapters.id, chapterId), eq(chapters.status, 'planned')));
    return { chapterId, version: nextVersion };
  }
  if (kind === 'external') {
    return { accepted: true, note: String(effect.note ?? '外部流程自行执行') };
  }
  throw new Error(`未知候选效果：${kind}`);
}

export async function listRecentProposals(db: AppDb, workId: string, limit = 50) {
  const rows = await db
    .select()
    .from(changeProposals)
    .where(eq(changeProposals.workId, workId))
    .orderBy(desc(changeProposals.createdAt))
    .limit(limit);
  return rows.map((row) => ({
    id: row.id,
    step: row.step,
    chapterId: row.chapterId,
    effect: parseJson<unknown>(row.payloadJson, {}),
    status: row.status,
    deadlineAt: row.deadlineAt,
    decisionSource: row.decisionSource,
    result: parseJson<unknown>(row.resultJson, null),
    createdAt: row.createdAt,
    decidedAt: row.decidedAt,
  }));
}
