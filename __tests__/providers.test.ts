import { describe, expect, it } from 'vitest';
import { buildAnthropicMessages, buildAnthropicRequest, streamAnthropic } from '../src/agent/providers/anthropic';
import { buildOpenAIRequest, streamOpenAI, toOpenAIMessages } from '../src/agent/providers/openai';
import { createSseParser } from '../src/agent/providers/sse';
import type { ChatRequest, FetchLike, StreamEvent } from '../src/agent/providers/types';

function sseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { status });
}

function fakeFetch(response: Response): FetchLike {
  return async () => response;
}

async function collect(gen: AsyncGenerator<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of gen) events.push(event);
  return events;
}

const baseRequest: ChatRequest = {
  model: 'test-model',
  system: '你是写手',
  messages: [{ role: 'user', content: '写第一章' }],
  tools: [
    {
      name: 'read_blueprint',
      description: '读取蓝图',
      parameters: { type: 'object', properties: { chapter_id: { type: 'string' } } },
    },
  ],
  temperature: 0.8,
  maxTokens: 2048,
};

describe('createSseParser', () => {
  it('跨 chunk 拼出完整事件', () => {
    const parse = createSseParser();
    expect(parse('data: {"a"')).toEqual([]);
    expect(parse(':1}\n\n')).toEqual([{ event: undefined, data: '{"a":1}' }]);
  });

  it('一个 chunk 含多个事件', () => {
    const parse = createSseParser();
    const events = parse('data: 1\n\ndata: 2\n\n');
    expect(events.map((e) => e.data)).toEqual(['1', '2']);
  });

  it('忽略注释行、支持 event 名与多行 data', () => {
    const parse = createSseParser();
    const events = parse(': ping\nevent: content_block_delta\ndata: line1\ndata: line2\n\n');
    expect(events).toHaveLength(1);
    expect(events[0].event).toBe('content_block_delta');
    expect(events[0].data).toBe('line1\nline2');
  });

  it('兼容 CRLF 分隔', () => {
    const parse = createSseParser();
    expect(parse('data: x\r\n\r\n')).toHaveLength(1);
  });
});

describe('OpenAI 适配器', () => {
  it('请求体包含 system、tools 与 stream 选项', () => {
    const body = buildOpenAIRequest(baseRequest);
    expect(body.stream).toBe(true);
    expect(body.stream_options).toEqual({ include_usage: true });
    expect((body.messages as unknown[]).length).toBe(2);
    expect((body.tools as { function: { name: string } }[])[0].function.name).toBe('read_blueprint');
    expect(body.max_tokens).toBe(2048);
  });

  it('assistant 的工具调用转成 tool_calls，tool 消息带 tool_call_id', () => {
    const messages = toOpenAIMessages([
      { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'read_entity', argsRaw: '{}' }] },
      { role: 'tool', toolCallId: 'call_1', content: '{"name":"张三"}' },
    ]);
    expect(messages[0]).toMatchObject({ role: 'assistant', content: null });
    expect(messages[1]).toMatchObject({ role: 'tool', tool_call_id: 'call_1' });
  });

  it('解析文本增量、分片工具调用、用量与结束原因', async () => {
    const chunks = [
      'data: {"choices":[{"delta":{"content":"张"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"三"}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read_fact_snapshot","arguments":"{\\"work"}}]},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"_id\\":\\"w1\\"}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":100,"completion_tokens":20}}\n\n',
      'data: [DONE]\n\n',
    ];
    const events = await collect(
      streamOpenAI(baseRequest, { apiKey: 'k', fetchImpl: fakeFetch(sseResponse(chunks)) })
    );

    const text = events.filter((e) => e.type === 'text').map((e) => (e as { delta: string }).delta).join('');
    expect(text).toBe('张三');

    const toolCall = events.find((e) => e.type === 'tool_call');
    expect(toolCall).toMatchObject({ id: 'call_1', name: 'read_fact_snapshot' });
    expect(JSON.parse((toolCall as { argsRaw: string }).argsRaw)).toEqual({ work_id: 'w1' });

    expect(events.find((e) => e.type === 'usage')).toMatchObject({ inputTokens: 100, outputTokens: 20 });
    expect(events[events.length - 1]).toMatchObject({ type: 'done', finishReason: 'tool_calls' });
  });

  it('401 归一化为 auth 错误', async () => {
    const events = await collect(
      streamOpenAI(baseRequest, {
        apiKey: 'bad',
        fetchImpl: fakeFetch(new Response('{"error":"invalid key"}', { status: 401 })),
      })
    );
    expect(events[0]).toMatchObject({ type: 'error', code: 'auth' });
  });

  it('上下文超长文本识别为 context_overflow', async () => {
    const events = await collect(
      streamOpenAI(baseRequest, {
        apiKey: 'k',
        fetchImpl: fakeFetch(new Response('maximum context length exceeded', { status: 400 })),
      })
    );
    expect(events[0]).toMatchObject({ type: 'error', code: 'context_overflow' });
  });
});

describe('Anthropic 适配器', () => {
  it('system 提到顶层，tool_result 并入 user 内容块', () => {
    const converted = buildAnthropicMessages([
      { role: 'system', content: '你是写手' },
      { role: 'user', content: '写第一章' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'toolu_1', name: 'read_blueprint', argsRaw: '{"chapter_id":"ch_1"}' }] },
      { role: 'tool', toolCallId: 'toolu_1', content: '{"goal":"开场"}' },
    ]);

    expect(converted.system).toBe('你是写手');
    expect(converted.messages).toHaveLength(3);
    expect(converted.messages[1].content[0]).toMatchObject({ type: 'tool_use', id: 'toolu_1' });
    expect(converted.messages[2]).toMatchObject({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'toolu_1' }],
    });
  });

  it('请求体使用 input_schema 且 max_tokens 必有', () => {
    const body = buildAnthropicRequest(baseRequest);
    expect(body.max_tokens).toBe(2048);
    expect((body.tools as { input_schema: unknown }[])[0].input_schema).toBeDefined();
    expect(body.stream).toBe(true);
  });

  it('解析文本、分片工具入参、用量与 stop_reason', async () => {
    const chunks = [
      'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":120}}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"张三"}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"read_blueprint"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"chapter_id\\":"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"\\"ch_1\\"}"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":80}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ];
    const events = await collect(
      streamAnthropic(baseRequest, { apiKey: 'k', fetchImpl: fakeFetch(sseResponse(chunks)) })
    );

    expect(events.filter((e) => e.type === 'text').map((e) => (e as { delta: string }).delta).join('')).toBe(
      '张三'
    );
    const toolCall = events.find((e) => e.type === 'tool_call');
    expect(JSON.parse((toolCall as { argsRaw: string }).argsRaw)).toEqual({ chapter_id: 'ch_1' });
    expect(events.find((e) => e.type === 'usage')).toMatchObject({ inputTokens: 120, outputTokens: 80 });
    expect(events[events.length - 1]).toMatchObject({ type: 'done', finishReason: 'tool_calls' });
  });
});

describe('请求超时', () => {
  it('上游无响应时返回 network 错误，不无限挂起', async () => {
    const request: ChatRequest = {
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      timeoutMs: 30,
    };
    const events = await collect(
      streamOpenAI(request, {
        apiKey: 'k',
        // 真实 fetch 会在 signal abort 时 reject，这里模拟这一点。
        fetchImpl: ((_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError'))
            );
          })) as unknown as FetchLike,
      })
    );

    expect(events[0]).toMatchObject({ type: 'error', code: 'network' });
    expect((events[0] as { message: string }).message).toMatch(/超时|取消/);
  });
});