const DIGITS: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};
const UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000, 万: 10000 };

export function parseChineseNumber(raw: string): number | null {
  const text = raw.trim();
  if (!text) return null;
  if (/^\d+$/.test(text)) return Number(text);
  let total = 0;
  let section = 0;
  let number = 0;
  let saw = false;
  for (const char of text) {
    if (char in DIGITS) {
      number = DIGITS[char];
      saw = true;
      continue;
    }
    const unit = UNITS[char];
    if (!unit) return null;
    saw = true;
    if (unit === 10000) {
      total += (section + number) * unit;
      section = 0;
    } else {
      section += (number || 1) * unit;
    }
    number = 0;
  }
  return saw ? total + section + number : null;
}

export function toChineseNumber(value: number): string {
  if (!Number.isFinite(value) || value < 0 || value > 99_999_999) return String(value);
  if (value === 0) return '零';
  const units = ['', '十', '百', '千', '万', '十', '百', '千'];
  const digits = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  let n = Math.floor(value);
  let out = '';
  let zero = false;
  const parts: string[] = [];
  let pos = 0;
  while (n > 0) {
    const digit = n % 10;
    if (digit === 0) {
      zero = true;
    } else {
      parts.unshift(`${digits[digit]}${units[pos]}`);
      if (zero && parts.length > 1) parts.splice(1, 0, '零');
      zero = false;
    }
    n = Math.floor(n / 10);
    pos += 1;
  }
  out = parts.join('');
  return out.replace(/^一十/, '十');
}

function replaceStrings(value: unknown, replacements: Map<string, string>): unknown {
  if (typeof value === 'string') {
    let next = value;
    for (const [from, to] of replacements) next = next.replaceAll(from, to);
    return next;
  }
  if (Array.isArray(value)) return value.map((item) => replaceStrings(item, replacements));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        key,
        replaceStrings(item, replacements),
      ])
    );
  }
  return value;
}

/**
 * 修复“中文金额算式正确，但下一行抄错结果”的常见稿误。
 * 只处理独立成段的“甲减乙减丙”后跟单个中文结果的句式，避免碰普通叙述。
 */
export function repairMoneyArithmetic<T extends Record<string, unknown>>(
  content: string,
  changes: T
): {
  content: string;
  changes: T;
  changed: boolean;
  replacements: { from: string; to: string }[];
} {
  const replacements = new Map<string, string>();
  const nextContent = content.replace(
    /(^|\n)([零〇一二三四五六七八九十百千万两]+(?:[减加][零〇一二三四五六七八九十百千万两]+)+)[。.!！]?\s*\n\s*([零〇一二三四五六七八九十百千万两]+)[。.!！]?/g,
    (whole, prefix: string, expression: string, claimed: string) => {
      const tokens = expression.match(/[减加]?[零〇一二三四五六七八九十百千万两]+/g) ?? [];
      if (!tokens.length) return whole;
      const firstToken = tokens[0];
      if (!firstToken) return whole;
      const first = parseChineseNumber(firstToken.replace(/^[减加]/, ''));
      if (first === null) return whole;
      let value = first;
      for (const token of tokens.slice(1)) {
        const op = token[0];
        const number = parseChineseNumber(token.slice(1));
        if (number === null) return whole;
        value = op === '减' ? value - number : value + number;
      }
      if (value < 0) return whole;
      const fixed = toChineseNumber(value);
      const claimedNumber = parseChineseNumber(claimed);
      if (claimedNumber === value || fixed === claimed) return whole;
      replacements.set(claimed, fixed);
      return `${prefix}${expression}。\n\n${fixed}。`;
    }
  );
  if (!replacements.size) {
    return { content, changes, changed: false, replacements: [] };
  }
  return {
    content: nextContent,
    changes: replaceStrings(changes, replacements) as T,
    changed: true,
    replacements: [...replacements.entries()].map(([from, to]) => ({ from, to })),
  };
}
