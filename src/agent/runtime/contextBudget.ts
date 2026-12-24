export type SectionPriority = 'protected' | 'trim' | 'compressible';

export type ContextSection = {
  key: string;
  title: string;
  content: string;
  /**
   * protected：永不裁剪，超预算只标记；
   * trim：预算不足时截断但不丢弃（事实快照类）；
   * compressible：预算不足时截断，再不够就整段丢弃（前情摘要、上一章尾部）。
   */
  priority: SectionPriority;
};

export type ContextBudgetInput = {
  sections: ContextSection[];
  contextWindow: number;
  reservedForOutput: number;
  overhead?: number;
};

export type ContextBudgetResult = {
  text: string;
  estimatedTokens: number;
  budget: number;
  overBudget: boolean;
  sections: {
    key: string;
    tokens: number;
    included: boolean;
    truncated: boolean;
  }[];
  dropped: string[];
};

/**
 * 粗估：中文一字约一 token，其余按四字符一 token。
 * 只用于决策裁剪，不用于计费。
 */
export function estimateTokens(text: string): number {
  let cjk = 0;
  for (const char of text) {
    if (char >= '\u4e00' && char <= '\u9fff') cjk += 1;
  }
  return cjk + Math.ceil((text.length - cjk) / 4);
}

function render(section: ContextSection): string {
  return `## ${section.title}\n${section.content}`;
}

/**
 * 按优先级三趟装入：protected 全留，trim 保底截断，compressible 装不下就丢。
 * 同一优先级内保持传入顺序。
 */
export function assembleContext(input: ContextBudgetInput): ContextBudgetResult {
  const overhead = input.overhead ?? 400;
  const budget = Math.max(0, input.contextWindow - input.reservedForOutput - overhead);
  const parts: string[] = [];
  const sections: ContextBudgetResult['sections'] = [];
  const dropped: string[] = [];
  let used = 0;
  let overBudget = false;

  const ordered = (['protected', 'trim', 'compressible'] as const).flatMap((priority) =>
    input.sections.filter((section) => section.priority === priority)
  );

  for (const section of ordered) {
    const body = render(section);
    const tokens = estimateTokens(body) + 8;

    if (section.priority === 'protected') {
      parts.push(body);
      used += tokens;
      sections.push({ key: section.key, tokens, included: true, truncated: false });
      if (used > budget) overBudget = true;
      continue;
    }

    const remaining = budget - used;
    if (remaining <= 0) {
      if (section.priority === 'trim') {
        // 快照即使没有剩余预算也保留开头一小段，避免模型完全失去事实锚点。
        const content = section.content.slice(0, 160);
        parts.push(`## ${section.title}\n${content}…`);
        const kept = estimateTokens(content) + 16;
        used += kept;
        sections.push({ key: section.key, tokens: kept, included: true, truncated: true });
        overBudget = true;
      } else {
        dropped.push(section.key);
        sections.push({ key: section.key, tokens, included: false, truncated: false });
      }
      continue;
    }

    if (tokens <= remaining) {
      parts.push(body);
      used += tokens;
      sections.push({ key: section.key, tokens, included: true, truncated: false });
      continue;
    }

    const keep = Math.max(0, remaining - 16);
    const content = section.content.slice(0, keep);
    parts.push(`## ${section.title}\n${content}…`);
    used = budget;
    sections.push({ key: section.key, tokens: estimateTokens(content) + 16, included: true, truncated: true });
  }

  return {
    text: parts.join('\n\n'),
    estimatedTokens: used,
    budget,
    overBudget,
    sections,
    dropped,
  };
}