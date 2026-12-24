import { parseWorkStyle } from '@/domain/workDraftSchema';

export type OutlineChapter = { idx: number; title: string; goal: string; beats: string[] };
export type Outline = { volumeTitle: string; arcGoal: string; chapters: OutlineChapter[] };

export const OUTLINE_SYSTEM = `你是小说大纲作者。先给全书搭骨架，不写正文。
只输出一个 JSON 对象，不要代码块、不要解释。字段：
volumeTitle 卷名（12 字内）、arcGoal 本卷主线目标（40 字内）、
chapters 章节数组，每项：idx 章节序号（从 startIdx 连续递增）、title 章节名（12 字内）、goal 本章目标（30 字内，写清推进了什么）、beats 场景节拍 2-3 条（每条 20 字内，写清谁在哪做什么、结果如何）。
要求：章与章之间要有递进，每章结尾留钩子；不要写正文，不要出现对话描写。`;

export const SHORT_STORY_SYSTEM = `你是短篇小说作者。为一篇三章短篇搭骨架，起、承、合各一章。
只输出一个 JSON 对象，不要代码块、不要解释。字段：
volumeTitle 篇名（12 字内）、arcGoal 故事核心（40 字内）、
chapters 章节数组，每项：idx 章节序号（1、2、3 连续）、title 章节名（12 字内）、goal 本章目标（30 字内）、beats 场景节拍 2-3 条（每条 20 字内）。
弧线要求：第 1 章起——建立处境与钩子；第 2 章承——冲突升级、代价显现；第 3 章合——选择与收束、留余味。三章必须闭合，不要开放式结尾。`;

export function buildOutlinePrompt(input: {
  title: string;
  genre: string | null;
  premise: string | null;
  protagonist: string | null;
  person: string | null;
  voice: string | null;
  styleJson: string | null;
  startIdx: number;
  count: number;
  existing: { idx: number; title: string | null }[];
  short?: boolean;
}): string {
  const style = parseWorkStyle(input.styleJson ?? '');
  const lines = [
    `书名：${input.title}`,
    `题材：${input.genre ?? '（未指定）'}`,
    `主角：${input.protagonist ?? '（未指定）'}`,
    `核心冲突：${input.premise ?? '（未指定）'}`,
    `人称：${input.person === 'first' ? '第一人称' : '第三人称'}`,
    `视角：${input.voice === 'omniscient' ? '全知' : '限制'}`,
    style.tone ? `文风：${style.tone}` : '',
    `本次规划第 ${input.startIdx} 到 ${input.startIdx + input.count - 1} 章，共 ${input.count} 章。`,
    input.existing.length > 0
      ? `已有章节：${input.existing.map((item) => `第${item.idx}章 ${item.title ?? ''}`).join('；')}。避免重复，保持衔接。`
      : '这是全书开篇，从第 1 章开始。',
    input.short ? '这是短篇：三章闭合，起承合各一章，第 3 章必须收束。' : '',
    '输出 JSON。',
  ];
  return lines.filter(Boolean).join('\n');
}

function extractJson(raw: string): Record<string, unknown> | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const value = JSON.parse(raw.slice(start, end + 1));
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function parseOutline(raw: string, startIdx: number, count: number): Outline {
  const json = extractJson(raw) ?? {};
  const rawChapters = Array.isArray(json.chapters) ? json.chapters : [];
  const parsed: OutlineChapter[] = [];
  for (const item of rawChapters) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    const goal = typeof row.goal === 'string' ? row.goal.trim() : '';
    const beats = Array.isArray(row.beats)
      ? row.beats
          .filter((beat): beat is string => typeof beat === 'string' && beat.trim().length > 0)
          .map((beat) => beat.trim())
          .slice(0, 4)
      : [];
    if (!title && !goal) continue;
    parsed.push({
      idx: 0,
      title: title || goal || `第${parsed.length + 1}章`,
      goal: goal || title,
      beats,
    });
  }
  if (parsed.length === 0) throw new Error('模型没有给出可用的章纲');
  parsed.forEach((item, index) => {
    item.idx = startIdx + index;
  });
  return {
    volumeTitle:
      typeof json.volumeTitle === 'string' && json.volumeTitle.trim()
        ? json.volumeTitle.trim()
        : '第一卷',
    arcGoal: typeof json.arcGoal === 'string' ? json.arcGoal.trim() : '',
    chapters: parsed.slice(0, count),
  };
}