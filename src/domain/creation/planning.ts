import type { ProviderSession } from '@/agent/runtime/session';
import type { AppDb } from '@/db/client';
import {
  getLifecycle,
  savePlanCandidate,
  type CreationStage,
} from './lifecycle';
import { createProposal } from './proposals';
import { loadReferenceRules, type ReferenceDimension } from '@/domain/references/analysis';

export type PlanningSession = Pick<ProviderSession, 'provider' | 'config' | 'model'>;

export type PlanGenerationResult = {
  planId: string;
  version: number;
  proposalId: string;
  proposalStatus: string;
  deadlineAt: number | null;
  stage: CreationStage;
  payload: Record<string, unknown>;
};

const STAGE_STEP: Partial<Record<CreationStage, 'story_design' | 'book_route' | 'volume_design' | 'chapter_batch' | 'chapter_final' | 'completion'>> = {
  story_design: 'story_design',
  book_route: 'book_route',
  opening_prep: 'chapter_batch',
  opening_trial: 'chapter_final',
  serialization: 'volume_design',
  volume_review: 'volume_design',
  finale: 'completion',
};

const STAGE_DIMENSIONS: Partial<Record<CreationStage, ReferenceDimension[]>> = {
  story_design: ['plot', 'character'],
  book_route: ['plot', 'character', 'pacing'],
  opening_prep: ['plot', 'pacing', 'narrative', 'dialogue'],
  serialization: ['plot', 'pacing', 'narrative', 'dialogue'],
  volume_review: ['plot', 'pacing', 'character'],
  finale: ['plot', 'character', 'pacing'],
};

function stageInstruction(stage: CreationStage): string {
  switch (stage) {
    case 'idea':
      return `完善创作立项。输出 title, genre, audience, readingExperience, inspiration, coreConflict, narrativePerson(first|third), narrativeVoice(limited|omniscient), planChapters, targetWords。`;
    case 'story_design':
      return `完成故事设计。输出 protagonist {name, desire, flaw, ability {rule, cost, ceiling}}, antagonist, startingSituation, worldBoundary, centralQuestion, endingPromise {answer, protagonistChoice, requiredSetup}, promises [{kind, title, description, targetChapter}]。promises 至少包含 mainline、ending、character_arc；证据来自作者输入和现有设定。`;
    case 'book_route':
      return `完成全书路线。输出 throughline, arcs [{title, goal, fromChapter, toChapter, turns}], volumes [{idx, title, goal, fromChapter, toChapter, conflict, result, hook, foreshadowDuties}], turningPoints, promises。各阶段必须因果递进，冲突升级，不能重复同一矛盾。`;
    case 'opening_prep':
      return `完成开篇准备。输出 volume {idx, title, goal, conflict, cast, props}, chapters [{idx, title, goal, beats, pov, mustAppear}], openingPromise, firstChapterBlueprint {goal, beats, entities, mustAppear, forbidden, targetWords}。chapters 恰好 5 章，每章事件必须写清谁想要什么、受阻、选择、结果和如何推动后续。`;
    case 'serialization':
    case 'volume_review':
      return `规划当前卷或滚动五章。输出 volume {idx, title, goal, conflict, cast, props}, chapters [{idx, title, goal, beats, pov, mustAppear}], promisesToFulfill, promisesToSetup。chapters 为未来五章；依据已发生事实，不得改写已写正文。`;
    case 'opening_trial':
      return `对前三章开篇做编辑评审。输出 verdict(pass|revise), readerHook, protagonistAgency, conflictClarity, voice, pacing, findings [{chapterIdx, severity, quote, issue, fix}], candidateChanges。引文必须逐字来自正文。`;
    case 'finale':
      return `完成终局筹备。输出 finalChain [{idx, title, goal, beats}], climax {choice, cost, payoff}, closure [{promiseTitle, treatment(fulfilled|open_ended|dropped), evidencePlan}], endingSummary, risks。核心主线、终局承诺和人物关键选择不能用开放结局代替。`;
    case 'completed':
      return `整理完本归档信息。输出 title, synopsis, mainlineEvidence, characterArcEvidence, openThreads。`;
  }
}

function parseJsonObject(raw: string): Record<string, unknown> {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('模型没有返回可用的创作计划 JSON');
  try {
    const value = JSON.parse(raw.slice(start, end + 1));
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('创作计划必须是一个 JSON 对象');
    }
    return value as Record<string, unknown>;
  } catch (error) {
    throw new Error(`创作计划 JSON 解析失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

function validatePlan(stage: CreationStage, payload: Record<string, unknown>): void {
  const text = JSON.stringify(payload);
  if (text.length < 40) throw new Error('创作计划内容过短');
  if (stage === 'story_design') {
    if (!payload.protagonist || typeof payload.protagonist !== 'object') {
      throw new Error('故事设计缺少主角档案');
    }
    if (!payload.centralQuestion || !payload.endingPromise) {
      throw new Error('故事设计必须包含核心悬念和终局承诺');
    }
  }
  if (stage === 'book_route') {
    if (!Array.isArray(payload.volumes) || payload.volumes.length === 0) {
      throw new Error('全书路线缺少分卷规划');
    }
    if (!Array.isArray(payload.arcs) || payload.arcs.length === 0) {
      throw new Error('全书路线缺少人物弧线或阶段弧线');
    }
  }
  if (stage === 'opening_prep' || stage === 'serialization' || stage === 'volume_review') {
    if (!Array.isArray(payload.chapters) || payload.chapters.length === 0) {
      throw new Error('章节规划不能为空');
    }
  }
  if (stage === 'finale') {
    if (!payload.climax || !Array.isArray(payload.closure)) {
      throw new Error('终局筹备必须有高潮设计和收束清单');
    }
  }
}

export async function generateCreationPlan(input: {
  db: AppDb;
  workId: string;
  stage: CreationStage;
  session: PlanningSession;
  authorInput?: string;
  chapterIdx?: number;
  now?: number;
}): Promise<PlanGenerationResult> {
  const step = STAGE_STEP[input.stage];
  if (!step) throw new Error(`当前阶段不支持生成计划：${input.stage}`);
  const lifecycle = await getLifecycle(input.db, input.workId);
  const adopted = lifecycle.plans.filter((plan) => plan.status === 'adopted');
  const referenceRules = await loadReferenceRules(
    input.db,
    input.workId,
    STAGE_DIMENSIONS[input.stage] ?? ['plot', 'character', 'pacing'],
    10
  );
  const system = `你是资深中文长篇小说总策划和连载编辑。当前在做${input.stage}阶段。
原则：先保证读者体验和人物因果，再做设定；不复制参考作品的人物、专名或具体情节，只借鉴可执行方法。
未知信息必须明确作为假设，不能伪造已发生事实。只输出 JSON，不要 Markdown。`;
  const user = [
    `作品：${input.workId}`,
    `当前阶段：${input.stage}`,
    `作者输入：${input.authorInput?.trim() || '（无额外输入，按已有资料推进）'}`,
    input.chapterIdx ? `规划起点章：${input.chapterIdx}` : '',
    '已采用的创作计划：',
    adopted.length > 0
      ? adopted.map((plan) => `${plan.stage} v${plan.version}: ${JSON.stringify(plan.payload).slice(0, 5000)}`).join('\n')
      : '（无）',
    '已登记剧情承诺：',
    lifecycle.promises.length > 0
      ? lifecycle.promises.map((item) => `- ${item.kind}: ${item.title} — ${item.description}`).join('\n')
      : '（无）',
    '参考规则（只用于写作方法）：',
    referenceRules.length > 0
      ? referenceRules.map((item) => `- [${item.dimension}] ${item.rule}（证据：${item.evidenceQuote}）`).join('\n')
      : '（无）',
    stageInstruction(input.stage),
  ]
    .filter(Boolean)
    .join('\n');
  let raw = '';
  for await (const event of input.session.provider.stream(
    {
      model: input.session.model,
      system,
      messages: [{ role: 'user', content: user }],
      temperature: 0.65,
      maxTokens: 8192,
      timeoutMs: 300_000,
    },
    input.session.config
  )) {
    if (event.type === 'text') raw += event.delta;
    if (event.type === 'error') throw new Error(event.message);
  }
  const payload = parseJsonObject(raw);
  validatePlan(input.stage, payload);
  if (
    input.chapterIdx &&
    ['opening_prep', 'serialization', 'volume_review'].includes(input.stage)
  ) {
    payload.startChapterIdx = input.chapterIdx;
  }
  const candidate = await savePlanCandidate(input.db, {
    workId: input.workId,
    stage: input.stage,
    payload,
    evidence: [
      { kind: 'author_input', value: input.authorInput?.trim() || null },
      { kind: 'reference_rules', value: referenceRules },
    ],
  });
  const proposal = await createProposal(input.db, {
    workId: input.workId,
    step,
    effect: { kind: 'creation_plan', planId: candidate.id },
  });
  return {
    planId: candidate.id,
    version: candidate.version,
    proposalId: proposal.id,
    proposalStatus: proposal.status,
    deadlineAt: proposal.deadlineAt,
    stage: input.stage,
    payload,
  };
}
