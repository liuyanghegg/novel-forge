export function countWords(text: string): number {
  const cjk = text.match(/[\u4e00-\u9fff]/g)?.length ?? 0;
  const latin = text.match(/[A-Za-z0-9]+/g)?.length ?? 0;
  return cjk + latin;
}

export function countBannedWords(
  text: string,
  bannedWords: string[]
): { total: number; sample: string[] } {
  const counts = new Map<string, number>();
  for (const word of bannedWords) {
    if (!word) continue;
    let from = 0;
    let hits = 0;
    while (true) {
      const idx = text.indexOf(word, from);
      if (idx === -1) break;
      hits += 1;
      from = idx + word.length;
    }
    if (hits > 0) counts.set(word, hits);
  }
  const sample = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([word, count]) => `${word}(${count})`);
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
  return { total, sample };
}

export function tailByChars(text: string, chars: number): string {
  if (chars <= 0) return '';
  return text.length <= chars ? text : text.slice(text.length - chars);
}

/**
 * 从「姓名，身份」这类写法里取出人名。
 * AI 建书常把 protagonist 存成「苏木，废灵根百工匠人」，直接用整串做字面命中会误判。
 */
export function extractPersonName(raw: string | null | undefined): string {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  const first = text.split(/[，,、/／;；:：\s（(《【\[]/)[0] ?? '';
  const name = (first || text).replace(/[。．.!！?？]+$/, '').trim();
  return name.slice(0, 20);
}
