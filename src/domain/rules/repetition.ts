/**
 * 句级重复检测：只做本章内完全相同的句子，不做跨章 shingle（需要语料定阈值）。
 * 定位是告警，不阻断落地——重复句有时是刻意排比，是否修改交给作者。
 */
export type RepeatedSentence = { phrase: string; count: number };

export function detectRepeatedSentences(
  text: string,
  options: { minLength?: number; limit?: number } = {}
): RepeatedSentence[] {
  const minLength = options.minLength ?? 10;
  const limit = options.limit ?? 5;
  const sentences = text
    .split(/[。！？!?；;\n]/)
    .map((sentence) => sentence.replace(/\s+/g, ''))
    .filter((sentence) => sentence.length >= minLength);

  const counts = new Map<string, number>();
  for (const sentence of sentences) {
    counts.set(sentence, (counts.get(sentence) ?? 0) + 1);
  }

  return [...counts.entries()]
    .filter(([, count]) => count > 1)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([phrase, count]) => ({ phrase, count }));
}