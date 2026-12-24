import { describe, expect, it } from 'vitest';
import {
  buildOutlinePrompt,
  parseOutline,
  SHORT_STORY_SYSTEM,
} from '@/domain/pipeline/outlineSchema';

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

describe.skipIf(!enabled)('live short story', () => {
  it('短篇生成三章闭合弧线', async () => {
    const raw = await complete(
      SHORT_STORY_SYSTEM,
      buildOutlinePrompt({
        title: '夜渡无归人',
        genre: '悬疑',
        premise: '渡口少年替亡父摆渡，夜船上出现不该存在的乘客',
        protagonist: '沈舟',
        person: 'third',
        voice: 'limited',
        styleJson: JSON.stringify({ tone: '冷峻克制' }),
        startIdx: 1,
        count: 3,
        existing: [],
        short: true,
      }),
      2048
    );
    const outline = parseOutline(raw, 1, 3);
    console.log('SHORT_OUTLINE', JSON.stringify(outline, null, 2));
    expect(outline.chapters.length).toBe(3);
    outline.chapters.forEach((item, index) => {
      expect(item.idx).toBe(index + 1);
      expect(item.title.length).toBeGreaterThan(0);
      expect(item.goal.length).toBeGreaterThan(0);
      expect(item.beats.length).toBeGreaterThanOrEqual(2);
    });
  }, 120_000);
});