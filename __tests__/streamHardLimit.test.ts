import { describe, expect, it } from 'vitest';
import { streamOpenAI } from '@/agent/providers/openai';
import type { ChatRequest, FetchLike, StreamEvent } from '@/agent/providers/types';

describe('滴流请求的总时长硬上限', () => {
  it('持续给数据但整体过慢时，在 2×timeoutMs 内中止', async () => {
    const encoder = new TextEncoder();
    const fetchImpl: FetchLike = async (_url, init) => {
      const signal = init?.signal;
      const stream = new ReadableStream({
        start(controller) {
          // 每 60ms 滴一滴 keep-alive，模拟上游“一直有数据但极慢”。
          const timer = setInterval(() => {
            try {
              controller.enqueue(encoder.encode(': keep-alive\n\n'));
            } catch {
              // 流已关闭
            }
          }, 60);
          signal?.addEventListener('abort', () => {
            clearInterval(timer);
            try {
              controller.error(new DOMException('aborted', 'AbortError'));
            } catch {
              // 已关闭
            }
          });
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };

    const request: ChatRequest = {
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      timeoutMs: 600, // 硬上限 = 1200ms
      idleTimeoutMs: 5_000, // idle 永不触发（每 60ms 有数据）
    };

    const events: StreamEvent[] = [];
    const started = Date.now();
    for await (const event of streamOpenAI(request, { apiKey: 'test', fetchImpl })) {
      events.push(event);
    }
    const elapsed = Date.now() - started;

    expect(events.some((event) => event.type === 'error')).toBe(true);
    expect(elapsed).toBeLessThan(3_000);
    expect(elapsed).toBeGreaterThanOrEqual(1_000);
  });
});