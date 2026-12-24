export type EntityResolutionCandidate = {
  id: string;
  kind: string;
  name: string;
  aliasesJson?: string | null;
  profileJson?: string | null;
};

function parseList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value) ? value.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function parseProfile(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function numberTokens(text: string): string[] {
  return [...text.matchAll(/\d{3,}/g)].map((match) => match[0]);
}

/**
 * 规划者/写手有时会给同一个角色或物件起一个新称呼（如「收发员」与「第三号获救者」）。
 * 在创建新实体前先按名称、别名、档案身份与数字编号做保守归并，避免同一实体双档。
 */
export function findExistingEntityMatch(
  rows: EntityResolutionCandidate[],
  input: { kind?: string | null; name: string }
): string | null {
  const name = input.name.trim().toLowerCase();
  if (!name) return null;
  const scored: { id: string; score: number }[] = [];
  for (const row of rows) {
    const kindMatches = !input.kind || row.kind === input.kind;
    const aliases = parseList(row.aliasesJson).map((item) => item.toLowerCase());
    const profile = parseProfile(row.profileJson);
    const profileText = Object.values(profile).filter((value) => typeof value === 'string').join(' ').toLowerCase();
    const names = [row.name.toLowerCase(), ...aliases];
    const text = [row.name, ...aliases].join(' ').toLowerCase();
    let score = 0;
    if (names.some((item) => item === name)) score = 100;
    else if (kindMatches && name.length >= 2 && text.includes(name)) score = 70;
    else if (kindMatches && name.length >= 2 && profileText.includes(name)) score = 65;
    else if (names.some((item) => item.length >= 3 && name.includes(item))) score = 60;
    else if (numberTokens(name).some((token) => text.includes(token))) score = 55;
    if (!kindMatches) score = Math.min(score, 45);
    if (score > 0) scored.push({ id: row.id, score });
  }
  scored.sort((a, b) => b.score - a.score);
  if (!scored[0] || scored[0].score < 45) return null;
  if (scored[1] && scored[1].score === scored[0].score) return null;
  return scored[0].id;
}
