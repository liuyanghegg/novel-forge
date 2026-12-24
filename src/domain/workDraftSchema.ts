export type NarrativePerson = 'first' | 'third';
export type NarrativeVoice = 'limited' | 'omniscient';

/** 用户可调的“生成数量”设置（AI 建书时按这些数量产出初始资料）。 */
export type EntityCounts = {
  character: number;
  location: number;
  faction: number;
  item: number;
  secret: number;
  event: number;
  foreshadow: number;
};

export const DEFAULT_ENTITY_COUNTS: EntityCounts = {
  character: 6,
  location: 4,
  faction: 3,
  item: 3,
  secret: 3,
  event: 5,
  foreshadow: 4,
};

export const ENTITY_COUNT_LABELS: Record<keyof EntityCounts, string> = {
  character: '人物',
  location: '地点',
  faction: '势力',
  item: '道具',
  secret: '秘密',
  event: '事件',
  foreshadow: '伏笔',
};

export type WorkDraftInput = {
  title?: string;
  genre?: string;
  inspiration?: string;
  protagonist?: string;
  premise?: string;
  planChapters?: number;
  targetWords?: number;
  narrativePerson?: NarrativePerson;
  narrativeVoice?: NarrativeVoice;
  entityCounts?: Partial<EntityCounts>;
};

export type DraftEntity = {
  name: string;
  kind: keyof EntityCounts;
  role?: string;
  summary?: string;
};

export type WorkDraft = {
  title: string;
  genre: string;
  inspiration: string;
  protagonist: string;
  premise: string;
  planChapters: number;
  targetWords: number;
  narrativePerson: NarrativePerson;
  narrativeVoice: NarrativeVoice;
  hardRules: string[];
  /** 按用户设置数量生成的初始资料（人物/地点/势力/道具/秘密/事件/伏笔）。 */
  entities: DraftEntity[];
};

export type WorkStyle = {
  tone: string;
  sentence: string;
  dialogue: string;
  imagery: string;
  taboos: string[];
  summary: string;
  vocabulary: string;
  structure: string;
  pov: string;
  dialogueRatio: string;
  density: string;
  pacing: string;
  rhetoric: string;
  guide: string;
};

export const DRAFT_SYSTEM = `你是小说策划。根据用户给的一点点信息补全作品设定。
只输出一个 JSON 对象，不要代码块、不要解释。字段：
title 书名（10 字内）、genre 题材、inspiration 一句话灵感（30 字内）、protagonist 主角姓名与身份（20 字内）、premise 核心冲突（60 字内：想要什么、被什么拦住）、planChapters 计划章节数（整数，默认 60）、targetWords 每章字数（整数，默认 3000）、narrativePerson "first" 或 "third"、narrativeVoice "limited" 或 "omniscient"、hardRules 世界硬规则（3-6 条，每条 20 字内）、entities 初始资料数组（见下方数量要求）。
entities 每项：name 名称、kind 取值 character/location/faction/item/secret/event/foreshadow、role 一句话身份（15 字内）、summary 一句话说明（30 字内）。
用户已填的字段必须保留原意，只补空。`;

export const STYLE_SYSTEM = `你是专业的文学风格分析师。读参考文本，提炼可直接执行的写作风格。
只输出一个 JSON 对象，不要代码块、不要解释。字段：
vocabulary 词汇偏好（2-3 句：书面/口语/古风，爱用与忌用的词）、structure 句式结构（2-3 句：长短句比例、常用句式）、pov 叙事视角（人称与视角距离）、dialogueRatio 对话比例（对话与叙述的大致占比及对话特点）、density 描写密度（景物/动作/心理描写的疏密）、pacing 节奏控制（快慢、段落长度、推进方式）、rhetoric 修辞特色（比喻/白描/留白等）、guide 仿写指南（3-4 句，告诉写手如何模仿，越具体越好）。
另外给出：tone 整体基调（20 字内）、sentence 一句话句式特征（40 字内）、dialogue 一句话对话特征（40 字内）、imagery 意象与描写偏好（40 字内）、taboos 应避免的写法（3 条以内，每条 15 字内）、summary 一句话风格总结（40 字内）。`;

export type DraftChatMessage = { role: 'user' | 'assistant'; content: string };

export type DraftChatResult = { reply: string; draft: WorkDraft };

export const CHAT_SYSTEM = `你是小说策划，正在和用户聊天确定一本小说的基础设定。
你可以追问缺失的信息，但每次回复都必须是一个 JSON 对象，不要代码块、不要多余文字。字段：
reply 你对用户说的一句自然语言（40 字内，可以提问也可以确认）、
draft 当前累计的设定（字段同下）：title 书名、genre 题材、inspiration 一句话灵感、protagonist 主角、premise 核心冲突、planChapters 计划章节数、targetWords 每章字数、narrativePerson "first"/"third"、narrativeVoice "limited"/"omniscient"、hardRules 世界硬规则数组。
用户没提到的字段保留之前的值；完全没信息的字段留空字符串或默认值。回答要短，一次只问一两个问题。`;

export function buildChatPrompt(history: DraftChatMessage[], current: WorkDraftInput): string {
  const lines: string[] = [];
  if (history.length > 0) {
    lines.push('对话记录：');
    for (const item of history) {
      lines.push(`${item.role === 'user' ? '用户' : '你'}：${item.content}`);
    }
  }
  lines.push('当前已确认的设定：');
  lines.push(
    [
      current.title ? `书名：${current.title}` : '',
      current.genre ? `题材：${current.genre}` : '',
      current.inspiration ? `灵感：${current.inspiration}` : '',
      current.protagonist ? `主角：${current.protagonist}` : '',
      current.premise ? `冲突：${current.premise}` : '',
      current.planChapters ? `章节数：${current.planChapters}` : '',
      current.targetWords ? `每章字数：${current.targetWords}` : '',
    ]
      .filter(Boolean)
      .join('；') || '（还没有）'
  );
  lines.push('请根据对话补全或调整 draft，并用 reply 说一句自然的回复。');
  return lines.join('\n');
}

export function parseChatReply(raw: string, fallback: WorkDraftInput = {}): DraftChatResult {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  let json: Record<string, unknown> = {};
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(raw.slice(start, end + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        json = parsed as Record<string, unknown>;
      }
    } catch {
      json = {};
    }
  }
  const reply =
    typeof json.reply === 'string' && json.reply.trim()
      ? json.reply.trim()
      : '我先按你给的信息整理了一版，看看哪里要改。';
  const draftRaw = json.draft && typeof json.draft === 'object' ? JSON.stringify(json.draft) : '{}';
  return { reply, draft: parseWorkDraft(draftRaw, fallback) };
}

export function buildDraftPrompt(input: WorkDraftInput): string {
  const lines: string[] = ['已给信息：'];
  if (input.title?.trim()) lines.push(`书名：${input.title.trim()}`);
  if (input.genre?.trim()) lines.push(`题材：${input.genre.trim()}`);
  if (input.inspiration?.trim()) lines.push(`灵感：${input.inspiration.trim()}`);
  if (input.protagonist?.trim()) lines.push(`主角：${input.protagonist.trim()}`);
  if (input.premise?.trim()) lines.push(`核心冲突：${input.premise.trim()}`);
  if (input.planChapters) lines.push(`计划章节数：${input.planChapters}`);
  if (input.targetWords) lines.push(`每章字数：${input.targetWords}`);
  if (input.narrativePerson) lines.push(`人称：${input.narrativePerson === 'first' ? '第一人称' : '第三人称'}`);
  if (input.narrativeVoice) lines.push(`视角：${input.narrativeVoice === 'omniscient' ? '全知' : '限制'}`);
  const counts = { ...DEFAULT_ENTITY_COUNTS, ...(input.entityCounts ?? {}) };
  const parts: string[] = [];
  for (const key of Object.keys(DEFAULT_ENTITY_COUNTS) as (keyof EntityCounts)[]) {
    const n = counts[key];
    if (n > 0) parts.push(`${ENTITY_COUNT_LABELS[key]} ${n} 个`);
  }
  lines.push(`初始资料数量要求：${parts.join('、') || '不生成'}`);
  lines.push('请补全缺失字段，输出 JSON。');
  return lines.join('\n');
}

/**
 * 从模型输出里挖 JSON。
 * 输出被 maxTokens 截断时（最后一个 } 不存在或不完整），
 * 依次尝试：整段解析 → 补右括号 → 逐段回退，尽量抢救已产出的字段。
 */
function extractJson(raw: string): Record<string, unknown> | null {
  const start = raw.indexOf('{');
  if (start < 0) return null;
  const body = raw.slice(start);

  const tryParse = (text: string): Record<string, unknown> | null => {
    try {
      const value = JSON.parse(text);
      return value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  };

  // 计算从某个位置截断后，需要补多少个右括号
  const closeAll = (text: string): string => {
    const stack: string[] = [];
    let inString = false;
    let escaped = false;
    for (const ch of text) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '"') { inString = !inString; continue; }
      if (inString) continue;
      if (ch === '{' || ch === '[') stack.push(ch === '{' ? '}' : ']');
      else if (ch === '}' || ch === ']') stack.pop();
    }
    return stack.reverse().join('');
  };

  // 1) 正常情况：截到最后一个 }
  const end = body.lastIndexOf('}');
  if (end > 0) {
    const parsed = tryParse(body.slice(0, end + 1));
    if (parsed) return parsed;
  }

  // 2) 尾部被 maxTokens 截断：从后往前找 "}," 边界，截断后补齐括号
  //    这样数组里"写了一半的对象"会被丢掉，已完整的条目保留
  let cut = body.length;
  for (let guard = 0; guard < 300 && cut > 1; guard += 1) {
    const prev = body.lastIndexOf('}', cut - 1);
    if (prev < 1) break;
    const candidate = body.slice(0, prev + 1).replace(/,\s*$/, '');
    const parsed = tryParse(candidate + closeAll(candidate));
    if (parsed) return parsed;
    cut = prev;
  }

  // 3) 兜底：只捞顶层标量字段（title/genre/planChapters 等）
  const scalars: Record<string, unknown> = {};
  const keys = ['title', 'genre', 'inspiration', 'protagonist', 'premise', 'planChapters', 'targetWords', 'narrativePerson', 'narrativeVoice'];
  for (const key of keys) {
    const re = new RegExp('"' + key + '"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*"|[0-9]+)');
    const m = re.exec(body);
    if (m) {
      try { scalars[key] = JSON.parse(m[1]); } catch { /* skip */ }
    }
  }
  return Object.keys(scalars).length > 0 ? scalars : null;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function num(value: unknown): number | undefined {
  const parsed = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined;
}

export function parseWorkDraft(raw: string, fallback: WorkDraftInput = {}): WorkDraft {
  const json = extractJson(raw) ?? {};
  const person = str(json.narrativePerson) === 'first' ? 'first' : 'third';
  const voice = str(json.narrativeVoice) === 'omniscient' ? 'omniscient' : 'limited';
  const rules = Array.isArray(json.hardRules)
    ? json.hardRules.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
  const VALID_KINDS = new Set(['character', 'location', 'faction', 'item', 'secret', 'event', 'foreshadow']);
  const entities = Array.isArray(json.entities)
    ? json.entities
        .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
        .map((item) => {
          const kind = str(item.kind);
          return {
            name: str(item.name) ?? '',
            kind: (kind && VALID_KINDS.has(kind) ? kind : 'character') as DraftEntity['kind'],
            role: str(item.role),
            summary: str(item.summary),
          };
        })
        .filter((item) => item.name.length > 0)
        .slice(0, 120)
    : [];
  return {
    title: str(json.title) ?? fallback.title?.trim() ?? '未命名作品',
    genre: str(json.genre) ?? fallback.genre?.trim() ?? '都市',
    inspiration: str(json.inspiration) ?? fallback.inspiration?.trim() ?? '',
    protagonist: str(json.protagonist) ?? fallback.protagonist?.trim() ?? '',
    premise: str(json.premise) ?? fallback.premise?.trim() ?? '',
    planChapters: num(json.planChapters) ?? fallback.planChapters ?? 60,
    targetWords: num(json.targetWords) ?? fallback.targetWords ?? 3000,
    narrativePerson: fallback.narrativePerson ?? person,
    narrativeVoice: fallback.narrativeVoice ?? voice,
    hardRules: rules.slice(0, 5),
    entities,
  };
}

export function parseWorkStyle(raw: string): WorkStyle {
  const json = extractJson(raw) ?? {};
  const taboos = Array.isArray(json.taboos)
    ? json.taboos.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
  return {
    tone: str(json.tone) ?? '',
    sentence: str(json.sentence) ?? '',
    dialogue: str(json.dialogue) ?? '',
    imagery: str(json.imagery) ?? '',
    taboos: taboos.slice(0, 5),
    summary: str(json.summary) ?? '',
    vocabulary: str(json.vocabulary) ?? '',
    structure: str(json.structure) ?? '',
    pov: str(json.pov) ?? '',
    dialogueRatio: str(json.dialogueRatio) ?? '',
    density: str(json.density) ?? '',
    pacing: str(json.pacing) ?? '',
    rhetoric: str(json.rhetoric) ?? '',
    guide: str(json.guide) ?? '',
  };
}