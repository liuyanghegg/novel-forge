import { describe, expect, it } from 'vitest';
import { streamOpenAI } from '@/agent/providers/openai';
import type { ChatRequest, FetchLike, StreamEvent } from '@/agent/providers/types';

describe('流式读取 idle 超时', () => {
  it('响应头返回后不再发数据 → 在 idle 超时后报错而非无限等待', async () => {
    const fetchImpl: FetchLike = async (_url, init) => {
      const signal = init?.signal;
      const stream = new ReadableStream({
        start(controller) {
          signal?.addEventListener('abort', () =>
            controller.error(new DOMException('aborted', 'AbortError'))
          );
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    };

    const request: ChatRequest = {
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      timeoutMs: 5_000,
      idleTimeoutMs: 200,
    };

    const events: StreamEvent[] = [];
    const started = Date.now();
    for await (const event of streamOpenAI(request, { apiKey: 'test', fetchImpl })) {
      events.push(event);
    }
    const elapsed = Date.now() - started;

    const error = events.find((event) => event.type === 'error');
    expect(error).toBeDefined();
    if (error && error.type === 'error') {
      expect(error.message).toContain('空闲超时');
    }
    expect(elapsed).toBeLessThan(3_000);
  });
});