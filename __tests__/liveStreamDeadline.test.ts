import { describe, expect, it } from 'vitest';
import { compatibleProvider } from '@/agent/providers/openai';
import type { FetchLike } from '@/agent/providers/types';

const KEY = process.env.LIVE_MODEL_KEY;
const BASE = process.env.LIVE_MODEL_BASE;
const MODEL = process.env.LIVE_MODEL_NAME ?? 'GLM-5.2';
const enabled = Boolean(KEY && BASE);

describe.skipIf(!enabled)('真实模型 deadline 诊断', () => {
  it('流式输出中的大请求会在 2×timeoutMs 被硬上限中止', async () => {
    const events: string[] = [];
    const started = Date.now();
    for await (const event of compatibleProvider.stream(
      {
        model: MODEL,
        messages: [
          {
            role: 'user',
            content: '请连续输出三千个汉字的小说正文，不要停，不要总结。',
          },
        ],
        maxTokens: 8192,
        timeoutMs: 6_000, // 硬上限 12s
        idleTimeoutMs: 30_000, // idle 不会触发（持续输出）
      },
      { apiKey: KEY as string, baseUrl: BASE, fetchImpl: fetch as unknown as FetchLike }
    )) {
      events.push(event.type === 'error' ? `error:${event.message}` : event.type);
    }
    const elapsed = Date.now() - started;
    const error = events.find((item) => item.startsWith('error:'));
    console.log('DIAG2_ELAPSED', elapsed, error ?? 'no-error', 'count=' + events.length);
    expect(elapsed).toBeLessThan(30_000);
  }, 120_000);
});