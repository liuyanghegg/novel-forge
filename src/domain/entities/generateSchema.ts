export type EntityKind =
  | 'character'
  | 'location'
  | 'faction'
  | 'item'
  | 'secret'
  | 'conflict'
  | 'event'
  | 'oath';

export type GeneratedEntity = {
  name: string;
  kind: EntityKind;
  profile: Record<string, string>;
};

export const GENERATE_ENTITIES_SYSTEM = `你是小说设定编辑。根据用户给出的作品信息，一次生成指定数量的设定条目。
只输出一个 JSON 数组，不要代码块、不要解释。数组每一项：
{ "name": "名称（16 字内，不与他人重名）", "profile": { "身份": "...", "欲望": "...", "弱点": "..." } }
- name 必须具体、可被正文直接称呼；不要「某某」「路人甲」这类占位名。
- profile 3-5 个键，值为短句（每条 30 字内），写清可用于正文的细节。
- 条目之间要有区分度：身份、诉求、说话方式不能雷同。`;

export function buildGenerateEntitiesPrompt(input: {
  kind: EntityKind;
  count: number;
  title: string;
  genre?: string | null;
  premise?: string | null;
  protagonist?: string | null;
  hardRules?: string[];
  existingNames: string[];
  hint?: string;
}): string {
  const lines = [
    `作品：《${input.title}》`,
    `题材：${input.genre ?? '（未指定）'}`,
    `核心冲突：${input.premise ?? '（未指定）'}`,
    `主角：${input.protagonist ?? '（未指定）'}`,
    input.hardRules && input.hardRules.length > 0 ? `硬规则：${input.hardRules.join('；')}` : '',
    `已存在条目：${input.existingNames.length > 0 ? input.existingNames.join('、') : '（无）'}`,
    `本次生成 ${input.count} 个「${input.kind}」，名字不得与已存在条目重复。`,
    input.hint ? `额外要求：${input.hint}` : '',
    '输出 JSON 数组。',
  ];
  return lines.filter(Boolean).join('\n');
}

function extractArray(raw: string): unknown[] | null {
  const text = raw.trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf('[');
  const end = candidate.lastIndexOf(']');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** 容错解析：坏 JSON 返回空数组；条目缺 name 跳过；profile 只保留字符串值。 */
export function parseGeneratedEntities(
  raw: string,
  kind: EntityKind,
  count: number
): GeneratedEntity[] {
  const items = extractArray(raw);
  if (!items) return [];
  const out: GeneratedEntity[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const profile: Record<string, string> = {};
    if (record.profile && typeof record.profile === 'object') {
      for (const [key, value] of Object.entries(record.profile as Record<string, unknown>)) {
        if (typeof value === 'string' && value.trim()) profile[key] = value.trim().slice(0, 60);
        else if (typeof value === 'number' || typeof value === 'boolean') profile[key] = String(value);
      }
    }
    out.push({ name, kind, profile });
    if (out.length >= count) break;
  }
  return out;
}