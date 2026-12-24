import { and, desc, eq, isNull, lte } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { newId } from '@/db/ids';
import { changeProposals, decisionPolicies } from '@/db/schema';
import { applyProposalEffect } from './lifecycle';
import { hashText } from '@/lib/hash';

export const DECISION_STEPS = [
  'story_design',
  'book_route',
  'volume_design',
  'chapter_batch',
  'chapter_blueprint',
  'chapter_final',
  'fact_change',
  'completion',
] as const;

export type DecisionStep = (typeof DECISION_STEPS)[number];
export type DecisionMode = 'wait_accept' | 'wait_reject' | 'auto';

export const DEFAULT_DECISION_TIMEOUT_MS = 10 * 60 * 1000;

export type DecisionPolicy = {
  step: DecisionStep;
  mode: DecisionMode;
  timeoutMs: number;
};

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function isDecisionStep(value: unknown): value is DecisionStep {
  return typeof value === 'string' && (DECISION_STEPS as readonly string[]).includes(value);
}

function isDecisionMode(value: unknown): value is DecisionMode {
  return value === 'wait_accept' || value === 'wait_reject' || value === 'auto';
}

export async function listDecisionPolicies(db: AppDb, workId: string): Promise<DecisionPolicy[]> {
  const rows = await db
    .select()
    .from(decisionPolicies)
    .where(eq(decisionPolicies.workId, workId));
  const byStep = new Map(rows.map((row) => [row.step, row]));
  return DECISION_STEPS.map((step) => {
    const row = byStep.get(step);
    return {
      step,
      mode: isDecisionMode(row?.mode) ? row!.mode as DecisionMode : 'auto',
      timeoutMs: row?.timeoutMs ?? DEFAULT_DECISION_TIMEOUT_MS,
    };
  });
}

export async function saveDecisionPolicy(
  db: AppDb,
  workId: string,
  input: { step: DecisionStep; mode: DecisionMode; timeoutMs?: number }
): Promise<DecisionPolicy> {
  if (!isDecisionStep(input.step)) throw new Error('未知确认步骤');
  if (!isDecisionMode(input.mode)) throw new Error('未知采用策略');
  const timeoutMs = Math.max(30_000, Math.min(24 * 60 * 60 * 1000, Math.round(input.timeoutMs ?? DEFAULT_DECISION_TIMEOUT_MS)));
  await db
    .insert(decisionPolicies)
    .values({
      workId,
      step: input.step,
      mode: input.mode,
      timeoutMs,
      updatedAt: Date.now(),
    })
    .onConflictDoUpdate({
      target: [decisionPolicies.workId, decisionPolicies.step],
      set: { mode: input.mode, timeoutMs, updatedAt: Date.now() },
    });
  return { step: input.step, mode: input.mode, timeoutMs };
}

export async function resolveDecisionPolicy(
  db: AppDb,
  workId: string,
  step: DecisionStep
): Promise<DecisionPolicy> {
  const rows = await db
    .select()
    .from(decisionPolicies)
    .where(and(eq(decisionPolicies.workId, workId), eq(decisionPolicies.step, step)))
    .limit(1);
  return {
    step,
    mode: isDecisionMode(rows[0]?.mode) ? rows[0]!.mode as DecisionMode : 'auto',
    timeoutMs: rows[0]?.timeoutMs ?? DEFAULT_DECISION_TIMEOUT_MS,
  };
}

const locks = new Map<string, Promise<unknown>>();

function withProposalLock<T>(id: string, task: () => Promise<T>): Promise<T> {
  const previous = locks.get(id) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  locks.set(id, next);
  return next.finally(() => {
    if (locks.get(id) === next) locks.delete(id);
  });
}

export async function createProposal(
  db: AppDb,
  input: {
    workId: string;
    step: DecisionStep;
    effect: Record<string, unknown>;
    baseValue?: unknown;
    chapterId?: string | null;
    now?: number;
  }
): Promise<{
  id: string;
  status: string;
  mode: DecisionMode;
  timeoutMs: number;
  deadlineAt: number | null;
  result?: unknown;
}> {
  const policy = await resolveDecisionPolicy(db, input.workId, input.step);
  const now = input.now ?? Date.now();
  const id = newId('proposal');
  const baseHash = hashText(JSON.stringify(input.baseValue ?? null));
  if (policy.mode === 'auto') {
    await db.insert(changeProposals).values({
      id,
      workId: input.workId,
      step: input.step,
      chapterId: input.chapterId ?? null,
      payloadJson: JSON.stringify(input.effect),
      baseHash,
      status: 'accepted',
      deadlineAt: null,
      decisionSource: 'auto',
      resultJson: null,
      createdAt: now,
      decidedAt: now,
    });
    let status = 'accepted';
    let result: unknown = null;
    try {
      result = await applyProposalEffect(db, input.effect);
    } catch (error) {
      status = 'failed';
      result = { error: error instanceof Error ? error.message : String(error) };
    }
    await db
      .update(changeProposals)
      .set({ status, resultJson: JSON.stringify(result ?? null) })
      .where(eq(changeProposals.id, id));
    return { id, status, mode: policy.mode, timeoutMs: policy.timeoutMs, deadlineAt: null, result };
  }
  const deadlineAt = now + policy.timeoutMs;
  await db.insert(changeProposals).values({
    id,
    workId: input.workId,
    step: input.step,
    chapterId: input.chapterId ?? null,
    payloadJson: JSON.stringify(input.effect),
    baseHash,
    status: 'pending',
    deadlineAt,
    decisionSource: null,
    resultJson: null,
    createdAt: now,
    decidedAt: null,
  });
  return { id, status: 'pending', mode: policy.mode, timeoutMs: policy.timeoutMs, deadlineAt };
}

export async function decideProposal(
  db: AppDb,
  input: {
    workId: string;
    proposalId: string;
    accept: boolean;
    source?: 'user' | 'timeout';
    now?: number;
  }
): Promise<{ status: string; result?: unknown }> {
  return withProposalLock(input.proposalId, async () => {
    const rows = await db
      .select()
      .from(changeProposals)
      .where(
        and(
          eq(changeProposals.workId, input.workId),
          eq(changeProposals.id, input.proposalId)
        )
      )
      .limit(1);
    const proposal = rows[0];
    if (!proposal) throw new Error('候选变更不存在');
    if (proposal.status !== 'pending') {
      return {
        status: proposal.status,
        result: parseJson<unknown>(proposal.resultJson, null),
      };
    }
    const now = input.now ?? Date.now();
    let result: unknown = null;
    let status = input.accept ? 'accepted' : 'rejected';
    if (input.accept) {
      try {
        result = await applyProposalEffect(
          db,
          parseJson<Record<string, unknown>>(proposal.payloadJson, {})
        );
      } catch (error) {
        status = 'failed';
        result = { error: error instanceof Error ? error.message : String(error) };
      }
    }
    await db
      .update(changeProposals)
      .set({
        status,
        decisionSource: input.source ?? 'user',
        resultJson: JSON.stringify(result ?? null),
        decidedAt: now,
      })
      .where(and(eq(changeProposals.id, proposal.id), eq(changeProposals.status, 'pending')));
    return { status, result };
  });
}

export async function processExpiredProposals(
  db: AppDb,
  now = Date.now(),
  workId?: string
): Promise<{ processed: number }> {
  const conditions = [
    eq(changeProposals.status, 'pending'),
    lte(changeProposals.deadlineAt, now),
  ];
  if (workId) conditions.push(eq(changeProposals.workId, workId));
  const rows = await db
    .select({
      id: changeProposals.id,
      workId: changeProposals.workId,
      step: changeProposals.step,
    })
    .from(changeProposals)
    .where(and(...conditions))
    .orderBy(desc(changeProposals.deadlineAt))
    .limit(20);
  let processed = 0;
  for (const row of rows) {
    const policy = await resolveDecisionPolicy(db, row.workId, row.step as DecisionStep);
    if (policy.mode === 'auto') continue;
    await decideProposal(db, {
      workId: row.workId,
      proposalId: row.id,
      accept: policy.mode === 'wait_accept',
      source: 'timeout',
      now,
    });
    processed += 1;
  }
  return { processed };
}

export async function getProposal(db: AppDb, workId: string, proposalId: string) {
  const rows = await db
    .select()
    .from(changeProposals)
    .where(and(eq(changeProposals.workId, workId), eq(changeProposals.id, proposalId)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    workId: row.workId,
    step: row.step,
    chapterId: row.chapterId,
    effect: parseJson<unknown>(row.payloadJson, {}),
    status: row.status,
    deadlineAt: row.deadlineAt,
    decisionSource: row.decisionSource,
    result: parseJson<unknown>(row.resultJson, null),
    createdAt: row.createdAt,
    decidedAt: row.decidedAt,
  };
}

export async function pendingProposalCount(db: AppDb, workId: string): Promise<number> {
  const rows = await db
    .select({ id: changeProposals.id })
    .from(changeProposals)
    .where(
      and(
        eq(changeProposals.workId, workId),
        eq(changeProposals.status, 'pending'),
        isNull(changeProposals.decidedAt)
      )
    );
  return rows.length;
}

export async function waitForProposalDecision(
  db: AppDb,
  input: {
    workId: string;
    proposalId: string;
    signal?: AbortSignal;
    pollMs?: number;
    now?: () => number;
  }
): Promise<{ accepted: boolean; status: string; result?: unknown }> {
  const pollMs = Math.max(100, input.pollMs ?? 750);
  const now = input.now ?? Date.now;
  while (!input.signal?.aborted) {
    const proposal = await getProposal(db, input.workId, input.proposalId);
    if (!proposal) throw new Error('候选变更不存在');
    if (proposal.status !== 'pending') {
      return {
        accepted: proposal.status === 'accepted',
        status: proposal.status,
        result: proposal.result,
      };
    }
    if (proposal.deadlineAt !== null && now() >= proposal.deadlineAt) {
      const policy = await resolveDecisionPolicy(db, input.workId, proposal.step as DecisionStep);
      await decideProposal(db, {
        workId: input.workId,
        proposalId: input.proposalId,
        accept: policy.mode === 'wait_accept',
        source: 'timeout',
        now: now(),
      });
      continue;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return { accepted: false, status: 'cancelled' };
}
