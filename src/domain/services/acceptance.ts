import { and, asc, eq, lte } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import {
  chapterBlueprints,
  chapterCosts,
  chapterRevisions,
  changeSets,
  chapters,
  checkpoints,
  entities,
  entityStates,
  foreshadows,
  gateReports,
  notes,
  volumes,
  works,
  workStates,
} from '@/db/schema';
import { consistencyCheck, type ConsistencyIssue } from '@/domain/services/consistency';
import { loadLatestSnapshot } from '@/domain/services/snapshot';
import { detectRepeatedSentences } from '@/domain/rules/repetition';

/**
 * 长篇验收器：把「30 章是否连贯」「各阶段产品纬度是否完整」变成可计算的指标。
 *
 * 设计原则：
 * - **只读**：不写库、不改章节，随时可对任何作品跑一次（成本 0）；
 * - **可解释**：每个指标都给出「实测值 / 阈值 / 是否通过 / 失败样本」，能直接贴进报告；
 * - **分纬度**：指标按流水线阶段归组（协议 → 门禁 → 落地 → 快照 → 摘要 → 一致性 → 质量 → 成本），
 *   任一纬度缺证据即视为该纬度「未交付」，而不是「没测」。
 */

export type MetricStatus = 'pass' | 'warn' | 'fail' | 'missing';

export type Metric = {
  /** 维度标识，如 L3-落地 */
  id: string;
  /** 流水线阶段名，用于分组 */
  phase: string;
  name: string;
  value: string;
  threshold: string;
  status: MetricStatus;
  /** 失败/告警时的样本（最多 5 条），便于定位 */
  samples?: string[];
  /** 口径说明：这个数是怎么算出来的 */
  how: string;
};

export type AcceptanceReport = {
  workId: string;
  workTitle: string;
  generatedAt: number;
  /** 章节数（canonical） */
  landedChapters: number;
  metrics: Metric[];
  /** 按阶段分组的判定：任一 fail → 该阶段 fail；只有 warn → warn */
  phases: { phase: string; status: MetricStatus; metrics: Metric[] }[];
  /** 一致性检查原始输出，供人工复核 */
  consistency: ConsistencyIssue[];
  overall: MetricStatus;
  /** 一句话结论，可直接贴进看板 */
  verdict: string;
};

export type AcceptanceOptions = {
  /** 目标章节数；默认取作品已经落地的最大序号 */
  expectedChapters?: number;
  /** 跨章重复率的告警/失败阈值（8 字 shingle 的全局重合比例） */
  duplicateWarn?: number;
  duplicateFail?: number;
  /** 每章最少字数（低于视为不合格） */
  minWords?: number;
  /** 是否要求重门禁报告存在（真实长跑应存在；mock 快速跑可放宽） */
  requireHeavyGates?: boolean;
};

const SHINGLE = 8;

/** 8 字窗口 shingle：中文按字符切，英文数字按词切，用来衡量跨章复制粘贴式重复。 */
export function shingles(text: string, size = SHINGLE): Set<string> {
  const normalized = text.replace(/[\s\u3000]+/g, '');
  const result = new Set<string>();
  for (let i = 0; i + size <= normalized.length; i += 1) {
    result.add(normalized.slice(i, i + size));
  }
  return result;
}

/** 跨章重复：后一章有多少 8 字窗口在前文出现过（越高越像复用模板）。 */
export function crossChapterOverlap(previous: Set<string>, current: Set<string>): number {
  if (current.size === 0) return 0;
  let hit = 0;
  for (const shingle of current) if (previous.has(shingle)) hit += 1;
  return hit / current.size;
}

export async function acceptanceReport(
  db: AppDb,
  workId: string,
  options: AcceptanceOptions = {}
): Promise<AcceptanceReport> {
  const metrics: Metric[] = [];
  const workRows = await db.select().from(works).where(eq(works.id, workId)).limit(1);
  const work = workRows[0];
  if (!work) {
    throw new Error(`作品不存在：${workId}`);
  }

  const chapterRows = await db
    .select()
    .from(chapters)
    .where(eq(chapters.workId, workId))
    .orderBy(asc(chapters.idx));
  const landed = chapterRows.filter((row) => row.status === 'canonical');
  const expected = options.expectedChapters ?? landed.at(-1)?.idx ?? 0;
  const minWords = options.minWords ?? 300;

  // 正文内容（按 idx 索引）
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

  // ---------- L1 协议 ----------
  const changeRows = await db
    .select({ chapterId: changeSets.chapterId, payloadJson: changeSets.payloadJson, status: changeSets.status })
    .from(changeSets);
  const appliedChanges = changeRows.filter((row) => row.status === 'applied');
  metrics.push({
    id: 'L1-协议',
    phase: 'L1 协议（CHANGES）',
    name: '每章都有已应用的 CHANGES',
    value: `${appliedChanges.length}/${landed.length}`,
    threshold: `= ${landed.length}`,
    status:
      landed.length === 0
        ? 'missing'
        : appliedChanges.length >= landed.length
          ? 'pass'
          : appliedChanges.length > 0
            ? 'warn'
            : 'fail',
    samples: landed
      .filter((chapter) => !appliedChanges.some((row) => row.chapterId === chapter.id))
      .slice(0, 5)
      .map((chapter) => `第${chapter.idx}章无 applied change_set`),
    how: 'change_sets.status = applied 的行数对比 canonical 章节数',
  });

  // ---------- L2 轻门禁 ----------
  const lightReports = await db
    .select({ chapterId: gateReports.chapterId, passed: gateReports.passed })
    .from(gateReports)
    .where(eq(gateReports.phase, 'light'));
  const lightFailed = lightReports.filter((row) => Number(row.passed) === 0).length;
  metrics.push({
    id: 'L2-轻门禁',
    phase: 'L2 轻门禁（G001–G008）',
    name: '轻门禁报告覆盖与打回',
    value: `${lightReports.length} 份报告 / ${lightFailed} 次打回`,
    threshold: `报告 ≥ ${landed.length}`,
    status: landed.length === 0 ? 'missing' : lightReports.length >= landed.length ? 'pass' : 'warn',
    samples: lightFailed > 0 ? [`累计打回 ${lightFailed} 次（自动重写后落地，属正常波动）`] : [],
    how: 'gate_reports.phase=light 的记录数；passed=0 计为一次打回',
  });

  // ---------- L3 重门禁 ----------
  const heavyReports = await db
    .select({ chapterId: gateReports.chapterId, passed: gateReports.passed })
    .from(gateReports)
    .where(eq(gateReports.phase, 'heavy'));
  const heavyPassed = heavyReports.filter((row) => Number(row.passed) === 1).length;
  metrics.push({
    id: 'L3-重门禁',
    phase: 'L3 重门禁（H001–H007）',
    name: '重门禁执行与通过',
    value: `${heavyReports.length} 份报告 / ${heavyPassed} 通过`,
    threshold: options.requireHeavyGates ? `报告 ≥ ${landed.length}` : '报告存在即可',
    status:
      heavyReports.length === 0
        ? options.requireHeavyGates
          ? 'fail'
          : 'warn'
        : heavyPassed === heavyReports.length
          ? 'pass'
          : 'warn',
    how: 'gate_reports.phase=heavy 的记录数；仅在 deferHeavy 打开时产生',
  });

  // ---------- L4 落地 ----------
  const expectedList = Array.from({ length: expected }, (_, index) => index + 1);
  const landedIdxs = landed.map((row) => row.idx);
  const missingIdxs = expectedList.filter((idx) => !landedIdxs.includes(idx));
  const wordCounts = landedIdxs.map((idx) => (contents.get(idx) ?? '').replace(/\s/g, '').length);
  const shortChapters = landed.filter((chapter) => {
    const length = (contents.get(chapter.idx) ?? '').length;
    return length > 0 && length < minWords;
  });
  metrics.push({
    id: 'L4-落地',
    phase: 'L4 落地与序号',
    name: '章节连续落地',
    value: `${landed.length}/${expected}`,
    threshold: `${expected}/${expected} 且序号 1–${expected} 连续`,
    status:
      landed.length === 0
        ? 'missing'
        : missingIdxs.length === 0 && landed.length === expected
          ? 'pass'
          : missingIdxs.length <= Math.max(1, Math.floor(expected * 0.1))
            ? 'warn'
            : 'fail',
    samples: missingIdxs.slice(0, 5).map((idx) => `缺第${idx}章`),
    how: 'chapters.status = canonical 的序号集合与 1..expected 对比',
  });

  metrics.push({
    id: 'L4-字数',
    phase: 'L4 落地与序号',
    name: '每章字数达标',
    value: wordCounts.length > 0 ? `${Math.min(...wordCounts)}–${Math.max(...wordCounts)} 字` : '无正文',
    threshold: `每章 ≥ ${minWords} 字`,
    status: landed.length === 0 ? 'missing' : shortChapters.length === 0 ? 'pass' : 'warn',
    samples: shortChapters.slice(0, 5).map((chapter) => `第${chapter.idx}章 ${(contents.get(chapter.idx) ?? '').length} 字`),
    how: 'canonical revision 正文字符数（去空白）',
  });

  // ---------- L5 快照 ----------
  const snapshot = await loadLatestSnapshot(db, workId);
  metrics.push({
    id: 'L5-快照',
    phase: 'L5 事实快照',
    name: '快照存在且推进到最后落地章',
    value: snapshot.found ? `as_of=${snapshot.asOf}` : '无快照',
    threshold: `as_of = ${landed.at(-1)?.idx ?? 0}`,
    status: !snapshot.found ? 'fail' : snapshot.asOf === (landed.at(-1)?.idx ?? 0) ? 'pass' : 'warn',
    how: 'fact_snapshots 最新一条的 as_of，对比最后 canonical 章序号',
  });

  metrics.push({
    id: 'L5-实体',
    phase: 'L5 事实快照',
    name: '实体进入快照（人物/地点）',
    value: `${snapshot.payload.characters.length} 人 / ${snapshot.payload.locations.length} 地`,
    threshold: '≥1 人物',
    status: snapshot.payload.characters.length > 0 ? 'pass' : 'fail',
    how: '快照 payload.characters / locations 数组长度',
  });

  // ---------- L6 摘要链 ----------
  const digestRows = await db
    .select({ chapterIdx: notes.chapterIdx, content: notes.content })
    .from(notes)
    .where(and(eq(notes.workId, workId), eq(notes.level, 'chapter')))
    .orderBy(asc(notes.chapterIdx));
  const digestIdxs = new Set(digestRows.map((row) => row.chapterIdx ?? -1));
  const missingDigest = landedIdxs.filter((idx) => !digestIdxs.has(idx));
  metrics.push({
    id: 'L6-摘要链',
    phase: 'L6 章摘要链',
    name: '每章都有摘要，供后续章节引用',
    value: `${digestRows.length} 条摘要`,
    threshold: `覆盖 ${landed.length} 章`,
    status: landed.length === 0 ? 'missing' : missingDigest.length === 0 ? 'pass' : 'warn',
    samples: missingDigest.slice(0, 5).map((idx) => `第${idx}章缺摘要`),
    how: 'notes.level=chapter 的 chapterIdx 集合对比已落地章',
  });

  const chainSample = await db
    .select({ chapterIdx: notes.chapterIdx })
    .from(notes)
    .where(and(eq(notes.workId, workId), eq(notes.level, 'chapter'), lte(notes.chapterIdx, expected)))
    .orderBy(asc(notes.chapterIdx));
  metrics.push({
    id: 'L6-可回溯',
    phase: 'L6 章摘要链',
    name: '摘要按章序号可顺序回溯',
    value: `${chainSample.length} 条有序`,
    threshold: '严格递增',
    status:
      chainSample.length < 2
        ? 'warn'
        : chainSample.every((row, index) => index === 0 || (row.chapterIdx ?? 0) > (chainSample[index - 1].chapterIdx ?? 0))
          ? 'pass'
          : 'fail',
    how: '按 chapterIdx 升序后检查严格递增',
  });

  // ---------- L7 一致性（N001–N005） ----------
  const issues = await consistencyCheck(db, workId);
  const errors = issues.filter((issue) => issue.severity === 'error');
  const warnings = issues.filter((issue) => issue.severity === 'warning');
  metrics.push({
    id: 'L7-一致性',
    phase: 'L7 跨章一致性（N001–N005）',
    name: '无 error 级一致性问题',
    value: `${errors.length} error / ${warnings.length} warning`,
    threshold: '0 error（warning 可接受）',
    status: errors.length === 0 ? (warnings.length === 0 ? 'pass' : 'warn') : 'fail',
    samples: [...errors, ...warnings].slice(0, 5).map((issue) => `${issue.code} ${issue.message}`),
    how: 'consistencyCheck()：N001 称谓 / N002 时间线 / N003 伏笔前置 / N004 逾期 / N005 快照实体',
  });

  // ---------- L8 时间线 ----------
  const timelineRows = await db
    .select()
    .from(workStates)
    .where(and(eq(workStates.workId, workId), eq(workStates.key, 'timeline')))
    .orderBy(asc(workStates.chapterIdx));
  let monotonic = true;
  let lastDay = -Infinity;
  for (const row of timelineRows) {
    let value: { day?: number } = {};
    try {
      value = JSON.parse(row.valueJson) as { day?: number };
    } catch {
      value = {};
    }
    if (typeof value.day === 'number') {
      if (value.day < lastDay) monotonic = false;
      lastDay = Math.max(lastDay, value.day);
    }
  }
  metrics.push({
    id: 'L8-时间线',
    phase: 'L8 时间线推进',
    name: '故事时间只进不退',
    value: `${timelineRows.length} 条记录 / 当前第 ${lastDay === -Infinity ? 0 : lastDay} 日`,
    threshold: 'day 单调不减',
    status: timelineRows.length === 0 ? 'missing' : monotonic ? 'pass' : 'fail',
    how: 'work_states.key=timeline 按章排序后检查 day 单调',
  });

  // ---------- L9 实体成长 ----------
  const entityRows = await db.select().from(entities).where(eq(entities.workId, workId));
  const firstIdxs = entityRows.map((row) => row.firstChapterIdx ?? 0).filter((idx) => idx > 0);
  const stateRows = await db
    .select({ chapterIdx: entityStates.chapterIdx })
    .from(entityStates);
  const stateIdxs = new Set(stateRows.map((row) => row.chapterIdx));
  metrics.push({
    id: 'L9-实体',
    phase: 'L9 实体与状态成长',
    name: '实体随章节引入、状态按章累积',
    value: `${entityRows.length} 个实体 / ${stateRows.length} 条状态`,
    threshold: '实体 ≥1 且状态覆盖 ≥ 80% 章节',
    status:
      entityRows.length === 0
        ? 'fail'
        : landed.length === 0
          ? 'warn'
          : stateIdxs.size / landed.length >= 0.8
            ? 'pass'
            : 'warn',
    samples: [...stateIdxs].sort((a, b) => a - b).length > 0 ? [] : ['没有任何 entity_states 记录'],
    how: 'entities 行数；entity_states 覆盖的章序号占已落地章的比例',
  });

  metrics.push({
    id: 'L9-引入序',
    phase: 'L9 实体与状态成长',
    name: '新实体引入顺序合理',
    value: `${firstIdxs.length} 个有首次出场章`,
    threshold: 'firstChapterIdx 落在 1..expected',
    status:
      firstIdxs.length === 0
        ? 'warn'
        : firstIdxs.every((idx) => idx >= 1 && idx <= expected)
          ? 'pass'
          : 'warn',
    how: 'entities.first_chapter_idx 范围检查',
  });

  // ---------- L10 伏笔 ----------
  const foreshadowRows = await db.select().from(foreshadows).where(eq(foreshadows.workId, workId));
  // 口径与漂移报告一致：有埋设章且未回收 = 埋；paid 才算回收
  const paid = foreshadowRows.filter((row) => row.status === 'paid');
  const pending = foreshadowRows.filter(
    (row) => row.setupChapterIdx != null && row.status !== 'paid' && row.status !== 'dropped'
  );
  const payoffWithoutSetup = paid.filter((row) => row.setupChapterIdx == null);
  const overdue = pending.filter((row) => expected - (row.setupChapterIdx ?? 0) >= 10);
  metrics.push({
    id: 'L10-伏笔',
    phase: 'L10 伏笔闭环',
    name: '伏笔埋设/回收配对',
    value: `${pending.length} 条未收 / ${paid.length} 条已收 / ${overdue.length} 条逾期`,
    threshold: '回收必须有埋设章；埋了 10 条以上却 0 回收 → fail',
    status:
      foreshadowRows.length === 0
        ? 'warn'
        : payoffWithoutSetup.length > 0
          ? 'fail'
          : pending.length >= 10 && paid.length === 0
            ? 'fail'
            : overdue.length > 0 || (pending.length > 0 && paid.length === 0)
              ? 'warn'
              : 'pass',
    samples: [...payoffWithoutSetup, ...overdue]
      .slice(0, 5)
      .map((row) => `${row.code} 埋于第${row.setupChapterIdx ?? '?'}章，状态 ${row.status}`),
    how: 'foreshadows：有 setup_chapter_idx 且 status≠paid 计为未回收；已收 = status=paid',
  });

  // ---------- L11 文本质量 ----------
  const overlaps: { idx: number; ratio: number }[] = [];
  let previous = new Set<string>();
  for (const idx of landedIdxs.sort((a, b) => a - b)) {
    const current = shingles(contents.get(idx) ?? '');
    if (previous.size > 0) overlaps.push({ idx, ratio: crossChapterOverlap(previous, current) });
    previous = current;
  }
  const worstOverlap = overlaps.reduce((worst, item) => (item.ratio > worst.ratio ? item : worst), {
    idx: 0,
    ratio: 0,
  });
  const duplicateWarn = options.duplicateWarn ?? 0.12;
  const duplicateFail = options.duplicateFail ?? 0.3;
  metrics.push({
    id: 'L11-跨章重复',
    phase: 'L11 文本质量',
    name: '相邻章 8 字窗口重复率',
    value: `最高 ${(worstOverlap.ratio * 100).toFixed(1)}%（第${worstOverlap.idx}章）`,
    threshold: `告警 >${(duplicateWarn * 100).toFixed(0)}%，失败 >${(duplicateFail * 100).toFixed(0)}%`,
    status:
      overlaps.length === 0
        ? 'missing'
        : worstOverlap.ratio >= duplicateFail
          ? 'fail'
          : worstOverlap.ratio >= duplicateWarn
            ? 'warn'
            : 'pass',
    samples: overlaps
      .filter((item) => item.ratio >= duplicateWarn)
      .slice(0, 5)
      .map((item) => `第${item.idx}章 ${(item.ratio * 100).toFixed(1)}%`),
    how: '把正文压成 8 字窗口集合，算后一章窗口在前一章出现过的比例（越高越像套模板）',
  });

  const intraRepeat = landedIdxs
    .map((idx) => ({ idx, repeats: detectRepeatedSentences(contents.get(idx) ?? '', { limit: 3 }) }))
    .filter((item) => item.repeats.length > 0);
  metrics.push({
    id: 'L11-句内重复',
    phase: 'L11 文本质量',
    name: '章内重复句',
    value: `${intraRepeat.length}/${landed.length} 章有完全重复句`,
    threshold: '≤ 20% 章节',
    status: landed.length === 0 ? 'missing' : intraRepeat.length / landed.length <= 0.2 ? 'pass' : 'warn',
    samples: intraRepeat.slice(0, 3).map((item) => `第${item.idx}章：${item.repeats[0]?.phrase.slice(0, 20)}…`),
    how: 'detectRepeatedSentences（≥10 字的完全重复句）',
  });

  // ---------- L12 成本 ----------
  const costRows = await db.select().from(chapterCosts).where(eq(chapterCosts.workId, workId));
  const outputTokens = costRows.reduce((sum, row) => sum + row.outputTokens, 0);
  const avgAttempts = costRows.length
    ? costRows.reduce((sum, row) => sum + row.attempts, 0) / costRows.length
    : 0;
  const slowest = costRows.reduce((worst, row) => (row.durationMs > worst.durationMs ? row : worst), {
    durationMs: 0,
    chapterIdx: 0,
  });
  metrics.push({
    id: 'L12-成本',
    phase: 'L12 成本',
    name: '逐章成本落库',
    value: `${costRows.length} 章 / ${outputTokens.toLocaleString('zh-CN')} 输出 tokens`,
    threshold: '每章一条记录',
    status: costRows.length === 0 ? 'missing' : costRows.length >= landed.length ? 'pass' : 'warn',
    how: 'chapter_costs 行数对比 canonical 章数',
  });

  metrics.push({
    id: 'L12-效率',
    phase: 'L12 成本',
    name: '平均尝试次数与最慢章',
    value: `平均 ${avgAttempts.toFixed(2)} 次 / 最慢第${slowest.chapterIdx}章 ${Math.round(slowest.durationMs / 1000)}s`,
    threshold: '平均 ≤ 2 次',
    status: costRows.length === 0 ? 'missing' : avgAttempts <= 2 ? 'pass' : 'warn',
    how: 'chapter_costs.attempts 均值、duration_ms 最大值',
  });

  // ---------- L13 检查点 ----------
  const checkpointRows = await db.select().from(checkpoints).where(eq(checkpoints.workId, workId));
  metrics.push({
    id: 'L13-检查点',
    phase: 'L13 可回滚',
    name: '检查点存在（写坏可回滚）',
    value: `${checkpointRows.length} 个检查点`,
    threshold: '≥1（pre_generate 或 post_land）',
    status: checkpointRows.length > 0 ? 'pass' : 'warn',
    how: 'checkpoints 表按 work_id 计数',
  });

  // ---------- L0 蓝图骨架（长篇能否支撑 500 章的结构证据） ----------
  const volumeRows = await db
    .select({ id: volumes.id, idx: volumes.idx, title: volumes.title, arcGoal: volumes.arcGoal })
    .from(volumes)
    .orderBy(asc(volumes.idx));
  const blueprintRows = await db
    .select({ chapterId: chapterBlueprints.chapterId, goal: chapterBlueprints.goal })
    .from(chapterBlueprints);
  const chapterGoal = new Map(blueprintRows.map((row) => [row.chapterId, row.goal ?? '']));
  const planned = chapterRows.filter((row) => chapterGoal.has(row.id));
  const thinGoals = planned.filter((row) => (chapterGoal.get(row.id) ?? '').trim().length < 12);

  metrics.push({
    id: 'L0-分卷',
    phase: 'L0 蓝图骨架',
    name: '分卷划分覆盖全部章节',
    value: `${volumeRows.length} 卷 / 覆盖 ${planned.length} 章`,
    threshold: '≥1 卷，且每卷有目标',
    status:
      volumeRows.length === 0
        ? planned.length > 0
          ? 'fail'
          : 'missing'
        : volumeRows.every((row) => (row.arcGoal ?? '').trim().length > 0)
          ? 'pass'
          : 'warn',
    how: 'volumes 行数；arc_goal 不能为空',
  });

  metrics.push({
    id: 'L0-章目标',
    phase: 'L0 蓝图骨架',
    name: '每章都有蓝图目标，且不是一句话敷衍',
    value: `${planned.length} 章有蓝图 / ${thinGoals.length} 章目标过短`,
    threshold: '覆盖全部章节且目标 ≥12 字',
    status:
      planned.length === 0
        ? 'missing'
        : planned.length < chapterRows.length
          ? 'warn'
          : thinGoals.length / planned.length > 0.2
            ? 'warn'
            : 'pass',
    samples: thinGoals.slice(0, 5).map((row) => `第${row.idx}章「${chapterGoal.get(row.id)}」`),
    how: 'chapter_blueprints.goal 长度 < 12 视为敷衍；过短占比 >20% 告警',
  });

  const titled = chapterRows.filter((row) => (row.title ?? '').trim().length > 0);
  const duplicateTitles = new Map<string, number>();
  for (const row of titled) {
    const key = (row.title ?? '').trim();
    duplicateTitles.set(key, (duplicateTitles.get(key) ?? 0) + 1);
  }
  const dupCount = [...duplicateTitles.entries()].filter(([, count]) => count > 1);
  metrics.push({
    id: 'L0-章名',
    phase: 'L0 蓝图骨架',
    name: '章名唯一（长篇里撞名会让读者迷惑）',
    value: `${dupCount.length} 组重名`,
    threshold: '0 组',
    status: titled.length === 0 ? 'missing' : dupCount.length === 0 ? 'pass' : 'warn',
    samples: dupCount.slice(0, 5).map(([title, count]) => `「${title}」×${count}`),
    how: '按 title 分组计数；>1 即重名',
  });

  // ---------- L0 命名一致性（防幻觉）：目标/标题里出现的人名必须是主角或已登记实体 ----------
  const protagonist = (work.protagonist ?? '').trim();
  const entityRowsForNames = await db
    .select({ name: entities.name, aliasesJson: entities.aliasesJson })
    .from(entities)
    .where(eq(entities.workId, workId));
  const knownNames = new Set(entityRowsForNames.map((row) => row.name));
  // 别名也算已登记：否则「李秀兰」这种别名会被当成未登记人名
  for (const row of entityRowsForNames) {
    try {
      for (const alias of JSON.parse(row.aliasesJson ?? '[]') as string[]) {
        if (typeof alias === 'string' && alias.length >= 2) knownNames.add(alias);
      }
    } catch {
      // 坏 JSON 忽略
    }
  }
  // 中文人名常见姓氏，用于把「动词短语」与「人名」分开
  const SURNAMES = '王李张刘陈杨黄赵吴周徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤';
  const namePattern = new RegExp(
    `([${SURNAMES}][\\u4e00-\\u9fa5]{1,2})(?=在|把|将|从|向|对|被|给|和|与|说|问|发现|看见|找|拦|走|站|坐|拿|带)`,
    'g'
  );
  // 非人名后缀：用来过滤「方向」「线索」「张家」「张父」这类误报
  const NON_PERSON = new Set([
    '方向', '线索', '身份', '家人', '家长', '父', '母', '妻', '子', '手', '面', '法', '式',
    '的', '了', '在', '把', '将', '从', '向', '对', '被', '给', '和', '与',
  ]);
  const unknownNames = new Map<string, number>();
  // 补一条更松的规则：句首的「姓氏+名」也计入（「林昭夜里翻看账本」这种没有介词的情况）
  const sentenceStartPattern = new RegExp(`(?:^|[，。；：、\\s])([${SURNAMES}][\\u4e00-\\u9fa5]{1,2})(?=[^\\u4e00-\\u9fa5]|[\\u4e00-\\u9fa5]{2,})`, 'g');
  for (const row of chapterRows) {
    const text = `${row.title ?? ''}${chapterGoal.get(row.id) ?? ''}`;
    for (const match of text.matchAll(sentenceStartPattern)) {
      const name = match[1];
      if (protagonist && name.includes(protagonist)) continue;
      if ([...knownNames].some((known) => known === name || known.startsWith(name.slice(0, 2)))) continue;
      if (NON_PERSON.has(name.slice(1))) continue;
      if (/^[家父妻母子]/.test(name.slice(1))) continue;
      if (/的$/.test(name)) continue;
      if (name.length < 2) continue;
      unknownNames.set(name, (unknownNames.get(name) ?? 0) + 1);
    }
    for (const match of text.matchAll(namePattern)) {
      const name = match[1];
      // 含主角名的片段（如「向陈默」）是正则跨词误捕，直接跳过
      if (protagonist && name.includes(protagonist)) continue;
      if ([...knownNames].some((known) => known === name || known.startsWith(name.slice(0, 2)))) continue;
      if (NON_PERSON.has(name.slice(1))) continue;
      if (/^[家父妻母子]/.test(name.slice(1))) continue;
      if (/的$/.test(name)) continue;
      unknownNames.set(name, (unknownNames.get(name) ?? 0) + 1);
    }
  }
  // 只把「重复出现 ≥3 次」的当作可能的幻觉人名；单次出现多是行文用词。
  // 另外：发生在「已落地章之后」的人名可能是后续卷的正常新角色（如第 378 章的赵工），
  // 只要不是主角名被替换，就不算幻觉——这里用「是否落在已写区间」区分。
  const landedMax = landed.at(-1)?.idx ?? 0;
  // 判断「未登记名」是否真的在正文里被用过（用过的才是漏登记的真人物；
  // 一次没用过的多是后续卷的正常新角色）
  const textology = new Map<string, number>();
  const landedContent = [...contents.values()].join('\n');
  for (const [name] of unknownNames) {
    textology.set(name, landedContent.split(name).length - 1);
  }
  const suspiciousNames = [...unknownNames.entries()].filter(
    ([name, count]) => count >= 2 && (textology.get(name) ?? 0) > 0
  );
  void landedMax;
  metrics.push({
    id: 'L0-命名',
    phase: 'L0 蓝图骨架',
    name: '蓝图里的人名都已登记（防幻觉）',
    value: `${suspiciousNames.length} 个疑似未登记人名（≥2 次）`,
    threshold: '0 个',
    status: suspiciousNames.length === 0 ? 'pass' : suspiciousNames.length <= 2 ? 'warn' : 'fail',
    samples: suspiciousNames
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([name, count]) => {
        const firstIdx = chapterRows.find((row) =>
          `${row.title ?? ''}${chapterGoal.get(row.id) ?? ''}`.includes(name)
        )?.idx;
        return `「${name}」在蓝图出现 ${count} 次（正文 ${textology.get(name) ?? 0} 次），首次在第 ${firstIdx ?? '?'} 章`;
      }),
    how: '从标题与目标抽「姓氏+名」主语位置的人名，排除主角名/已知实体/别名/非人名后缀；只把「蓝图出现 ≥2 次且正文也用过」的报为漏登记（未到场的新角色不算）',
  });

  // ---------- 汇总 ----------
  const phasesMap = new Map<string, Metric[]>();
  for (const metric of metrics) {
    const list = phasesMap.get(metric.phase) ?? [];
    list.push(metric);
    phasesMap.set(metric.phase, list);
  }
  const phases = [...phasesMap.entries()].map(([phase, list]) => ({
    phase,
    metrics: list,
    status: worstStatus(list.map((item) => item.status)),
  }));

  const overall = worstStatus(metrics.map((item) => item.status));
  const failed = metrics.filter((item) => item.status === 'fail');
  const warnList = metrics.filter((item) => item.status === 'warn');
  const verdict =
    overall === 'pass'
      ? `通过：${landed.length} 章连贯，全部 ${metrics.length} 项指标达标`
      : overall === 'warn'
        ? `基本通过：${landed.length} 章，${warnList.length} 项告警（${warnList.map((m) => m.name).join('、')}）`
        : `未通过：${failed.length} 项失败（${failed.map((m) => m.name).join('、')}）`;

  return {
    workId,
    workTitle: work.title,
    generatedAt: Date.now(),
    landedChapters: landed.length,
    metrics,
    phases,
    consistency: issues,
    overall,
    verdict,
  };
}

function worstStatus(list: MetricStatus[]): MetricStatus {
  if (list.includes('fail')) return 'fail';
  if (list.includes('missing')) return 'missing';
  if (list.includes('warn')) return 'warn';
  return 'pass';
}

/** 人类可读的报告（Markdown），可直接贴进 docs/reports 或看板。 */
export function formatAcceptanceReport(report: AcceptanceReport): string {
  const icon: Record<MetricStatus, string> = {
    pass: '✅',
    warn: '⚠️',
    fail: '❌',
    missing: '❔',
  };
  const lines: string[] = [];
  lines.push(`# 长篇验收报告 · ${report.workTitle}`);
  lines.push('');
  lines.push(`- 作品：\`${report.workId}\``);
  lines.push(`- 生成时间：${new Date(report.generatedAt).toLocaleString('zh-CN', { hour12: false })}`);
  lines.push(`- 已落地：${report.landedChapters} 章`);
  lines.push(`- 结论：${icon[report.overall]} ${report.verdict}`);
  lines.push('');
  lines.push('| 阶段 | 判定 | 指标 | 实测 | 阈值 |');
  lines.push('|---|---|---|---|---|');
  for (const phase of report.phases) {
    for (const metric of phase.metrics) {
      lines.push(
        `| ${phase.phase} | ${icon[phase.status]} | ${metric.name} | ${metric.value} | ${metric.threshold} |`
      );
    }
  }
  const problems = report.metrics.filter((metric) => metric.status === 'fail' || metric.status === 'warn');
  if (problems.length > 0) {
    lines.push('');
    lines.push('## 需要关注');
    for (const metric of problems) {
      lines.push(`- ${icon[metric.status]} **${metric.name}**：${metric.value}（阈值 ${metric.threshold}）`);
      for (const sample of metric.samples ?? []) lines.push(`  - ${sample}`);
    }
  }
  lines.push('');
  lines.push('## 指标口径');
  for (const metric of report.metrics) {
    lines.push(`- **${metric.name}**：${metric.how}`);
  }
  return lines.join('\n');
}

/** 只看失败/告警，用于 CI 断言输出。 */
export function summarizeProblems(report: AcceptanceReport): string[] {
  return report.metrics
    .filter((metric) => metric.status === 'fail' || metric.status === 'missing')
    .map((metric) => `${metric.status.toUpperCase()} ${metric.name}: ${metric.value}`);
}