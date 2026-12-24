import { and, desc, eq } from 'drizzle-orm';
import type { Provider, ProviderConfig } from '@/agent/providers/types';
import { runTurn } from '@/agent/runtime/turnLoop';
import type { AskHandler } from '@/agent/tools/executor';
import { listVisibleToolSpecs } from '@/agent/tools/permissionGateway';
import type { ToolContext } from '@/agent/tools/registry';
import type { AppDb } from '@/db/client';
import { gateReports, works } from '@/db/schema';
import { loadPrompt } from '@/domain/prompts/loader';

export type CriticFinding = {
  code: string;
  severity?: 'blocker' | 'warning';
  location?: string;
  evidence?: string;
  fix_hint?: string;
};

export type CriticVerdict = {
  passed: boolean;
  findings: CriticFinding[];
  reportId: string | null;
  note: string;
  toolTrace?: { name: string; ok: boolean; error?: string; args?: string }[];
};

const HARD_CRITIC_CODES = new Set([
  'CANON_CONFLICT',
  'MONEY_ARITH',
  'ENTITY_ALIAS_COLLISION',
  'ENTITY_REUSE_CONFLICT',
  'CHARACTER_DEATH_CONFLICT',
  'WORLD_RULE_VIOLATION',
]);

const HARD_CRITIC_PREFIXES = [
  'CANON_',
  'ENTITY_ALIAS_',
  'ENTITY_REUSE_',
  'MONEY_',
  'WORLD_RULE_',
];

export function normalizeCriticFinding(finding: CriticFinding): CriticFinding {
  const code = String(finding.code || '').toUpperCase();
  const hard =
    HARD_CRITIC_CODES.has(code) ||
    HARD_CRITIC_PREFIXES.some((prefix) => code.startsWith(prefix));
  return { ...finding, severity: hard ? 'blocker' : 'warning' };
}

export type CriticRunner = (input: {
  db: AppDb;
  workId: string;
  chapterId: string;
  revisionId: string;
  provider: Provider;
  providerConfig: ProviderConfig;
  model: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  ask: AskHandler;
  signal?: AbortSignal;
}) => Promise<CriticVerdict>;

/**
 * 校验者独立跑一轮：它只能读正文与快照，结论通过 submit_gate_opinion 落到 gate_reports。
 * 没提交结论视为未通过，不允许静默放行。
 */
export const runCritic: CriticRunner = async (input) => {
  const prompt = await loadPrompt(input.db, 'critic');
  const ctx: ToolContext = {
    db: input.db,
    workId: input.workId,
    chapterId: input.chapterId,
    role: 'critic',
    now: Date.now,
  };

  const tools = await listVisibleToolSpecs(input.db, 'critic');
  const workRows = await input.db
    .select({ hardRulesJson: works.hardRulesJson })
    .from(works)
    .where(eq(works.id, input.workId))
    .limit(1);
  const hardRules = workRows[0]?.hardRulesJson ?? '[]';
  const system = [
    prompt,
    '',
    '# CONTEXT',
    `work_id: ${input.workId}`,
    `chapter_id: ${input.chapterId}`,
    `revision_id: ${input.revisionId}`,
    `硬规则: ${hardRules}`,
    '',
    '# 本轮动作',
    '1. 先 read_chapter_revision 读版本，再 read_blueprint 与 read_fact_snapshot。',
    '2. 逐条校验后调用 submit_gate_opinion 一次；不要输出解释文本。',
  ].join('\n');

  const maxTokens = Math.min(4096, input.maxOutputTokens ?? 4096);
  const turn = await runTurn({
    provider: input.provider,
    config: input.providerConfig,
    request: {
      model: input.model,
      system,
      messages: [{ role: 'user', content: '请校验这一章。' }],
      tools,
      temperature: 0.2,
      maxTokens,
    },
    ctx,
    ask: input.ask,
    maxRounds: 5,
    contextWindow: input.contextWindow,
    reservedForOutput: maxTokens,
    signal: input.signal,
  });

  const opinions = turn.toolTrace.filter(
    (call) => call.name === 'submit_gate_opinion' && call.ok
  );
  const last = opinions[opinions.length - 1];
  const trace = turn.toolTrace.map((call) => ({
    name: call.name,
    ok: call.ok,
    error: call.error,
    args: JSON.stringify(call.args ?? {}).slice(0, 240),
  }));
  if (!last) {
    return {
      passed: false,
      findings: [
        {
          code: 'C001',
          fix_hint: '校验者没有提交结论，按未通过处理',
        },
      ],
      reportId: null,
      note: 'no_verdict',
      toolTrace: trace,
    };
  }

  const args = last.args as { revision_id?: string; verdict?: string; findings?: CriticFinding[] };
  const findings = (args.findings ?? []).map(normalizeCriticFinding);
  const blockers = findings.filter((finding) => (finding.severity ?? 'blocker') === 'blocker');
  const passed = args.verdict === 'pass' || blockers.length === 0;

  const reports = await input.db
    .select({ id: gateReports.id })
    .from(gateReports)
    .where(
      and(
        eq(gateReports.chapterId, input.chapterId),
        eq(gateReports.revisionId, input.revisionId),
        eq(gateReports.phase, 'critic')
      )
    )
    .orderBy(desc(gateReports.createdAt))
    .limit(1);

  return {
    passed,
    findings,
    reportId: reports[0]?.id ?? null,
    note: passed ? 'pass' : 'fail',
  };
};
