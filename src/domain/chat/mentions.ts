export type MentionCandidate = { kind: 'entity' | 'chapter'; id: string; label: string };

export type MentionQuery = { query: string; start: number };

/** 从文本末尾找「最近的 @ 且其后没有空白」，返回查询词与 @ 下标。 */
export function mentionQuery(text: string): MentionQuery | null {
  const at = text.lastIndexOf('@');
  if (at < 0) return null;
  const tail = text.slice(at + 1);
  if (/\s/.test(tail) || tail.includes('@')) return null;
  return { query: tail, start: at };
}

export function matchMentions(query: string, candidates: MentionCandidate[]): MentionCandidate[] {
  const needle = query.trim();
  const list = needle
    ? candidates.filter((item) => item.label.includes(needle))
    : candidates;
  return list.slice(0, 8);
}

/** 把 `@查询词` 替换成 `@标签 `，光标留在末尾。 */
export function applyMention(text: string, query: MentionQuery, label: string): string {
  return `${text.slice(0, query.start)}@${label} `;
}

/** 提取文本里的所有 @引用标签（去掉 @ 与尾随空格）。 */
export function extractMentions(text: string): string[] {
  const found = new Set<string>();
  const regex = /@([^\s@]+)/g;
  let match: RegExpExecArray | null = regex.exec(text);
  while (match) {
    found.add(match[1]);
    match = regex.exec(text);
  }
  return [...found];
}