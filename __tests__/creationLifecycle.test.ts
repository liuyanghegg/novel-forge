import { describe, expect, it } from 'vitest';
import { chapterBlueprints, chapters, volumes, works } from '@/db/schema';
import {
  getLifecycle,
  savePlanCandidate,
  setLifecycleStage,
} from '@/domain/creation/lifecycle';
import {
  createProposal,
  decideProposal,
  listDecisionPolicies,
  processExpiredProposals,
  saveDecisionPolicy,
} from '@/domain/creation/proposals';
import { createTestDb } from './helpers/testDb';

async function setup() {
  const { db } = await createTestDb();
  const now = Date.now();
  await db.insert(works).values({
    id: 'w_life',
    title: '夜渡',
    createdAt: now,
    updatedAt: now,
  });
  return db;
}

describe('创作生命周期与采用策略', () => {
  it('默认从 idea 开始，采用计划候选后更新承诺与阶段', async () => {
    const db = await setup();
    const initial = await getLifecycle(db, 'w_life');
    expect(initial.stage).toBe('idea');
    expect((await listDecisionPolicies(db, 'w_life')).every((item) => item.mode === 'auto')).toBe(true);
    await saveDecisionPolicy(db, 'w_life', {
      step: 'story_design',
      mode: 'wait_accept',
      timeoutMs: 30_000,
    });

    const plan = await savePlanCandidate(db, {
      workId: 'w_life',
      stage: 'story_design',
      payload: {
        protagonist: '沈舟',
        promises: [
          {
            kind: 'mainline',
            title: '找回旧船',
            description: '沈舟查清父亲旧船失踪的真相',
            targetChapter: 80,
          },
        ],
      },
      evidence: [{ quote: '沉默的河面下传来铁链声' }],
    });
    const proposal = await createProposal(db, {
      workId: 'w_life',
      step: 'story_design',
      effect: { kind: 'creation_plan', planId: plan.id },
    });
    expect(proposal.status).toBe('pending');
    const decided = await decideProposal(db, {
      workId: 'w_life',
      proposalId: proposal.id,
      accept: true,
    });
    expect(decided.status).toBe('accepted');
    const lifecycle = await getLifecycle(db, 'w_life');
    expect(lifecycle.stage).toBe('story_design');
    expect(lifecycle.promises).toHaveLength(1);
    expect(lifecycle.plans.find((item) => item.version === plan.version)?.status).toBe('adopted');
  });

  it('超时拒绝保留候选并停止采用', async () => {
    const db = await setup();
    await setLifecycleStage(db, 'w_life', 'story_design');
    await saveDecisionPolicy(db, 'w_life', {
      step: 'story_design',
      mode: 'wait_reject',
      timeoutMs: 30_000,
    });
    const plan = await savePlanCandidate(db, {
      workId: 'w_life',
      stage: 'story_design',
      payload: { mainline: '重来一次' },
    });
    const proposal = await createProposal(db, {
      workId: 'w_life',
      step: 'story_design',
      effect: { kind: 'creation_plan', planId: plan.id },
      now: 1000,
    });
    const processed = await processExpiredProposals(db, 31_001, 'w_life');
    expect(processed.processed).toBe(1);
    const lifecycle = await getLifecycle(db, 'w_life');
    expect(lifecycle.plans.find((item) => item.version === plan.version)?.status).toBe('candidate');
    const pending = lifecycle.plans.find((item) => item.version === plan.version);
    expect(pending?.status).toBe('candidate');
    expect(proposal.deadlineAt).toBe(31_000);
  });

  it('默认 auto：候选生成后立即采用，不进入等待队列', async () => {
    const db = await setup();
    const plan = await savePlanCandidate(db, {
      workId: 'w_life',
      stage: 'story_design',
      payload: {
        protagonist: '沈舟',
        promises: [
          {
            kind: 'mainline',
            title: '找回旧船',
            description: '沈舟查清旧船失踪的真相',
            targetChapter: 80,
          },
        ],
      },
    });
    const proposal = await createProposal(db, {
      workId: 'w_life',
      step: 'story_design',
      effect: { kind: 'creation_plan', planId: plan.id },
    });
    expect(proposal.status).toBe('accepted');
    const lifecycle = await getLifecycle(db, 'w_life');
    expect(lifecycle.stage).toBe('story_design');
    expect(lifecycle.plans.find((item) => item.version === plan.version)?.status).toBe('adopted');
  });

  it('后续章纲按 startChapterIdx 落到正确章号', async () => {
    const db = await setup();
    await setLifecycleStage(db, 'w_life', 'serialization');
    const plan = await savePlanCandidate(db, {
      workId: 'w_life',
      stage: 'serialization',
      payload: {
        startChapterIdx: 6,
        volume: { idx: 2, title: '第二卷', goal: '继续追查' },
        chapters: [
          { idx: 1, title: '第六个节点', goal: '找到第一份旧单据', beats: ['找单据', '被阻拦', '拿到复印'] },
          { idx: 2, title: '第七个节点', goal: '核对签字笔迹', beats: ['核对', '发现矛盾', '决定去县站'] },
          { idx: 3, title: '第八个节点', goal: '第一次正面冲突', beats: ['撞见', '对峙', '留下代价'] },
        ],
      },
    });
    const proposal = await createProposal(db, {
      workId: 'w_life',
      step: 'volume_design',
      effect: { kind: 'creation_plan', planId: plan.id },
    });
    expect(proposal.status).toBe('accepted');
    const rows = await db.select().from(chapters).orderBy(chapters.idx);
    expect(rows.map((row) => row.idx)).toEqual([6, 7, 8]);
  });

  it('候选基于旧版本时失效', async () => {
    const db = await setup();
    await saveDecisionPolicy(db, 'w_life', {
      step: 'story_design',
      mode: 'wait_accept',
      timeoutMs: 30_000,
    });
    await savePlanCandidate(db, {
      workId: 'w_life',
      stage: 'story_design',
      payload: { version: 1 },
    });
    const first = await savePlanCandidate(db, {
      workId: 'w_life',
      stage: 'story_design',
      payload: { version: 2 },
    });
    await decideProposal(db, {
      workId: 'w_life',
      proposalId: (await createProposal(db, {
        workId: 'w_life',
        step: 'story_design',
        effect: { kind: 'creation_plan', planId: first.id },
      })).id,
      accept: true,
    });
    const stale = await savePlanCandidate(db, {
      workId: 'w_life',
      stage: 'story_design',
      payload: { version: 0 },
      baseVersion: 1,
    });
    const result = await decideProposal(db, {
      workId: 'w_life',
      proposalId: (await createProposal(db, {
        workId: 'w_life',
        step: 'story_design',
        effect: { kind: 'creation_plan', planId: stale.id },
      })).id,
      accept: true,
    });
    expect(result.status).toBe('failed');
    expect(String((result.result as { error?: string }).error)).toContain('旧版本');
  });

  it('采用开篇计划后创建卷、五章和对应蓝图', async () => {
    const db = await setup();
    const plan = await savePlanCandidate(db, {
      workId: 'w_life',
      stage: 'opening_prep',
      payload: {
        volume: { idx: 1, title: '雨渡', goal: '找到旧船票', conflict: '周家阻拦' },
        chapters: Array.from({ length: 5 }, (_, index) => ({
          idx: index + 1,
          title: `开篇${index + 1}`,
          goal: `推进第${index + 1}个事件`,
          beats: ['进入渡口', '遭到阻拦', '做出选择'],
          mustAppear: ['沈舟'],
        })),
      },
    });
    const proposal = await createProposal(db, {
      workId: 'w_life',
      step: 'chapter_batch',
      effect: { kind: 'creation_plan', planId: plan.id },
    });
    const decided = await decideProposal(db, {
      workId: 'w_life',
      proposalId: proposal.id,
      accept: true,
    });
    expect(decided.status).toBe('accepted');
    expect(await db.select().from(volumes)).toHaveLength(1);
    expect(await db.select().from(chapters)).toHaveLength(5);
    expect(await db.select().from(chapterBlueprints)).toHaveLength(5);
  });
});
