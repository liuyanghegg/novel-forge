import { z } from 'zod';

export const CHANGES_DELIMITER = '---CHANGES---';

export const CHANGE_DIMS = ['state', 'location', 'relation', 'conflict', 'item', 'secret'] as const;

const DIM_ALIASES: Record<string, (typeof CHANGE_DIMS)[number]> = {
  状态: 'state',
  处境: 'state',
  位置: 'location',
  地点: 'location',
  关系: 'relation',
  冲突: 'conflict',
  物品: 'item',
  道具: 'item',
  秘密: 'secret',
};

/** 模型常用中文或 state.处境 这类写法，归一化后再校验，避免因枚举写法差异整章失败。 */
export function normalizeDim(raw: unknown): string {
  const text = String(raw ?? '').trim().toLowerCase();
  if ((CHANGE_DIMS as readonly string[]).includes(text)) return text;
  const alias = DIM_ALIASES[text];
  if (alias) return alias;
  const head = text.split(/[.:：]/)[0]?.trim() ?? '';
  if ((CHANGE_DIMS as readonly string[]).includes(head)) return head;
  return text;
}
export const ENTITY_KINDS = [
  'character',
  'location',
  'faction',
  'item',
  'secret',
  'oath',
  'conflict',
] as const;

const ScalarOrList = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.unknown()),
  // 状态值本身就是 JSON，模型写成对象也接受，否则会把合理数据整章丢掉。
  z.record(z.string(), z.unknown()),
]);

/** 把模型常用的变体写法归一：old_value/new_value → value，path → field/dim，note → reason。 */
function normalizeFactUpdate(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const src = raw as Record<string, unknown>;
  const out: Record<string, unknown> = { ...src };

  if (out.value === undefined) {
    if (out.new_value !== undefined) out.value = out.new_value;
    else if (out.after !== undefined) out.value = out.after;
    else if (out.current !== undefined) out.value = out.current;
    // 仍然没有值时置 null：字段变化缺值不应该让整章失败。
    else out.value = null;
  }

  if (typeof out.field !== 'string' || out.field.length === 0) {
    const alias = [out.attribute, out.key, out.property, out.name].find(
      (value) => typeof value === 'string' && value.length > 0
    );
    if (typeof alias === 'string') {
      out.field = alias;
    } else {
      const path = typeof out.path === 'string' ? out.path : '';
      const parts = path.split(/[.:：]/).filter(Boolean);
      if (parts.length > 0) out.field = parts[parts.length - 1];
      if (out.dim === undefined && parts.length > 1) out.dim = parts[0];
    }
  }

  if (typeof out.reason !== 'string' || out.reason.length === 0) {
    if (typeof out.note === 'string') out.reason = out.note;
    else if (typeof out.reason === 'undefined') out.reason = '模型未说明依据';
  }

  return out;
}

const FactUpdateBase = z.object({
  entity_id: z.string().min(1),
  // dim 只是分类，模型用词不稳时落回 state，不因此丢掉整章；field 才是真正的语义键。
  dim: z.preprocess(normalizeDim, z.enum(CHANGE_DIMS).catch('state')),
  field: z.string().min(1).max(64),
  value: ScalarOrList,
  reason: z.string().min(1).max(300),
});

export const FactUpdateSchema = z.preprocess(normalizeFactUpdate, FactUpdateBase);

export const ForeshadowActionSchema = z.object({
  code: z.string().min(1).max(64),
  action: z.enum(['setup', 'payoff', 'drop']),
  tier: z.number().int().min(1).max(3).optional(),
  note: z.string().max(300).optional(),
});

const ACTION_ALIASES: Record<string, 'setup' | 'payoff' | 'drop'> = {
  埋设: 'setup',
  植入: 'setup',
  铺垫: 'setup',
  planted: 'setup',
  plant: 'setup',
  回收: 'payoff',
  揭示: 'payoff',
  reveal: 'payoff',
  放弃: 'drop',
  dropped: 'drop',
  abandon: 'drop',
};

function normalizeAction(raw: unknown): 'setup' | 'payoff' | 'drop' {
  const text = String(raw ?? '').trim().toLowerCase();
  if (text === 'setup' || text === 'payoff' || text === 'drop') return text;
  return ACTION_ALIASES[text] ?? 'setup';
}

function normalizeForeshadows(raw: unknown): unknown {
  if (!Array.isArray(raw)) return raw;
  return raw
    .filter((item) => item && typeof item === 'object')
    .map((item) => {
      const src = { ...(item as Record<string, unknown>) };
      if (typeof src.code !== 'string' || !src.code) {
        if (typeof src.entity_id === 'string') src.code = src.entity_id;
        else if (typeof src.foreshadow_id === 'string') src.code = src.foreshadow_id;
      }
      src.action = normalizeAction(src.action ?? src.status ?? src.type);
      if (typeof src.note !== 'string' && typeof src.description === 'string') {
        src.note = src.description.slice(0, 300);
      }
      return src;
    })
    .filter((item) => typeof item.code === 'string' && item.code.length > 0);
}

export const NewEntitySchema = z.object({
  temp_id: z.string().refine((v) => v.startsWith('tmp_'), 'temp_id 必须以 tmp_ 开头'),
  kind: z.enum(ENTITY_KINDS),
  name: z.string().min(1).max(32),
  aliases: z.array(z.string().max(32)).optional(),
  role: z.enum(['main', 'supporting', '龙套']).optional(),
  profile: z.record(z.string(), z.unknown()).optional(),
});

const KIND_ALIASES: Record<string, (typeof ENTITY_KINDS)[number]> = {
  角色: 'character',
  人物: 'character',
  地点: 'location',
  场景: 'location',
  势力: 'faction',
  组织: 'faction',
  物品: 'item',
  道具: 'item',
  秘密: 'secret',
  誓约: 'oath',
  冲突: 'conflict',
};

function normalizeKind(raw: unknown): string {
  const text = String(raw ?? '').trim().toLowerCase();
  if ((ENTITY_KINDS as readonly string[]).includes(text)) return text;
  return KIND_ALIASES[text] ?? 'character';
}

const ROLE_ALIASES: Record<string, 'main' | 'supporting' | '龙套'> = {
  main: 'main',
  主角: 'main',
  主要: 'main',
  supporting: 'supporting',
  secondary: 'supporting',
  配角: 'supporting',
  次要: 'supporting',
  extra: '龙套',
  minor: '龙套',
  龙套: '龙套',
};

/** 模型常写中文/英文别名，归一化到协议枚举；不认识就丢掉该字段而不是整条打回。 */
function normalizeRole(raw: unknown): 'main' | 'supporting' | '龙套' | undefined {
  if (raw == null) return undefined;
  const text = String(raw).trim().toLowerCase();
  return ROLE_ALIASES[text];
}

function normalizeNewEntities(raw: unknown): unknown {
  if (!Array.isArray(raw)) return raw;
  return raw
    .filter((item) => item && typeof item === 'object')
    .map((item) => {
      const src = { ...(item as Record<string, unknown>) };
      if (typeof src.name !== 'string' || !src.name) {
        if (typeof src.title === 'string') src.name = src.title;
      }
      if (typeof src.temp_id !== 'string' || !src.temp_id.startsWith('tmp_')) {
        const base =
          typeof src.temp_id === 'string' && src.temp_id
            ? src.temp_id
            : typeof src.id === 'string' && src.id
              ? src.id
              : `auto_${String(src.name ?? '')}`;
        src.temp_id = base.startsWith('tmp_') ? base : `tmp_${base}`;
      }
      src.kind = normalizeKind(src.kind);
      const role = normalizeRole(src.role);
      if (role) src.role = role;
      else delete src.role;
      return src;
    })
    .filter((item) => typeof item.name === 'string' && item.name.length > 0);
}

export const ConflictUpdateSchema = z.object({
  conflict_id: z.string().min(1),
  // 模型常把整段冲突进展塞进 status/event；项目侧按上限截断，不因描述过长打回整章。
  status: z.string().min(1).transform((value) => value.slice(0, 32)),
  event: z.string().min(1).transform((value) => value.slice(0, 200)),
});

function normalizeConflicts(raw: unknown): unknown {
  if (!Array.isArray(raw)) return raw;
  return raw
    .filter((item) => item && typeof item === 'object')
    .map((item) => {
      const src = { ...(item as Record<string, unknown>) };
      if (typeof src.conflict_id !== 'string' || !src.conflict_id) {
        if (typeof src.id === 'string') src.conflict_id = src.id;
      }
      if (typeof src.event !== 'string' || !src.event) {
        const candidate = [src.description, src.summary, src.detail, src.change, src.update].find(
          (value) => typeof value === 'string' && value.length > 0
        );
        if (typeof candidate === 'string') {
          src.event = candidate.slice(0, 200);
        } else if (typeof src.conflict_id === 'string' && typeof src.status === 'string') {
          src.event = `${src.conflict_id} → ${src.status}`.slice(0, 200);
        } else {
          src.event = '本章冲突状态推进';
        }
      }
      if (typeof src.status !== 'string' || !src.status) src.status = '推进';
      return src;
    })
    .filter((item) => typeof item.conflict_id === 'string' && item.conflict_id.length > 0);
}

export const TimeAdvanceSchema = z.object({
  day: z.number().int().optional(),
  slot: z.string().max(16).optional(),
  elapsed: z.string().max(32).optional(),
});

export const ChangesSchema = z.object({
  chapter_id: z.union([z.string(), z.number()]).transform((value) => String(value)),
  // 缺 field 的条目直接丢弃：宁可少记一条状态，也不把错数据写进事实库。
  fact_updates: z.preprocess(
    (raw) => {
      if (!Array.isArray(raw)) return raw;
      return raw
        .map(normalizeFactUpdate)
        .filter(
          (item) =>
            item &&
            typeof item === 'object' &&
            typeof (item as Record<string, unknown>).field === 'string' &&
            ((item as Record<string, unknown>).field as string).length > 0
        );
    },
    z.array(FactUpdateSchema)
  ),
  foreshadow_actions: z.preprocess(normalizeForeshadows, z.array(ForeshadowActionSchema)),
  new_entities: z.preprocess(normalizeNewEntities, z.array(NewEntitySchema)),
  conflict_updates: z.preprocess(normalizeConflicts, z.array(ConflictUpdateSchema)),
  time_advance: TimeAdvanceSchema,
});

export type Changes = z.infer<typeof ChangesSchema>;
export type FactUpdate = z.infer<typeof FactUpdateSchema>;
export type NewEntity = z.infer<typeof NewEntitySchema>;

const ALLOWED_TOP_KEYS = new Set([
  'chapter_id',
  'fact_updates',
  'foreshadow_actions',
  'new_entities',
  'conflict_updates',
  'time_advance',
]);

export type ChangesErrorCode = 'G001' | 'G002' | 'G003' | 'G004' | 'G008';

export type ChangesParseError = {
  code: ChangesErrorCode;
  message: string;
  field?: string;
};

export type ChangesParseResult =
  | {
      ok: true;
      content: string;
      changes: Changes;
      jsonRaw: string;
      warnings: string[];
    }
  | {
      ok: false;
      error: ChangesParseError;
      content: string;
      warnings: string[];
    };

function stripCodeFence(input: string): string {
  const trimmed = input.trim();
  if (!trimmed.startsWith('```')) return trimmed;
  const firstNewline = trimmed.indexOf('\n');
  if (firstNewline === -1) return trimmed;
  let body = trimmed.slice(firstNewline + 1);
  const lastFence = body.lastIndexOf('```');
  if (lastFence !== -1) body = body.slice(0, lastFence);
  return body.trim();
}

/** 仅在标准 JSON 解析失败后作为二次尝试，避免把正文里的中文标点误伤。 */
export function normalizeJsonPunctuation(input: string): { text: string; changed: boolean } {
  let changed = false;
  const mark = () => {
    changed = true;
    return '';
  };
  const text = input
    .replace(/[\u201c\u201d]/g, () => mark() + '"')
    .replace(/[\u2018\u2019]/g, () => mark() + "'")
    .replace(/\uff1a/g, () => mark() + ':')
    .replace(/\uff0c/g, () => mark() + ',')
    .replace(/,\s*([}\]])/g, (_m, closing: string) => {
      changed = true;
      return closing;
    })
    .replace(/,\s*$/, () => {
      changed = true;
      return '';
    });
  return { text, changed };
}

export function findDelimiterIndexes(input: string): number[] {
  const indexes: number[] = [];
  let from = 0;
  while (true) {
    const found = input.indexOf(CHANGES_DELIMITER, from);
    if (found === -1) break;
    indexes.push(found);
    from = found + CHANGES_DELIMITER.length;
  }
  return indexes;
}

/** 从任意文本中截出第一个完整 JSON 对象（括号配对，跳过字符串内的括号）。 */
export function extractJsonObject(text: string): string | null {
  const start = text.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escape) escape = false;
      else if (char === '\\') escape = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return null;
}

/**
 * 模型常见形态：整段只输出一个 JSON，含 content 与 changes，不带分隔符。
 * 参考天命：不依赖分隔符，先截 JSON 再判断是不是提交块。
 */
function extractEmbeddedSubmission(text: string): { content: string; changes: unknown } | null {
  const candidate = extractJsonObject(text);
  if (!candidate) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    const normalized = normalizeJsonPunctuation(candidate);
    if (!normalized.changed) return null;
    try {
      parsed = JSON.parse(normalized.text);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (typeof record.content !== 'string' || record.content.trim().length === 0) return null;
  if (!record.changes || typeof record.changes !== 'object') return null;
  return { content: record.content, changes: record.changes };
}

export function parseChapterOutput(raw: string, expectedChapterId?: string): ChangesParseResult {
  const warnings: string[] = [];
  const input = raw.replace(/\r\n/g, '\n');

  const indexes = findDelimiterIndexes(input);
  if (indexes.length === 0) {
    const embedded = extractEmbeddedSubmission(input);
    if (embedded) {
      warnings.push('未找到分隔符，已从文本中提取 JSON 提交块');
      const inner = parseChapterOutput(
        `${embedded.content}\n${CHANGES_DELIMITER}\n${JSON.stringify(embedded.changes)}`,
        expectedChapterId
      );
      return { ...inner, warnings: [...warnings, ...inner.warnings] };
    }
    return {
      ok: false,
      error: { code: 'G001', message: `未找到分隔符 ${CHANGES_DELIMITER}` },
      content: input.trim(),
      warnings,
    };
  }
  if (indexes.length > 1) {
    warnings.push(`正文中出现 ${indexes.length} 次分隔符，已按最后一次切分`);
  }

  const splitAt = indexes[indexes.length - 1];
  const content = input.slice(0, splitAt).trim();
  const afterDelimiter = input.slice(splitAt + CHANGES_DELIMITER.length);

  if (content.length === 0) {
    return {
      ok: false,
      error: { code: 'G008', message: '正文为空' },
      content: '',
      warnings,
    };
  }

  const candidates: string[] = [];
  const fenced = stripCodeFence(afterDelimiter);
  candidates.push(fenced);
  const normalized = normalizeJsonPunctuation(fenced);
  if (normalized.changed) candidates.push(normalized.text);

  let parsed: unknown;
  let parsedFrom: string | null = null;
  let lastError: unknown = null;
  for (const candidate of candidates) {
    try {
      parsed = JSON.parse(candidate);
      parsedFrom = candidate;
      break;
    } catch (error) {
      lastError = error;
    }
  }

  if (parsedFrom === null) {
    return {
      ok: false,
      error: {
        code: 'G002',
        message: `CHANGES JSON 解析失败: ${(lastError as Error)?.message ?? 'unknown'}`,
      },
      content,
      warnings,
    };
  }
  if (parsedFrom !== fenced) {
    warnings.push('CHANGES JSON 使用了全角标点或尾逗号，已自动修正');
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      error: { code: 'G003', message: 'CHANGES 顶层必须是 JSON 对象' },
      content,
      warnings,
    };
  }

  const unknownKeys = Object.keys(parsed as Record<string, unknown>).filter(
    (key) => !ALLOWED_TOP_KEYS.has(key)
  );
  if (unknownKeys.length > 0) {
    return {
      ok: false,
      error: {
        code: 'G003',
        message: `CHANGES 含未知顶层字段: ${unknownKeys.join(', ')}`,
        field: unknownKeys[0],
      },
      content,
      warnings,
    };
  }

  const validated = ChangesSchema.safeParse(parsed);
  if (!validated.success) {
    const first = validated.error.issues[0];
    const path = first?.path.join('.') ?? '';
    return {
      ok: false,
      error: {
        code: 'G003',
        message: `${first?.message ?? 'CHANGES 结构校验失败'}${path ? ` (字段: ${path})` : ''}`,
        field: path,
      },
      content,
      warnings,
    };
  }

  if (expectedChapterId && validated.data.chapter_id !== expectedChapterId) {
    // 数字形式的 chapter_id 常见于模型把“第几章”当成 ID，直接按运行时值覆盖；
    // 真正的串章（字符串 ID 不匹配）仍报 G004。
    if (/^\d+$/.test(validated.data.chapter_id)) {
      warnings.push(`chapter_id 是数字 ${validated.data.chapter_id}，已按运行时章节 ID 覆盖`);
    } else {
      return {
        ok: false,
        error: {
          code: 'G004',
          message: `chapter_id 不匹配：期望 ${expectedChapterId}，实际 ${validated.data.chapter_id}`,
          field: 'chapter_id',
        },
        content,
        warnings,
      };
    }
  }

  return {
    ok: true,
    content,
    changes: expectedChapterId
      ? { ...validated.data, chapter_id: expectedChapterId }
      : validated.data,
    jsonRaw: parsedFrom,
    warnings,
  };
}

export function formatChangesBlock(content: string, changes: Changes): string {
  return `${content.trim()}\n${CHANGES_DELIMITER}\n${JSON.stringify(changes, null, 2)}`;
}

/**
 * 工具提交的 changes 只做结构性补全：缺的六个 key 用空值占位，
 * 每条内容的合法性仍交给 ChangesSchema 严格校验。
 * 这样模型漏写一个空数组不会把整章打回。
 */
export function completeChanges(input: unknown, chapterId: string): Changes {
  const record =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const asObject = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};

  return {
    chapter_id:
      typeof record.chapter_id === 'string' || typeof record.chapter_id === 'number'
        ? String(record.chapter_id)
        : chapterId,
    fact_updates: asArray(record.fact_updates) as Changes['fact_updates'],
    foreshadow_actions: asArray(record.foreshadow_actions) as Changes['foreshadow_actions'],
    new_entities: asArray(record.new_entities) as Changes['new_entities'],
    conflict_updates: asArray(record.conflict_updates) as Changes['conflict_updates'],
    time_advance: asObject(record.time_advance) as Changes['time_advance'],
  };
}
