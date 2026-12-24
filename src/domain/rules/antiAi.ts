export type AntiAiRulebook = {
  banned_words: readonly string[];
  banned_patterns: readonly { id: string; pattern: string }[];
  /** 可选阈值配置；只被门禁读取，不参与打分。 */
  thresholds?: { light_warn?: number; heavy_max?: number };
};

export type AntiAiHit = {
  ruleId: string;
  kind: 'word' | 'pattern';
  index: number;
  excerpt: string;
};

export type AntiAiResult = {
  total: number;
  hits: AntiAiHit[];
  byRule: Record<string, number>;
};

/**
 * 纯本地统计：禁用词逐个计数，句式按正则扫描。
 * 同一段文字多次评分结果必须一致，不含随机性与网络调用。
 */
export function scoreAntiAi(text: string, rulebook: AntiAiRulebook): AntiAiResult {
  const hits: AntiAiHit[] = [];
  const byRule: Record<string, number> = {};

  for (const word of rulebook.banned_words) {
    if (!word) continue;
    const ruleId = `word:${word}`;
    let from = 0;
    while (true) {
      const index = text.indexOf(word, from);
      if (index === -1) break;
      hits.push({ ruleId, kind: 'word', index, excerpt: word });
      byRule[ruleId] = (byRule[ruleId] ?? 0) + 1;
      from = index + word.length;
    }
  }

  for (const rule of rulebook.banned_patterns) {
    const regex = new RegExp(rule.pattern, 'g');
    let match = regex.exec(text);
    while (match !== null) {
      if (match[0].length === 0) {
        regex.lastIndex += 1;
      } else {
        hits.push({ ruleId: rule.id, kind: 'pattern', index: match.index, excerpt: match[0] });
        byRule[rule.id] = (byRule[rule.id] ?? 0) + 1;
      }
      match = regex.exec(text);
    }
  }

  hits.sort((a, b) => a.index - b.index);
  return { total: hits.length, hits, byRule };
}

export function topRules(byRule: Record<string, number>, limit = 5): string[] {
  return Object.entries(byRule)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([ruleId, count]) => `${ruleId}(${count})`);
}

/** 润色是否真的降了 AI 味：命中数必须严格下降，且不超过阈值。 */
export function polishImproved(
  draft: AntiAiResult,
  polished: AntiAiResult,
  maxHits: number
): boolean {
  return polished.total < draft.total && polished.total <= maxHits;
}