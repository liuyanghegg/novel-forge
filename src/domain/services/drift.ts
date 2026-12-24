import { and, asc, eq } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import {
  chapterBlueprints,
  chapterCosts,
  chapterRevisions,
  chapters,
  entities,
  entityStates,
  foreshadows,
  notes,
  works,
  workStates,
} from '@/db/schema';
import { consistencyCheck } from '@/domain/services/consistency';
import { loadLatestSnapshot } from '@/domain/services/snapshot';
import { scoreAntiAi, type AntiAiRulebook } from '@/domain/rules/antiAi';
import { detectRepeatedSentences } from '@/domain/rules/repetition';
import { RULEBOOK } from '@/domain/rules/rulebook';
import { shingles, crossChapterOverlap } from '@/domain/services/acceptance';
import { scoreStyle } from '@/domain/rules/styleStats';

/**
 * 漂移分析器：回答「写了一百章以后，有没有写偏、有没有 AI 味过重」。
 *
 * 把「漂移」拆成五类可测信号（对齐 docs/06 的分类）：
 *   1. 规划漂移：本章目标是否被正文兑现（目标关键词命中率）、是否连续多章无进展
 *   2. 事实漂移：时间线倒退、实体越写越多但状态不累积、快照落后
 *   3. 伏笔漂移：埋了不收、收得太密
 *   4. 文风漂移：AI 味命中率随章号的变化趋势（这是「越写越像 AI」的直接证据）
 *   5. 上下文漂移：摘要链断裂、上一章尾段未被引用
 *
 * 输出按「窗口」聚合（默认每 10 章一窗），可以直接看出趋势是变好还是变坏。
 */

export type DriftWindow = {
  from: number;
  to: number;
  chapters: number;
  /** 目标关键词命中率（0–1），越低越像跑题 */
  goalCoverage: number;
  /** 每千字 AI 味命中数 */
  aiFlavorPerK: number;
  /** 本章与前文（最近 5 章）的 8 字窗口重复率均值 */
  crossOverlap: number;
  /** 章内重复句章数占比 */
  repeatedSentenceRatio: number;
  /** 平均字数 */
  avgWords: number;
  /** 平均尝试次数 */
  avgAttempts: number;
  /** 平均耗时（秒） */
  avgDurationSec: number;
  /** 未落地章数 */
  notCanonical: number;
  /** 统计式 AI 味分（0–100，越高越像 AI） */
  styleScore: number;
};

export type DriftReport = {
  workId: string;
  workTitle: string;
  generatedAt: number;
  totalChapters: number;
  landedChapters: number;
  windows: DriftWindow[];
  /** 趋势判定 */
  trends: {
    aiFlavor: 'improving' | 'stable' | 'worsening';
    goalCoverage: 'improving' | 'stable' | 'worsening';
    avgWords: 'improving' | 'stable' | 'worsening';
  };
  /** 逐类漂移结论 */
  findings: {
    kind: 'planning' | 'fact' | 'foreshadow' | 'style' | 'context';
    severity: 'ok' | 'warn' | 'fail';
    message: string;
    samples?: string[];
  }[];
  /** 与蓝图的一致性：目标兑现、实体引入、伏笔配对 */
  blueprint: {
    plannedChapters: number;
    chaptersWithGoal: number;
    entityIntroductions: { idx: number; name: string }[];
    foreshadowStats: { setup: number; payoff: number; overdue: number };
  };
  overall: 'ok' | 'warn' | 'fail';
};

export type DriftOptions = {
  /** 窗口大小（章） */
  windowSize?: number;
  /** 每千字 AI 味命中的告警阈值 */
  aiWarnPerK?: number;
  /** 目标命中率告警阈值 */
  goalCoverageWarn?: number;
  /** 跨章重复率告警阈值 */
  overlapWarn?: number;
  rulebook?: AntiAiRulebook;
};

/** 从目标里抽出「实义词」：2–4 字的连续中文片段，去掉虚词。 */
/** 分句标点（不含换行，避免正则字面量跨行）。 */
const PUNCT = /[，。、；：！？,.;:!?"\s]+/;

const STOPWORDS = new Set([
  '本章', '目标', '推进', '完成', '开始', '继续', '引出', '建立', '确认', '处理', '面对', '决定',
  '一个', '这个', '那个', '自己', '他们', '我们', '什么', '怎么', '为了', '因为', '所以', '但是',
  '已经', '可以', '没有', '不是', '就是', '还是', '这样', '那样', '一下', '一次', '以及', '并且',
]);

/**
 * 目标切成「分句」，每个分句给出 2 字锚点。
 * 不用固定长度切片：4 字会因切分位置不同失配，2 字切片又跨词边界产生「亲下」「岗危」这类噪声。
 */
export function extractKeywords(goal: string, limit = 12): string[] {
  const segments = goal
    .split(PUNCT)
    .map((item) => item.replace(/[^\u4e00-\u9fa5]/g, ''))
    .filter((item) => item.length >= 2 && !STOPWORDS.has(item));
  const anchors: string[] = [];
  for (const segment of segments) {
    for (let i = 0; i + 2 <= segment.length && anchors.length < limit; i += 2) {
      const anchor = segment.slice(i, i + 2);
      if (!STOPWORDS.has(anchor) && !anchors.includes(anchor)) anchors.push(anchor);
    }
  }
  return anchors;
}

/**
 * 目标兑现度：按分句算命中——某分句只要有 2 字窗口出现在正文里，就算该分句被兑现。
 * 比逐字召回严格，比整句精确匹配宽松，能反映「这一章有没有写这件事」。
 */
export function goalCoverage(goal: string, content: string): number {
  const segments = goal
    .split(PUNCT)
    .map((item) => item.replace(/[^\u4e00-\u9fa5]/g, ''))
    .filter((item) => item.length >= 2 && !STOPWORDS.has(item));
  if (segments.length === 0) return 1;
  const matched = segments.filter((segment) => {
    for (let i = 0; i + 2 <= segment.length; i += 1) {
      if (content.includes(segment.slice(i, i + 2))) return true;
    }
    return false;
  });
  return matched.length / segments.length;
}

function trend(values: number[], higherIsBetter: boolean): 'improving' | 'stable' | 'worsening' {
  if (values.length < 3) return 'stable';
  const first = values.slice(0, Math.ceil(values.length / 3));
  const last = values.slice(-Math.ceil(values.length / 3));
  const avg = (list: number[]) => list.reduce((sum, item) => sum + item, 0) / Math.max(1, list.length);
  const delta = avg(last) - avg(first);
  const scale = Math.max(1e-6, Math.abs(avg(first)));
  const relative = delta / scale;
  if (Math.abs(relative) < 0.1) return 'stable';
  const improved = higherIsBetter ? relative > 0 : relative < 0;
  return improved ? 'improving' : 'worsening';
}

export async function driftReport(
  db: AppDb,
  workId: string,
  options: DriftOptions = {}
): Promise<DriftReport> {
  const windowSize = options.windowSize ?? 10;
  const aiWarnPerK = options.aiWarnPerK ?? 3;
  const goalCoverageWarn = options.goalCoverageWarn ?? 0.4;
  const overlapWarn = options.overlapWarn ?? 0.12;
  const rulebook = options.rulebook ?? RULEBOOK;

  const workRows = await db.select().from(works).where(eq(works.id, workId)).limit(1);
  const work = workRows[0];
  if (!work) throw new Error(`作品不存在：${workId}`);

  const chapterRows = await db
    .select()
    .from(chapters)
    .where(eq(chapters.workId, workId))
    .orderBy(asc(chapters.idx));
  const landed = chapterRows.filter((row) => row.status === 'canonical');

  // 正文与蓝图
  const contents = new Map<number, string>();
  for (const chapter of landed) {
    const revisionId = chapter.canonicalRevisionId ?? chapter.currentRevisionId;
    if (!revisionId) continue;
    const rows = await db
      .select({ content: chapterRevisions.content })
      .from(chapterRevisions)
      .where(eq(chapterRevisions.id, revisionId))
      .limit(1);
    if (rows[0]) contents.set(chapter.idx, rows[0].content);
  }
  const blueprintRows = await db
    .select({ chapterId: chapterBlueprints.chapterId, goal: chapterBlueprints.goal })
    .from(chapterBlueprints);
  const goalByChapter = new Map(blueprintRows.map((row) => [row.chapterId, row.goal ?? '']));

  const costRows = await db.select().from(chapterCosts).where(eq(chapterCosts.workId, workId));
  const costByChapter = new Map(costRows.map((row) => [row.chapterIdx, row]));

  // 逐章指标
  type PerChapter = {
    idx: number;
    words: number;
    aiPerK: number;
    goalCoverage: number;
    overlap: number;
    hasRepeat: boolean;
    attempts: number;
    durationSec: number;
    canonical: boolean;
    /** 已写过正文（无论是否落地） */
    written: boolean;
    /** 统计式 AI 味分 */
    styleScore: number;
  };
  const perChapter: PerChapter[] = [];
  const idxList = chapterRows.map((row) => row.idx);
  for (const idx of idxList) {
    const chapter = chapterRows.find((row) => row.idx === idx)!;
    const content = contents.get(idx) ?? '';
    const cost = costByChapter.get(idx);
    const words = content.replace(/\s/g, '').length;
    const ai = scoreAntiAi(content, rulebook);
    // 与前 5 章比较重复（只看已落地的）
    let overlap = 0;
    if (content && idx > 1) {
      const previous = new Set<string>();
      for (let back = Math.max(1, idx - 5); back < idx; back += 1) {
        for (const shingle of shingles(contents.get(back) ?? '')) previous.add(shingle);
      }
      overlap = crossChapterOverlap(previous, shingles(content));
    }
    perChapter.push({
      idx,
      words,
      aiPerK: words > 0 ? (ai.total / words) * 1000 : 0,
      goalCoverage: content ? goalCoverage(goalByChapter.get(chapter.id) ?? '', content) : 0,
      overlap,
      hasRepeat: content ? detectRepeatedSentences(content, { limit: 3 }).length > 0 : false,
      attempts: cost?.attempts ?? 0,
      durationSec: Math.round((cost?.durationMs ?? 0) / 1000),
      canonical: chapter.status === 'canonical',
      written: words > 0,
      styleScore: content ? scoreStyle(content).aiScore : 0,
    });
  }

  // 按窗口聚合
  const windows: DriftWindow[] = [];
  // 只对「已经写过」的章节切窗：没写的章不是漂移，是还没跑
  const writtenChapters = perChapter.filter((item) => item.written);
  const lastWrittenIdx = writtenChapters.at(-1)?.idx ?? 0;
  const scoped = perChapter.filter((item) => item.idx <= lastWrittenIdx);
  for (let start = 0; start < scoped.length; start += windowSize) {
    const slice = scoped.slice(start, start + windowSize);
    if (slice.length === 0) continue;
    const landedSlice = slice.filter((item) => item.canonical && item.words > 0);
    const avg = (list: number[]) =>
      list.length > 0 ? list.reduce((sum, item) => sum + item, 0) / list.length : 0;
    windows.push({
      from: slice[0].idx,
      to: slice.at(-1)!.idx,
      chapters: slice.length,
      goalCoverage: avg(landedSlice.map((item) => item.goalCoverage)),
      aiFlavorPerK: avg(landedSlice.map((item) => item.aiPerK)),
      crossOverlap: avg(landedSlice.map((item) => item.overlap)),
      repeatedSentenceRatio:
        landedSlice.length > 0 ? landedSlice.filter((item) => item.hasRepeat).length / landedSlice.length : 0,
      avgWords: avg(landedSlice.map((item) => item.words)),
      avgAttempts: avg(landedSlice.map((item) => item.attempts)),
      avgDurationSec: avg(landedSlice.map((item) => item.durationSec)),
      // 只统计「写了但没落地」的章；还没写的章不算失败
      notCanonical: slice.filter((item) => item.written && !item.canonical).length,
      styleScore: avg(landedSlice.map((item) => item.styleScore)),
    });
  }

  const validWindows = windows.filter((item) => item.avgWords > 0);
  const trends = {
    aiFlavor: trend(validWindows.map((item) => item.aiFlavorPerK), false),
    goalCoverage: trend(validWindows.map((item) => item.goalCoverage), true),
    avgWords: trend(validWindows.map((item) => item.avgWords), true),
  };

  // 事实类检查
  const issues = await consistencyCheck(db, workId);
  const snapshot = await loadLatestSnapshot(db, workId);
  const timelineRows = await db
    .select()
    .from(workStates)
    .where(and(eq(workStates.workId, workId), eq(workStates.key, 'timeline')))
    .orderBy(asc(workStates.chapterIdx));
  let timelineBackwards = 0;
  let lastDay = -Infinity;
  for (const row of timelineRows) {
    try {
      const value = JSON.parse(row.valueJson) as { day?: number };
      if (typeof value.day === 'number') {
        if (value.day < lastDay) timelineBackwards += 1;
        lastDay = Math.max(lastDay, value.day);
      }
    } catch {
      // 忽略坏数据
    }
  }

  // 摘要链
  const digestRows = await db
    .select({ chapterIdx: notes.chapterIdx })
    .from(notes)
    .where(and(eq(notes.workId, workId), eq(notes.level, 'chapter')))
    .orderBy(asc(notes.chapterIdx));
  const digestIdxs = new Set(digestRows.map((row) => row.chapterIdx ?? -1));
  const missingDigest = landed.filter((chapter) => !digestIdxs.has(chapter.idx)).length;

  // 实体引入 / 伏笔
  const entityRows = await db.select().from(entities).where(eq(entities.workId, workId));
  const foreshadowRows = await db.select().from(foreshadows).where(eq(foreshadows.workId, workId));
  const maxIdx = landed.at(-1)?.idx ?? 0;
  const stateRows = await db.select({ chapterIdx: entityStates.chapterIdx }).from(entityStates);
  const stateIdxs = new Set(stateRows.map((row) => row.chapterIdx));

  const findings: DriftReport['findings'] = [];

  // 规划漂移
  const lowCoverage = perChapter.filter((item) => item.canonical && item.words > 0 && item.goalCoverage < goalCoverageWarn);
  findings.push({
    kind: 'planning',
    severity:
      perChapter.filter((item) => item.canonical).length === 0
        ? 'ok'
        : lowCoverage.length / Math.max(1, perChapter.filter((item) => item.canonical).length) > 0.3
          ? 'fail'
          : lowCoverage.length > 0
            ? 'warn'
            : 'ok',
    message:
      `目标兑现率低于 ${Math.round(goalCoverageWarn * 100)}% 的章：${lowCoverage.length} 章` +
      `（趋势 ${trends.goalCoverage}）`,
    samples: lowCoverage.slice(0, 5).map((item) => `第${item.idx}章 兑现 ${(item.goalCoverage * 100).toFixed(0)}%`),
  });

  // 事实漂移
  const factErrors = issues.filter((issue) => issue.severity === 'error');
  findings.push({
    kind: 'fact',
    severity: factErrors.length > 0 || timelineBackwards > 0 ? 'fail' : issues.length > 0 ? 'warn' : 'ok',
    message:
      `一致性 error ${factErrors.length} 条 / warning ${issues.length - factErrors.length} 条；` +
      `时间线倒退 ${timelineBackwards} 次；快照 as_of=${snapshot.found ? snapshot.asOf : '无'}`,
    samples: issues.slice(0, 5).map((issue) => `${issue.code} ${issue.message}`),
  });

  const stateCoverage = landed.length > 0 ? stateIdxs.size / landed.length : 0;
  findings.push({
    kind: 'fact',
    severity: stateCoverage >= 0.8 ? 'ok' : stateCoverage > 0.5 ? 'warn' : 'fail',
    message: `状态覆盖 ${(stateCoverage * 100).toFixed(0)}%（${stateIdxs.size}/${landed.length} 章有状态变更），实体 ${entityRows.length} 个`,
    samples: stateCoverage < 0.8 ? ['状态覆盖不足说明后文没在读前文的状态'] : [],
  });

  // 伏笔漂移
  // 口径：有埋设章且未回收 = 埋（无论 status 是 open 还是 setup）；
  // paid 才算回收。这样「埋了没收」不会被状态字面值掩盖。
  const setupCount = foreshadowRows.filter(
    (row) => row.setupChapterIdx != null && row.status !== 'paid' && row.status !== 'dropped'
  ).length;
  const payoffCount = foreshadowRows.filter((row) => row.status === 'paid').length;
  const overdue = foreshadowRows.filter(
    (row) =>
      row.setupChapterIdx != null &&
      row.status !== 'paid' &&
      row.status !== 'dropped' &&
      maxIdx - row.setupChapterIdx >= 10
  ).length;
  findings.push({
    kind: 'foreshadow',
    // 埋 10 条以上却一条没回收 → fail（这是实测暴露的最严重问题）
    severity:
      setupCount >= 10 && payoffCount === 0
        ? 'fail'
        : overdue > 0 || (setupCount > 0 && payoffCount === 0)
          ? 'warn'
          : 'ok',
    message: `伏笔 ${foreshadowRows.length} 条（埋 ${setupCount} / 收 ${payoffCount} / 逾期 ${overdue}）`,
    samples: foreshadowRows
      .filter((row) => row.setupChapterIdx != null && row.status !== 'paid' && row.status !== 'dropped')
      .sort((a, b) => (a.setupChapterIdx ?? 0) - (b.setupChapterIdx ?? 0))
      .slice(0, 5)
      .map((row) => `${row.code} 埋于第${row.setupChapterIdx}章，至今未收`),
  });

  // 文风漂移
  const styleWarnWindows = validWindows.filter((item) => item.aiFlavorPerK > aiWarnPerK);
  findings.push({
    kind: 'style',
    severity:
      validWindows.length === 0
        ? 'ok'
        : styleWarnWindows.length > validWindows.length / 2
          ? 'fail'
          : styleWarnWindows.length > 0
            ? 'warn'
            : 'ok',
    message:
      `AI 味每千字 ${validWindows.length > 0 ? validWindows.map((item) => item.aiFlavorPerK.toFixed(1)).join(' → ') : '—'}` +
      `（阈值 ${aiWarnPerK}/千字，趋势 ${trends.aiFlavor}）`,
    samples: validWindows
      .filter((item) => item.aiFlavorPerK > aiWarnPerK)
      .slice(0, 5)
      .map((item) => `第${item.from}–${item.to}章 ${item.aiFlavorPerK.toFixed(1)}/千字`),
  });

  const styleScoreWindows = validWindows.filter((item) => item.styleScore >= 40);
  findings.push({
    kind: 'style',
    severity: styleScoreWindows.length > validWindows.length / 2 ? 'fail' : styleScoreWindows.length > 0 ? 'warn' : 'ok',
    message:
      `统计式 AI 味分 ${validWindows.length > 0 ? validWindows.map((item) => item.styleScore.toFixed(0)).join(' → ') : '—'}` +
      `（≥40 需润色；含句长变异/套话模板/四字密度/排比连用）`,
    samples: styleScoreWindows
      .slice(0, 5)
      .map((item) => `第${item.from}–${item.to}章 得分 ${item.styleScore.toFixed(0)}`),
  });

  const overlapWarnWindows = validWindows.filter((item) => item.crossOverlap > overlapWarn);
  findings.push({
    kind: 'style',
    severity: overlapWarnWindows.length > validWindows.length / 2 ? 'fail' : overlapWarnWindows.length > 0 ? 'warn' : 'ok',
    message: `与前 5 章的重复率 ${validWindows.length > 0 ? validWindows.map((item) => (item.crossOverlap * 100).toFixed(1) + '%').join(' → ') : '—'}`,
    samples: overlapWarnWindows
      .slice(0, 5)
      .map((item) => `第${item.from}–${item.to}章 ${(item.crossOverlap * 100).toFixed(1)}%`),
  });

  // 上下文漂移
  findings.push({
    kind: 'context',
    severity: missingDigest > 0 ? 'fail' : 'ok',
    message: `摘要链：${digestRows.length} 条，缺 ${missingDigest} 章`,
    samples: missingDigest > 0 ? [`有 ${missingDigest} 章没有摘要，后续章节读不到前情`] : [],
  });

  const blueprint = {
    plannedChapters: chapterRows.length,
    chaptersWithGoal: blueprintRows.filter((row) => (row.goal ?? '').trim().length > 0).length,
    entityIntroductions: entityRows
      .filter((row) => (row.firstChapterIdx ?? 0) > 0)
      .sort((a, b) => (a.firstChapterIdx ?? 0) - (b.firstChapterIdx ?? 0))
      .slice(0, 20)
      .map((row) => ({ idx: row.firstChapterIdx ?? 0, name: row.name })),
    foreshadowStats: { setup: setupCount, payoff: payoffCount, overdue },
  };

  const overall: DriftReport['overall'] = findings.some((item) => item.severity === 'fail')
    ? 'fail'
    : findings.some((item) => item.severity === 'warn')
      ? 'warn'
      : 'ok';

  return {
    workId,
    workTitle: work.title,
    generatedAt: Date.now(),
    totalChapters: chapterRows.length,
    landedChapters: landed.length,
    windows,
    trends,
    findings,
    blueprint,
    overall,
  };
}

/** Markdown 报告（可直接贴 docs/reports）。 */
export function formatDriftReport(report: DriftReport): string {
  const icon = { ok: '✅', warn: '⚠️', fail: '❌' };
  const lines: string[] = [];
  lines.push(`# 漂移分析 · ${report.workTitle}`);
  lines.push('');
  lines.push(`- 作品：\`${report.workId}\``);
  lines.push(`- 时间：${new Date(report.generatedAt).toLocaleString('zh-CN', { hour12: false })}`);
  lines.push(`- 规模：${report.landedChapters}/${report.totalChapters} 章已落地`);
  lines.push(`- 结论：${icon[report.overall]} ${report.overall}`);
  lines.push('');
  lines.push('## 窗口趋势（每 ' + (report.windows[0]?.chapters ?? 10) + ' 章一窗）');
  lines.push('| 窗口 | 目标兑现 | AI味/千字 | 前5章重复 | 重复句章比 | 平均字数 | 平均尝试 | 未落地 |');
  lines.push('|---|---|---|---|---|---|---|---|');
  for (const w of report.windows) {
    lines.push(
      `| ${w.from}–${w.to} | ${(w.goalCoverage * 100).toFixed(0)}% | ${w.aiFlavorPerK.toFixed(1)} | ` +
        `${(w.crossOverlap * 100).toFixed(1)}% | ${(w.repeatedSentenceRatio * 100).toFixed(0)}% | ` +
        `${Math.round(w.avgWords)} | ${w.avgAttempts.toFixed(2)} | ${w.notCanonical} |`
    );
  }
  lines.push('');
  lines.push('## 趋势判定');
  lines.push(`- 目标兑现：${report.trends.goalCoverage}`);
  lines.push(`- AI 味：${report.trends.aiFlavor}`);
  lines.push(`- 平均字数：${report.trends.avgWords}`);
  lines.push('');
  lines.push('## 五类漂移');
  for (const finding of report.findings) {
    lines.push(`- ${icon[finding.severity]} **${finding.kind}**：${finding.message}`);
    for (const sample of finding.samples ?? []) lines.push(`  - ${sample}`);
  }
  lines.push('');
  lines.push('## 蓝图对照');
  lines.push(`- 计划章数：${report.blueprint.plannedChapters}（有目标 ${report.blueprint.chaptersWithGoal}）`);
  lines.push(`- 伏笔：埋 ${report.blueprint.foreshadowStats.setup} / 收 ${report.blueprint.foreshadowStats.payoff} / 逾期 ${report.blueprint.foreshadowStats.overdue}`);
  lines.push(`- 实体引入（前 20）：${report.blueprint.entityIntroductions.map((item) => `第${item.idx}章 ${item.name}`).join('、') || '无'}`);
  return lines.join('\n');
}