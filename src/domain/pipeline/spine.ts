import type { Provider, ProviderConfig } from '@/agent/providers/types';

/**
 * 多级蓝图生成：500 章不能靠单次调用规划出来（上下文与稳定性都不允许）。
 *
 * 三级结构：
 *   L0 全书脊柱（Spine）  —— 一次调用：时代坐标、主角弧线、五幕结构、卷划分、关键节点
 *   L1 卷纲（Volume）     —— 每卷一次：卷目标、冲突升级、卷内章节区间、卷末钩子
 *   L2 章纲（Chapter）    —— 每卷一次批量：每章 title/goal/beats
 *
 * 每级都只依赖上一级的结构化输出 + 已定稿的相邻卷，所以可以断点续跑、可以单卷重生成。
 * 注意：本章只是「结构生成器」，不写正文；正文由 chapterPipeline 逐章生成。
 */

export type SpineAct = {
  /** 幕序号 1..5 */
  idx: number;
  /** 幕名，12 字内 */
  title: string;
  /** 本幕主线目标，60 字内 */
  goal: string;
  /** 本幕覆盖的章区间 */
  from: number;
  to: number;
  /** 本幕的关键转折（3 条以内） */
  turns: string[];
};

export type SpineVolume = {
  /** 卷序号 1..N */
  idx: number;
  /** 卷名，12 字内 */
  title: string;
  /** 卷目标，60 字内 */
  arcGoal: string;
  /** 本卷覆盖章节 */
  from: number;
  to: number;
  /** 本卷的主冲突与对手 */
  conflict: string;
  /** 本卷末钩子 */
  hook: string;
};

export type Spine = {
  /** 时代坐标：故事从哪一年到哪一年 */
  era: { from: number; to: number; anchor: string };
  /** 主角一句话人设 */
  protagonist: string;
  /** 金手指边界（必须写死，防止越写越强） */
  ability: { rule: string; cost: string; ceiling: string };
  /** 全书主线，80 字内 */
  throughline: string;
  /** 五幕 */
  acts: SpineAct[];
  /** 分卷（覆盖全书章数） */
  volumes: SpineVolume[];
  /** 全书关键节点（不可更改的事实） */
  milestones: { chapter: number; event: string }[];
};

export type VolumeOutline = {
  volumeIdx: number;
  arcGoal: string;
  /** 本卷要推进的实体与关系 */
  cast: string[];
  /** 本卷的关键道具/线索 */
  props: string[];
  chapters: { idx: number; title: string; goal: string; beats: string[] }[];
};

export const SPINE_SYSTEM = `你是长篇网文的总架构师。给定灵感与硬约束，产出全书脊柱（不写正文、不写对话）。
只输出一个 JSON 对象，不要代码块、不要解释。字段：
{
  "era": { "from": 2000, "to": 2023, "anchor": "时代坐标一句话（20字内）" },
  "protagonist": "主角一句话人设（40字内）",
  "ability": { "rule": "能力规则（40字内）", "cost": "使用代价（40字内）", "ceiling": "能力天花板（40字内）" },
  "throughline": "全书主线（80字内）",
  "acts": [ { "idx": 1, "title": "幕名", "goal": "本幕目标（60字内）", "from": 1, "to": 100, "turns": ["转折1","转折2","转折3"] } ],
  "volumes": [ { "idx": 1, "title": "卷名", "arcGoal": "卷目标（60字内）", "from": 1, "to": 50, "conflict": "主冲突与对手（50字内）", "hook": "卷末钩子（40字内）" } ],
  "milestones": [ { "chapter": 100, "event": "关键事件（40字内）" } ]
}
硬性要求：
1. 五幕结构，幕区间必须首尾相接、覆盖 1..总章数，不得重叠或留空；
2. 分卷必须首尾相接覆盖 1..总章数，每卷 30–60 章；
3. 能力必须有明确代价与天花板，禁止「无所不能」；
4. 每卷冲突必须升级，不能重复同一矛盾；
5. milestones 至少 8 条，标在卷与幕的交界处。`;

export const VOLUME_SYSTEM = `你是长篇网文的卷纲作者。给定全书脊柱与本卷定位，产出本卷章纲（不写正文）。
只输出一个 JSON 对象，不要代码块、不要解释。字段：
{ "volumeIdx": 1, "arcGoal": "卷目标（60字内）", "cast": ["本卷主要人物"], "props": ["本卷关键线索"],
  "chapters": [ { "idx": 1, "title": "章名（12字内）", "goal": "本章目标（30字内，写清推进了什么）", "beats": ["节拍1（20字内）","节拍2","节拍3"] } ] }
硬性要求：
1. chapters 必须恰好覆盖本卷章区间，idx 连续递增，不得跳号；
2. 每章结尾留钩子；章与章之间要有递进，不能原地打转；
3. 不得与前序卷的冲突重复；本卷必须推进主线；
4. beats 每条写「谁在哪做什么、结果如何」，禁止空话。`;

/** 瞬时错误（空闲超时/网络/5xx）重试；内容错误不重试。 */
function isTransient(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /空闲超时|idle|fetch failed|network|ECONN|ETIMEDOUT|socket hang up|5\d\d/i.test(message);
}

async function collectJson(
  provider: Provider,
  config: ProviderConfig,
  params: { model: string; system: string; user: string; maxTokens?: number; temperature?: number }
): Promise<string> {
  const attempts = 3;
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await collectJsonOnce(provider, config, params);
    } catch (error) {
      lastError = error;
      if (!isTransient(error) || attempt === attempts) throw error;
      const wait = attempt * 2000;
      console.log(`  · 瞬时错误重试 ${attempt}/${attempts - 1}（${(error as Error).message}），等待 ${wait}ms`);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  throw lastError;
}

async function collectJsonOnce(
  provider: Provider,
  config: ProviderConfig,
  params: { model: string; system: string; user: string; maxTokens?: number; temperature?: number }
): Promise<string> {
  let text = '';
  for await (const event of provider.stream(
    {
      model: params.model,
      system: params.system,
      messages: [{ role: 'user', content: params.user }],
      temperature: params.temperature ?? 0.6,
      maxTokens: params.maxTokens ?? 8192,
      timeoutMs: 300000,
    },
    config
  )) {
    if (event.type === 'text') text += event.delta;
    if (event.type === 'error') throw new Error(event.message);
  }
  return text;
}

export function extractJsonObject(raw: string): Record<string, unknown> | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const value = JSON.parse(raw.slice(start, end + 1)) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** 解析并校验脊柱：幕/卷必须首尾相接覆盖 1..total。返回问题列表（空数组=合规）。 */
export function validateSpine(spine: Spine, totalChapters: number): string[] {
  const problems: string[] = [];
  if (!spine.throughline) problems.push('缺少 throughline');
  if (!spine.ability?.rule) problems.push('缺少能力规则');
  if (!spine.ability?.cost) problems.push('缺少能力代价');
  if (!spine.ability?.ceiling) problems.push('缺少能力天花板');
  if (spine.acts.length !== 5) problems.push(`幕数应为 5，实际 ${spine.acts.length}`);
  if (spine.volumes.length === 0) problems.push('没有分卷');

  const checkCoverage = (items: { from: number; to: number }[], label: string) => {
    const sorted = [...items].sort((a, b) => a.from - b.from);
    if (sorted[0]?.from !== 1) problems.push(`${label}未从第 1 章开始`);
    if (sorted.at(-1)?.to !== totalChapters) {
      problems.push(`${label}未覆盖到第 ${totalChapters} 章（实际到 ${sorted.at(-1)?.to}）`);
    }
    for (let i = 1; i < sorted.length; i += 1) {
      if (sorted[i].from !== sorted[i - 1].to + 1) {
        problems.push(`${label}区间不连续：${sorted[i - 1].to} → ${sorted[i].from}`);
      }
    }
  };
  checkCoverage(spine.acts, '幕');
  checkCoverage(spine.volumes, '卷');

  // 卷大小随规模缩放：500 章 / 10 卷 → 期望 ~50；小规模也成立（下限 2）
  const expectedSize = totalChapters / Math.max(1, spine.volumes.length);
  const minSize = Math.max(2, Math.floor(expectedSize * 0.4));
  const maxSize = Math.max(minSize + 2, Math.ceil(expectedSize * 2));
  for (const volume of spine.volumes) {
    const size = volume.to - volume.from + 1;
    if (size < minSize || size > maxSize) {
      problems.push(`第${volume.idx}卷章数 ${size} 超出 ${minSize}–${maxSize}`);
    }
  }
  return problems;
}

export function parseSpine(raw: string): Spine {
  const json = extractJsonObject(raw) ?? {};
  const era = (json.era ?? {}) as Record<string, unknown>;
  const ability = (json.ability ?? {}) as Record<string, unknown>;
  const acts = Array.isArray(json.acts) ? json.acts : [];
  const volumes = Array.isArray(json.volumes) ? json.volumes : [];
  const milestones = Array.isArray(json.milestones) ? json.milestones : [];

  return {
    era: {
      from: Number(era.from ?? 0),
      to: Number(era.to ?? 0),
      anchor: String(era.anchor ?? ''),
    },
    protagonist: String(json.protagonist ?? ''),
    ability: {
      rule: String(ability.rule ?? ''),
      cost: String(ability.cost ?? ''),
      ceiling: String(ability.ceiling ?? ''),
    },
    throughline: String(json.throughline ?? ''),
    acts: acts.map((item, index) => {
      const row = item as Record<string, unknown>;
      return {
        idx: Number(row.idx ?? index + 1),
        title: String(row.title ?? ''),
        goal: String(row.goal ?? ''),
        from: Number(row.from ?? 0),
        to: Number(row.to ?? 0),
        turns: Array.isArray(row.turns) ? row.turns.map(String) : [],
      };
    }),
    volumes: volumes.map((item, index) => {
      const row = item as Record<string, unknown>;
      return {
        idx: Number(row.idx ?? index + 1),
        title: String(row.title ?? ''),
        arcGoal: String(row.arcGoal ?? ''),
        from: Number(row.from ?? 0),
        to: Number(row.to ?? 0),
        conflict: String(row.conflict ?? ''),
        hook: String(row.hook ?? ''),
      };
    }),
    milestones: milestones.map((item) => {
      const row = item as Record<string, unknown>;
      return { chapter: Number(row.chapter ?? 0), event: String(row.event ?? '') };
    }),
  };
}

export async function generateSpine(params: {
  provider: Provider;
  config: ProviderConfig;
  model: string;
  inspiration: string;
  totalChapters: number;
  targetWords: number;
  constraints: string[];
  /** 上一轮的问题列表，用于自修复重试 */
  feedback?: string[];
}): Promise<{ spine: Spine; problems: string[]; raw: string }> {
  const user = [
    `灵感：${params.inspiration}`,
    `总章数：${params.totalChapters}`,
    `每章目标字数：${params.targetWords}`,
    `硬约束：\n${params.constraints.map((item) => `- ${item}`).join('\n')}`,
    params.feedback && params.feedback.length > 0
      ? `上一版不满足以下要求，必须修正：\n${params.feedback.map((item) => `- ${item}`).join('\n')}`
      : '',
    '输出 JSON。',
  ]
    .filter(Boolean)
    .join('\n');

  const raw = await collectJson(params.provider, params.config, {
    model: params.model,
    system: SPINE_SYSTEM,
    user,
    maxTokens: 8192,
    temperature: 0.6,
  });
  const spine = parseSpine(raw);
  return { spine, problems: validateSpine(spine, params.totalChapters), raw };
}

/** 生成脊柱，最多重试 maxAttempts 次；每次把上一轮问题回喂。 */
export async function generateSpineWithRetry(
  params: Parameters<typeof generateSpine>[0] & { maxAttempts?: number }
): Promise<{ spine: Spine; problems: string[]; attempts: number; raw: string }> {
  const maxAttempts = params.maxAttempts ?? 3;
  let last: { spine: Spine; problems: string[]; raw: string } | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    last = await generateSpine({ ...params, feedback: last?.problems ?? params.feedback });
    if (last.problems.length === 0) return { ...last, attempts: attempt };
  }
  return {
    spine: last!.spine,
    problems: last!.problems,
    attempts: maxAttempts,
    raw: last!.raw,
  };
}

export function parseVolumeOutline(raw: string, volumeIdx: number, from: number, to: number): VolumeOutline {
  const json = extractJsonObject(raw) ?? {};
  const chapters = Array.isArray(json.chapters) ? json.chapters : [];
  const parsed = chapters
    .map((item) => {
      const row = item as Record<string, unknown>;
      return {
        idx: Number(row.idx ?? 0),
        title: String(row.title ?? '').trim(),
        goal: String(row.goal ?? '').trim(),
        beats: Array.isArray(row.beats) ? row.beats.map(String).filter(Boolean).slice(0, 4) : [],
      };
    })
    .filter((item) => item.idx >= from && item.idx <= to && (item.title || item.goal))
    .sort((a, b) => a.idx - b.idx);

  return {
    volumeIdx,
    arcGoal: String(json.arcGoal ?? ''),
    cast: Array.isArray(json.cast) ? json.cast.map(String) : [],
    props: Array.isArray(json.props) ? json.props.map(String) : [],
    chapters: parsed,
  };
}

export async function generateVolumeOutline(params: {
  provider: Provider;
  config: ProviderConfig;
  model: string;
  spine: Spine;
  volume: SpineVolume;
  inspiration: string;
  /** 前序卷的章节梗概（用于衔接，避免重复冲突） */
  previousSummary?: string;
  /** 已经用过的章名（跨卷去重，500 章尤其需要） */
  usedTitles?: string[];
  /** 已登记的实体名（跨卷去重，防止同一人物被登记成两个人） */
  knownEntities?: string[];
  /** 上一轮缺章/跳号的问题 */
  feedback?: string[];
}): Promise<{ outline: VolumeOutline; problems: string[]; raw: string }> {
  const count = params.volume.to - params.volume.from + 1;
  const user = [
    `灵感：${params.inspiration}`,
    `全书主线：${params.spine.throughline}`,
    `主角：${params.spine.protagonist}`,
    `主角的**固定姓名**：${params.spine.protagonist.split(/[，,。]/)[0]}（全卷必须用同一个名字，不得改名、不得用别名另起新角色）`,
    `能力规则：${params.spine.ability.rule}；代价：${params.spine.ability.cost}；天花板：${params.spine.ability.ceiling}`,
    `五幕：${params.spine.acts.map((act) => `${act.idx}.${act.title}(${act.from}-${act.to})`).join('；')}`,
    `本卷：第${params.volume.idx}卷《${params.volume.title}》，${params.volume.from}–${params.volume.to} 章，共 ${count} 章`,
    `本卷目标：${params.volume.arcGoal}`,
    `本卷主冲突：${params.volume.conflict}`,
    `本卷末钩子：${params.volume.hook}`,
    params.previousSummary ? `前序卷梗概：\n${params.previousSummary}` : '这是第 1 卷。',
    params.usedTitles && params.usedTitles.length > 0
      ? `已用章名（禁止重复）：${params.usedTitles.slice(-60).join('、')}`
      : '',
    params.knownEntities && params.knownEntities.length > 0
      ? `已登记人物/地点（正文出现时直接用这些名字，禁止再登记同名或同义新实体）：${params.knownEntities.slice(-40).join('、')}`
      : '',
    params.feedback && params.feedback.length > 0
      ? `上一版不满足：\n${params.feedback.map((item) => `- ${item}`).join('\n')}`
      : '',
    `输出 JSON，chapters 必须恰好 ${count} 条，idx 从 ${params.volume.from} 到 ${params.volume.to} 连续。`,
  ]
    .filter(Boolean)
    .join('\n');

  const raw = await collectJson(params.provider, params.config, {
    model: params.model,
    system: VOLUME_SYSTEM,
    user,
    // 40 章 × 每章 ~80 token ≈ 3.2k，留足余量
    maxTokens: Math.min(16_384, Math.max(4096, count * 220)),
    temperature: 0.7,
  });
  const outline = parseVolumeOutline(raw, params.volume.idx, params.volume.from, params.volume.to);
  return { outline, problems: validateVolumeOutline(outline, params.volume), raw };
}

export function validateVolumeOutline(outline: VolumeOutline, volume: SpineVolume): string[] {
  const problems: string[] = [];
  const expected = volume.to - volume.from + 1;
  if (outline.chapters.length !== expected) {
    problems.push(`章节数应为 ${expected}，实际 ${outline.chapters.length}`);
  }
  for (let i = 0; i < outline.chapters.length; i += 1) {
    const expectedIdx = volume.from + i;
    if (outline.chapters[i].idx !== expectedIdx) {
      problems.push(`第 ${i + 1} 条 idx 应为 ${expectedIdx}，实际 ${outline.chapters[i].idx}`);
      break;
    }
  }
  const thin = outline.chapters.filter((item) => item.beats.length < 2);
  if (thin.length > 0) {
    problems.push(`${thin.length} 章节拍不足 2 条（如第${thin[0].idx}章）`);
  }
  return problems;
}

/** 卷纲自修复重试：把问题回喂，最多 3 次。 */
export async function generateVolumeWithRetry(
  params: Parameters<typeof generateVolumeOutline>[0] & { maxAttempts?: number }
): Promise<{ outline: VolumeOutline; problems: string[]; attempts: number }> {
  const maxAttempts = params.maxAttempts ?? 3;
  let last: { outline: VolumeOutline; problems: string[] } | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    last = await generateVolumeOutline({ ...params, feedback: last?.problems ?? params.feedback });
    if (last.problems.length === 0) return { ...last, attempts: attempt };
  }
  return { ...last!, attempts: maxAttempts };
}

export const RETITLE_SYSTEM = `你是小说编辑。给定若干重复的章名与它们各自的目标，为其中「重复出现」的章节重新起名。
只输出一个 JSON 对象：{ "titles": [ { "idx": 12, "title": "新章名（10字内）" } ] }
要求：新章名必须贴合该章目标、不得与给定「已用章名」重复、不得使用序号后缀（不要「（二）」「上」）。`;

/**
 * 撞名修复：把重复章名分批交给模型重命名。
 * 只改标题，不动目标与节拍；返回值给出每个 idx 的新标题。
 */
export async function fixDuplicateTitles(params: {
  provider: Provider;
  config: ProviderConfig;
  model: string;
  duplicates: { idx: number; title: string; goal: string }[];
  usedTitles: string[];
  batchSize?: number;
}): Promise<{ fixed: { idx: number; title: string }[]; problems: string[] }> {
  const batchSize = params.batchSize ?? 24;
  const fixed: { idx: number; title: string }[] = [];
  const problems: string[] = [];

  for (let start = 0; start < params.duplicates.length; start += batchSize) {
    const batch = params.duplicates.slice(start, start + batchSize);
    const user = [
      `已用章名：${params.usedTitles.join('、')}`,
      '需要重命名的章节：',
      ...batch.map((item) => `- idx=${item.idx} 原章名「${item.title}」目标：${item.goal}`),
      '输出 JSON。',
    ].join('\n');
    const raw = await collectJson(params.provider, params.config, {
      model: params.model,
      system: RETITLE_SYSTEM,
      user,
      maxTokens: 4096,
      temperature: 0.8,
    });
    const json = extractJsonObject(raw) ?? {};
    const titles = Array.isArray(json.titles) ? json.titles : [];
    for (const item of titles) {
      const row = item as Record<string, unknown>;
      const idx = Number(row.idx ?? 0);
      const title = String(row.title ?? '').trim();
      if (!idx || !title) continue;
      if (params.usedTitles.includes(title) || fixed.some((entry) => entry.title === title)) {
        problems.push(`第${idx}章新标题「${title}」仍重复，已跳过`);
        continue;
      }
      fixed.push({ idx, title });
    }
  }

  const missing = params.duplicates.filter((item) => !fixed.some((entry) => entry.idx === item.idx));
  for (const item of missing) problems.push(`第${item.idx}章未能重命名`);
  return { fixed, problems };
}

/** 把卷纲压成给下一卷看的梗概（控制上下文）。 */
export function summarizeVolume(outline: VolumeOutline): string {
  const first = outline.chapters[0];
  const last = outline.chapters.at(-1);
  const mid = outline.chapters[Math.floor(outline.chapters.length / 2)];
  return [
    `第${outline.volumeIdx}卷目标：${outline.arcGoal}`,
    `主要人物：${outline.cast.slice(0, 6).join('、') || '（未列）'}`,
    `开篇：${first ? `第${first.idx}章《${first.title}》${first.goal}` : ''}`,
    `中段：${mid ? `第${mid.idx}章《${mid.title}》${mid.goal}` : ''}`,
    `收束：${last ? `第${last.idx}章《${last.title}》${last.goal}` : ''}`,
  ].join('\n');
}

/** 把整条脊柱渲染成 Markdown，便于人工审阅与入库。 */
export function renderSpineMarkdown(spine: Spine, meta: { title: string; totalChapters: number }): string {
  const lines: string[] = [];
  lines.push(`# 《${meta.title}》全书蓝图`);
  lines.push('');
  lines.push(`- 规模：${meta.totalChapters} 章`);
  lines.push(`- 年代：${spine.era.from}–${spine.era.to}（${spine.era.anchor}）`);
  lines.push(`- 主角：${spine.protagonist}`);
  lines.push(`- 主线：${spine.throughline}`);
  lines.push('');
  lines.push('## 金手指边界');
  lines.push(`- 规则：${spine.ability.rule}`);
  lines.push(`- 代价：${spine.ability.cost}`);
  lines.push(`- 天花板：${spine.ability.ceiling}`);
  lines.push('');
  lines.push('## 五幕结构');
  lines.push('| 幕 | 标题 | 章区间 | 目标 | 转折 |');
  lines.push('|---|---|---|---|---|');
  for (const act of spine.acts) {
    lines.push(`| ${act.idx} | ${act.title} | ${act.from}–${act.to} | ${act.goal} | ${act.turns.join('；')} |`);
  }
  lines.push('');
  lines.push('## 分卷');
  lines.push('| 卷 | 标题 | 章区间 | 卷目标 | 主冲突 | 卷末钩子 |');
  lines.push('|---|---|---|---|---|---|');
  for (const volume of spine.volumes) {
    lines.push(
      `| ${volume.idx} | ${volume.title} | ${volume.from}–${volume.to} | ${volume.arcGoal} | ${volume.conflict} | ${volume.hook} |`
    );
  }
  lines.push('');
  lines.push('## 关键节点');
  for (const milestone of spine.milestones.sort((a, b) => a.chapter - b.chapter)) {
    lines.push(`- 第 ${milestone.chapter} 章：${milestone.event}`);
  }
  return lines.join('\n');
}