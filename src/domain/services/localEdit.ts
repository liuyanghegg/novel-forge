import type { ProviderSession } from '@/agent/runtime/session';
import { replaceTextSelection } from './authorEditor';

export type LocalEditAction = 'rewrite' | 'expand' | 'polish' | 'continue' | 'custom';

const ACTION_PROMPT: Record<LocalEditAction, string> = {
  rewrite: '改写这段文字，保留原有事实、人物、时间与因果关系，只改善表达与叙事。',
  expand: '扩写这段文字，补充有意义的动作、感受与细节，不编造改变剧情的新事实。',
  polish: '润色这段文字，保留原意，减少套话与生硬表达，使其自然、具体、符合作者风格。',
  continue: '从这段文字的结尾自然续写，保持人物、设定、视角和节奏一致。',
  custom: '按作者的自定义要求处理这段文字，不改变未被要求修改的事实。',
};

export async function generateLocalCandidate(params: {
  session: ProviderSession;
  original: string;
  selectionStart: number;
  selectionEnd: number;
  action: LocalEditAction;
  instruction?: string;
  signal?: AbortSignal;
}): Promise<string> {
  const { original, selectionStart, selectionEnd, action, session } = params;
  const selected = original.slice(selectionStart, selectionEnd);
  if (!selected.trim()) throw new Error('先选中要处理的文字');
  const selectedIndex = original.slice(0, selectionStart).length;
  if (selectedIndex !== selectionStart) throw new Error('选区不唯一，请缩短选择范围');
  const system = `你是长篇小说作者的局部编辑助手。只根据给定章节和选中段落提供修改候选。
不得改变人物、世界观、事实状态和章节顺序，不输出解释、标题、Markdown 围栏或“修改后”等前缀。
输出要求：
1. 若是续写，只输出新增正文；否则只输出选中段落的替换文本。
2. 保留原有人名、时间、地点与剧情事实。
3. 不为了华丽而堆砌修辞，不替作者决定故事走向。`;
  const user = [
    `操作：${ACTION_PROMPT[action]}`,
    params.instruction?.trim() ? `作者补充要求：${params.instruction.trim()}` : '',
    '【本章正文】', original,
    '【需要处理的选中段落】', selected,
  ].filter(Boolean).join('\n\n');
  let text = '';
  // 输出上限按「选中/整章」长度动态申请（中文约 1 字≈1 token，留足余量），
  // 上限仍由模型配置的 maxOutputTokens 约束。不再硬截到 6000，长章也能完整改写。
  const neededTokens = Math.ceil(selected.length * 1.6) + 2_048;
  const maxTokens = Math.max(4_096, Math.min(session.maxOutputTokens ?? 16_384, neededTokens));
  for await (const event of session.provider.stream({
    model: session.model,
    system,
    messages: [{ role: 'user', content: user }],
    temperature: 0.55,
    maxTokens,
    timeoutMs: Math.max(180_000, Math.min(900_000, neededTokens * 60)),
    signal: params.signal,
  }, session.config)) {
    if (event.type === 'text') text += event.delta;
    if (event.type === 'error') throw new Error(event.message);
  }
  const candidate = text.trim().replace(/^```(?:text|markdown)?\s*/i, '').replace(/```$/, '').trim();
  if (!candidate) throw new Error('模型没有返回可用候选，请重试');
  return action === 'continue'
    ? replaceTextSelection(original, selectionEnd, selectionEnd, `\n${candidate}`)
    : candidate;
}

export function buildCandidateDocument(params: {
  original: string;
  start: number;
  end: number;
  action: LocalEditAction;
  candidate: string;
}): string {
  if (params.action === 'continue') return params.candidate;
  return replaceTextSelection(params.original, params.start, params.end, params.candidate);
}
