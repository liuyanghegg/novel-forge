import { describe, expect, it } from 'vitest';
import {
  buildChatPrompt,
  buildDraftPrompt,
  CHAT_SYSTEM,
  DRAFT_SYSTEM,
  parseChatReply,
  parseWorkDraft,
  parseWorkStyle,
  STYLE_SYSTEM,
} from '@/domain/workDraftSchema';

const KEY = process.env.LIVE_MODEL_KEY;
const BASE = process.env.LIVE_MODEL_BASE;
const MODEL = process.env.LIVE_MODEL_NAME ?? 'DeepSeek-V4.1-Flash-1017';
const enabled = Boolean(KEY && BASE);

async function complete(system: string, user: string, maxTokens: number): Promise<string> {
  const response = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({
      model: MODEL,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      max_tokens: maxTokens,
      temperature: 0.7,
    }),
  });
  const data = (await response.json()) as {
    choices?: { message?: { content?: string } }[];
    error?: { message?: string };
  };
  if (!response.ok) throw new Error(data.error?.message ?? `HTTP ${response.status}`);
  return data.choices?.[0]?.message?.content ?? '';
}

describe.skipIf(!enabled)('live work draft', () => {
  it('一句话灵感能补全成完整设定', async () => {
    const raw = await complete(
      DRAFT_SYSTEM,
      buildDraftPrompt({ inspiration: '渡口少年替亡父摆渡，某夜船上多了一个不该存在的乘客' }),
      900
    );
    const draft = parseWorkDraft(raw);
    console.log('DRAFT', JSON.stringify(draft, null, 2));
    expect(draft.title.length).toBeGreaterThan(0);
    expect(draft.protagonist.length).toBeGreaterThan(0);
    expect(draft.planChapters).toBeGreaterThan(10);
    expect(['first', 'third']).toContain(draft.narrativePerson);
  }, 150_000);

  it('参考文章能提取文风', async () => {
    const sample =
      '雨停在半夜。张三把船绳在桩上绕了三圈，多绕的那一圈是给父亲留的。' +
      '江面很黑，黑得像有人把灯收走了。他听见水响，抬头看见船头坐着一个人，' +
      '衣裳是干的，头发也是干的。张三没有问，只把桨横在膝上。';
    const raw = await complete(STYLE_SYSTEM, `参考文章：\n${sample.repeat(3)}`, 700);
    const style = parseWorkStyle(raw);
    console.log('STYLE', JSON.stringify(style, null, 2));
    expect(style.tone.length + style.summary.length).toBeGreaterThan(4);
  }, 150_000);

  it('能和用户聊着把设定定下来', async () => {
    const history = [
      { role: 'user' as const, content: '我想写一个渡口少年替亡父摆渡的故事，你帮我定一下设定。' },
    ];
    const raw = await complete(
      CHAT_SYSTEM,
      buildChatPrompt(history, { inspiration: '渡口少年替亡父摆渡' }),
      900
    );
    const result = parseChatReply(raw);
    console.log('CHAT', JSON.stringify(result, null, 2));
    expect(result.reply.length).toBeGreaterThan(0);
    expect(result.draft.title.length).toBeGreaterThan(0);
  }, 150_000);
});