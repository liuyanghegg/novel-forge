export type DiffSummary = {
  addedLines: number;
  removedLines: number;
  commonLines: number;
  charDelta: number;
};

function toLines(text: string): string[] {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * 极简行级对照：不追求 LCS，只统计「另一方没有的行」数量，
 * 用来在版本页给出「比当前版本多/少多少行」的直观结论。
 */
export function diffSummary(from: string, to: string): DiffSummary {
  const fromLines = toLines(from);
  const toLinesArr = toLines(to);
  const fromSet = new Map<string, number>();
  for (const line of fromLines) fromSet.set(line, (fromSet.get(line) ?? 0) + 1);
  const toSet = new Map<string, number>();
  for (const line of toLinesArr) toSet.set(line, (toSet.get(line) ?? 0) + 1);

  let common = 0;
  for (const [line, count] of fromSet) {
    common += Math.min(count, toSet.get(line) ?? 0);
  }
  return {
    addedLines: toLinesArr.length - common,
    removedLines: fromLines.length - common,
    commonLines: common,
    charDelta: to.length - from.length,
  };
}

export function describeDiff(summary: DiffSummary): string {
  const charPart =
    summary.charDelta === 0
      ? '字数持平'
      : summary.charDelta > 0
        ? `多 ${summary.charDelta} 字`
        : `少 ${Math.abs(summary.charDelta)} 字`;
  return `比当前版本：+${summary.addedLines} 行 / −${summary.removedLines} 行，${charPart}`;
}