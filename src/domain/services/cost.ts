import { eq } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { chapterCosts } from '@/db/schema';

export type CostSummary = {
  chapters: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  avgDurationMs: number;
  avgAttempts: number;
  slowest: { chapterIdx: number; durationMs: number } | null;
  /** 其中由字数估算（上游未上报 usage）的章数。 */
  estimatedChapters: number;
  /** 超过阈值时的告警文案（空数组表示都在目标内）。 */
  alerts: string[];
};

export const COST_LIMITS = {
  /** 单章 3000 字目标：≤ 4 分钟。 */
  maxChapterMs: 4 * 60 * 1000,
  /** 十章总 token 目标：≤ 120k（30 章按比例放大）。 */
  tokensPerChapter: 12_000,
};

/** 汇总一本作品的生成成本；超阈值时返回告警文案。 */
export async function estimateCost(
  db: AppDb,
  workId: string,
  limits: { maxChapterMs?: number; tokensPerChapter?: number } = {}
): Promise<CostSummary> {
  const rows = await db.select().from(chapterCosts).where(eq(chapterCosts.workId, workId));
  const maxChapterMs = limits.maxChapterMs ?? COST_LIMITS.maxChapterMs;
  const tokensPerChapter = limits.tokensPerChapter ?? COST_LIMITS.tokensPerChapter;

  if (rows.length === 0) {
    return {
      chapters: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      avgDurationMs: 0,
      avgAttempts: 0,
      slowest: null,
      estimatedChapters: 0,
      alerts: [],
    };
  }

  let inputTokens = 0;
  let outputTokens = 0;
  let durationSum = 0;
  let attemptsSum = 0;
  let slowest = { chapterIdx: rows[0].chapterIdx, durationMs: rows[0].durationMs };
  let estimatedChapters = 0;

  for (const row of rows) {
    inputTokens += row.inputTokens;
    outputTokens += row.outputTokens;
    durationSum += row.durationMs;
    attemptsSum += row.attempts;
    if (row.durationMs > slowest.durationMs) {
      slowest = { chapterIdx: row.chapterIdx, durationMs: row.durationMs };
    }
    if (row.tokensEstimated === 1) estimatedChapters += 1;
  }

  const totalTokens = inputTokens + outputTokens;
  const alerts: string[] = [];
  if (slowest.durationMs > maxChapterMs) {
    alerts.push(
      `第${slowest.chapterIdx}章耗时 ${(slowest.durationMs / 1000).toFixed(0)}s，超过单章 ${Math.round(
        maxChapterMs / 1000
      )}s 目标`
    );
  }
  // 预算按输出 token 算（写作成本）；输入是上下文开销，单独报告不参与告警。
  const outputBudget = tokensPerChapter * rows.length;
  if (outputTokens > outputBudget) {
    alerts.push(
      `输出 token ${outputTokens} 超过 ${rows.length} 章预算 ${outputBudget}（每章 ${tokensPerChapter}）`
    );
  }

  return {
    chapters: rows.length,
    inputTokens,
    outputTokens,
    totalTokens,
    avgDurationMs: Math.round(durationSum / rows.length),
    avgAttempts: Number((attemptsSum / rows.length).toFixed(2)),
    slowest,
    estimatedChapters,
    alerts,
  };
}

/** 人读报告：每章一行，末尾汇总与告警。 */
export async function formatCostReport(db: AppDb, workId: string, title = '作品'): Promise<string> {
  const rows = await db.select().from(chapterCosts).where(eq(chapterCosts.workId, workId));
  const summary = await estimateCost(db, workId);
  const lines = [`# ${title} · 成本报告`, ''];
  lines.push('| 章 | 输入 tokens | 输出 tokens | 耗时 | 尝试 |');
  lines.push('|---|---|---|---|---|');
  for (const row of rows.sort((a, b) => a.chapterIdx - b.chapterIdx)) {
    lines.push(
      `| ${row.chapterIdx} | ${row.inputTokens} | ${row.outputTokens} | ${(
        row.durationMs / 1000
      ).toFixed(1)}s | ${row.attempts} |`
    );
  }
  lines.push('');
  lines.push(
    `合计：${summary.chapters} 章 / ${summary.totalTokens} tokens / 平均 ${(
      summary.avgDurationMs / 1000
    ).toFixed(1)}s/章 / 平均 ${summary.avgAttempts} 次`
  );
  if (summary.estimatedChapters > 0) {
    lines.push(
      `其中 ${summary.estimatedChapters} 章的 tokens 由字数估算（上游未上报 usage）。`
    );
  }
  if (summary.alerts.length > 0) {
    lines.push('', '## 告警');
    for (const alert of summary.alerts) lines.push(`- ${alert}`);
  }
  return lines.join('\n') + '\n';
}