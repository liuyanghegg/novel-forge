import { z } from 'zod';
import { newId } from '@/db/ids';
import { gateReports } from '@/db/schema';
import { defineTool } from '../registry';

const FindingSchema = z.object({
  code: z.string().min(1).max(32),
  severity: z.enum(['blocker', 'warning']).optional(),
  location: z.string().max(120).optional(),
  evidence: z.string().max(240).optional(),
  fix_hint: z.string().max(400).optional(),
});

export const submitGateOpinionTool = defineTool({
  name: 'submit_gate_opinion',
  description: '提交本章校验结论。pass 时 findings 可为空；fail 时每条 finding 必须给证据与修复提示。',
  inputSchema: z.object({
    revision_id: z.string().min(1),
    verdict: z.enum(['pass', 'fail']),
    findings: z.array(FindingSchema).default([]),
  }),
  isWrite: true,
  defaultPolicy: 'allow',
  async execute(input, ctx) {
    if (!ctx.chapterId) throw new Error('缺少当前章节上下文');
    const blockers = input.findings.filter((finding) => (finding.severity ?? 'blocker') === 'blocker');
    const passed = input.verdict === 'pass' || blockers.length === 0;
    if (!passed && input.findings.length === 0) {
      throw new Error('verdict=fail 时至少需要一条 finding');
    }

    const reportId = newId('gate');
    await ctx.db.insert(gateReports).values({
      id: reportId,
      chapterId: ctx.chapterId,
      revisionId: input.revision_id,
      phase: 'critic',
      passed: passed ? 1 : 0,
      failuresJson: JSON.stringify(input.findings),
      metricsJson: JSON.stringify({ findings: input.findings.length }),
      createdAt: ctx.now(),
    });

    return { report_id: reportId, passed, findings: input.findings.length };
  },
});
