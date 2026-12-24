/**
 * AI 味统计检测（补充词表规则）。
 *
 * 背景：100 章实测显示，词表规则（9 个禁用词 + 3 个句式）召回极低——
 * 27.9 万字只命中 3–4 次，等于「从没接近告警线」。但真正的 AI 味是**分布特征**：
 *   - 句长过于均匀（人写长短句交错，AI 倾向每句 20–25 字）；
 *   - 四字词组密度过高（「缓缓地」「深深地」式堆叠）；
 *   - 比喻模板重复（「像…一样」「仿佛…」高频）；
 *   - 段首句结构雷同（连续多段以同一句式起头）。
 *
 * 这里只做**可解释的统计量**，阈值来自真实 150 章基线，避免拍脑袋。
 */

/** AI 高频套话模板（比单个禁用词更能代表 AI 味）。 */
export const CLICHE_PATTERNS = [
  /眼中闪过(一丝|一抹)/g,
  /(微微|缓缓|轻轻|深深)(地)?[一了]/g,
  /(这一刻|此时此刻)[，,]/g,
  /(心中|心头)一(震|颤|紧)/g,
  /仿佛(一切|所有|什么都)/g,
  /(顿时|瞬间)(明白|清晰|懂)/g,
  /不禁[一]/g,
];

export type StyleStats = {
  /** 句数 */
  sentences: number;
  /** 平均句长（字符） */
  avgSentenceLength: number;
  /** 句长标准差 */
  sentenceStdDev: number;
  /** 变异系数 = 标准差 / 平均（人写通常 0.5–0.9，AI 常 <0.4） */
  variationCoefficient: number;
  /** 四字词组密度（每千字） */
  idiomPerK: number;
  /** 比喻标记密度（每千字）：像/仿佛/如同/好似/犹如 */
  similePerK: number;
  /** 段首同构率：连续段落以相同两字起头的比例 */
  paragraphOpenRepeatRatio: number;
  /** 排比连用：连续 3 句以上长度差 ≤2 字 */
  parallelRunRatio: number;
  /** 套话模板命中次数 */
  clicheCount: number;
  /** 套话密度（每千字） */
  clichePerK: number;
};

export type StyleStatResult = {
  stats: StyleStats;
  /** 逐项判定 */
  signals: { name: string; value: string; threshold: string; ok: boolean }[];
  /** 0–100，越高越像 AI */
  aiScore: number;
};

/** 真实 150 章基线（见 docs/23 §AI 味升级） */
export const STYLE_BASELINE = {
  variationCoefficient: { min: 0.45, ideal: 0.67 },
  idiomPerK: { max: 140, ideal: 90 },
  similePerK: { max: 4, ideal: 1.3 },
  paragraphOpenRepeatRatio: { max: 0.35 },
  parallelRunRatio: { max: 0.2 },
} as const;

function splitSentences(text: string): string[] {
  return text
    .split(/[。！？!?…]+/)
    .map((item) => item.replace(/\s/g, '').trim())
    .filter((item) => item.length > 0);
}

function splitParagraphs(text: string): string[] {
  return text
    .split(/\n+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function computeStyleStats(text: string): StyleStats {
  const clean = text.replace(/\s/g, '');
  const sentences = splitSentences(text);
  const lengths = sentences.map((item) => item.length);
  const count = Math.max(1, lengths.length);
  const avg = lengths.reduce((sum, item) => sum + item, 0) / count;
  const variance = lengths.reduce((sum, item) => sum + (item - avg) ** 2, 0) / count;
  const stdDev = Math.sqrt(variance);
  const charsPerK = Math.max(1, clean.length / 1000);

  // 四字词组：连续 4 个汉字紧跟标点（粗略但稳定）
  const idioms = (clean.match(/[\u4e00-\u9fa5]{4}(?=[，。；：！？、])/g) ?? []).length;
  const similes = (clean.match(/像|仿佛|如同|好似|犹如/g) ?? []).length;

  // 段首同构：连续两段以上以相同两字起头
  const paragraphs = splitParagraphs(text);
  let sameOpen = 0;
  for (let i = 1; i < paragraphs.length; i += 1) {
    const prev = paragraphs[i - 1].slice(0, 2);
    const curr = paragraphs[i].slice(0, 2);
    if (prev.length === 2 && prev === curr) sameOpen += 1;
  }
  const paragraphOpenRepeatRatio = paragraphs.length > 1 ? sameOpen / (paragraphs.length - 1) : 0;

  // 排比连用：连续 3 句长度差 ≤2
  let parallel = 0;
  let run = 1;
  for (let i = 1; i < lengths.length; i += 1) {
    if (Math.abs(lengths[i] - lengths[i - 1]) <= 2) {
      run += 1;
      if (run === 3) parallel += 1;
    } else {
      run = 1;
    }
  }
  const parallelRunRatio = lengths.length > 2 ? parallel / (lengths.length - 2) : 0;

  let clicheCount = 0;
  for (const pattern of CLICHE_PATTERNS) {
    clicheCount += (clean.match(pattern) ?? []).length;
  }

  return {
    sentences: lengths.length,
    avgSentenceLength: Number(avg.toFixed(1)),
    sentenceStdDev: Number(stdDev.toFixed(1)),
    variationCoefficient: Number((stdDev / Math.max(1, avg)).toFixed(2)),
    idiomPerK: Number((idioms / charsPerK).toFixed(1)),
    similePerK: Number((similes / charsPerK).toFixed(1)),
    paragraphOpenRepeatRatio: Number(paragraphOpenRepeatRatio.toFixed(2)),
    parallelRunRatio: Number(parallelRunRatio.toFixed(2)),
    clicheCount,
    clichePerK: Number((clicheCount / charsPerK).toFixed(1)),
  };
}

/** 判定 + 打分。分数越高越像 AI；>=60 视为需要润色。 */
export function scoreStyle(text: string): StyleStatResult {
  const stats = computeStyleStats(text);
  const clean = text.replace(/\s/g, '');
  const shortText = clean.length < 500;
  const signals: StyleStatResult['signals'] = [];
  let score = 0;

  // 1) 句长过于均匀：变异系数低于下限
  const cvOk = stats.variationCoefficient >= STYLE_BASELINE.variationCoefficient.min;
  signals.push({
    name: '句长变化',
    value: `变异系数 ${stats.variationCoefficient}（均长 ${stats.avgSentenceLength}，标准差 ${stats.sentenceStdDev}）`,
    threshold: `≥ ${STYLE_BASELINE.variationCoefficient.min}`,
    ok: cvOk,
  });
  if (!cvOk) {
    // 陡峭扣分：cv 是 AI 味最强的单一信号。
    // cv < 0.25（几乎每句一样长）→ 扣满 45；0.25–0.45 → 线性 15–45
    const { min } = STYLE_BASELINE.variationCoefficient;
    if (stats.variationCoefficient <= 0.25) score += 45;
    else score += Math.round(15 + ((min - stats.variationCoefficient) / (min - 0.25)) * 30);
  }

  // 2) 四字词组过密（短文本按绝对次数：每 100 字超过 14 个四字词才算密）
  const idiomCount = (clean.match(/[\u4e00-\u9fa5]{4}(?=[，。；：！？、])/g) ?? []).length;
  const idiomOk = shortText ? idiomCount <= 14 : stats.idiomPerK <= STYLE_BASELINE.idiomPerK.max;
  signals.push({
    name: '四字词组密度',
    value: shortText ? `${idiomCount} 处（短文本按次数）` : `${stats.idiomPerK}/千字`,
    threshold: shortText ? '≤ 14 处' : `≤ ${STYLE_BASELINE.idiomPerK.max}`,
    ok: idiomOk,
  });
  if (!idiomOk) {
    score += shortText
      ? Math.min(20, (idiomCount - 14) * 5)
      : Math.min(20, Math.round((stats.idiomPerK - STYLE_BASELINE.idiomPerK.max) / 5));
  }

  // 3) 比喻模板过密（短文本密度会放大，低于 500 字时按绝对次数判定）
  const simileCount = (clean.match(/像|仿佛|如同|好似|犹如/g) ?? []).length;
  const simileOk = shortText ? simileCount <= 2 : stats.similePerK <= STYLE_BASELINE.similePerK.max;
  signals.push({
    name: '比喻标记密度',
    value: shortText ? `${simileCount} 处（短文本按次数）` : `${stats.similePerK}/千字`,
    threshold: shortText ? '≤ 2 处' : `≤ ${STYLE_BASELINE.similePerK.max}`,
    ok: simileOk,
  });
  if (!simileOk) {
    score += shortText
      ? Math.min(20, (simileCount - 2) * 6)
      : Math.min(20, Math.round((stats.similePerK - STYLE_BASELINE.similePerK.max) * 4));
  }

  // 4) 段首同构
  const openOk = stats.paragraphOpenRepeatRatio <= STYLE_BASELINE.paragraphOpenRepeatRatio.max;
  signals.push({
    name: '段首同构率',
    value: `${(stats.paragraphOpenRepeatRatio * 100).toFixed(0)}%`,
    threshold: `≤ ${STYLE_BASELINE.paragraphOpenRepeatRatio.max * 100}%`,
    ok: openOk,
  });
  if (!openOk) score += Math.min(15, Math.round((stats.paragraphOpenRepeatRatio - STYLE_BASELINE.paragraphOpenRepeatRatio.max) * 40));

  // 5) 排比连用
  const parallelOk = stats.parallelRunRatio <= STYLE_BASELINE.parallelRunRatio.max;
  signals.push({
    name: '排比连用率',
    value: `${(stats.parallelRunRatio * 100).toFixed(0)}%`,
    threshold: `≤ ${STYLE_BASELINE.parallelRunRatio.max * 100}%`,
    ok: parallelOk,
  });
  if (!parallelOk) score += Math.min(15, Math.round((stats.parallelRunRatio - STYLE_BASELINE.parallelRunRatio.max) * 30));

  // 6) 套话模板（最强的 AI 指纹：单看词表抓不到，但句式模板很容易命中）
  const clicheOk = shortText ? stats.clicheCount <= 2 : stats.clichePerK <= 3;
  signals.push({
    name: '套话模板',
    value: shortText ? `${stats.clicheCount} 处` : `${stats.clichePerK}/千字`,
    threshold: shortText ? '≤ 2 处' : '≤ 3/千字',
    ok: clicheOk,
  });
  if (!clicheOk) {
    score += shortText
      ? Math.min(35, (stats.clicheCount - 2) * 9)
      : Math.min(35, Math.round((stats.clichePerK - 3) * 5));
  }

  return { stats, signals, aiScore: Math.min(100, score) };
}
