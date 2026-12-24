import { describe, expect, it } from 'vitest';
import { buildGeminiContents, buildGeminiRequest, streamGemini } from '../src/agent/providers/gemini';
import type { ChatRequest, FetchLike, StreamEvent } from '../src/agent/providers/types';

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}

async function collect(gen: AsyncGenerator<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of gen) events.push(event);
  return events;
}

const request: ChatRequest = {
  model: 'gemini-test',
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

describe('Gemini 适配器', () => {
  it('system 进 systemInstruction，工具进 functionDeclarations', () => {
    const body = buildGeminiRequest(request);
    expect(body.systemInstruction).toEqual({ parts: [{ text: '你是写手' }] });
    const tools = body.tools as { functionDeclarations: { name: string }[] }[];
    expect(tools[0].functionDeclarations[0].name).toBe('read_blueprint');
    expect(body.generationConfig).toEqual({ temperature: 0.8, maxOutputTokens: 2048 });
  });

  it('工具调用与结果按 model/user 轮次转换', () => {
    const contents = buildGeminiContents([
      { role: 'user', content: '写第一章' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'call_1', name: 'read_blueprint', argsRaw: '{"chapter_id":"ch_1"}' }],
      },
      { role: 'tool', toolCallId: 'call_1', content: '{"goal":"开场"}' },
    ]);

    expect(contents[1].role).toBe('model');
    expect(contents[1].parts[0]).toEqual({
      functionCall: { name: 'read_blueprint', args: { chapter_id: 'ch_1' } },
    });
    expect(contents[2].role).toBe('user');
    expect(contents[2].parts[0]).toMatchObject({
      functionResponse: { name: 'read_blueprint' },
    });
  });

  it('解析文本、函数调用、用量与结束原因', async () => {
    const chunks = [
      'data: {"candidates":[{"content":{"parts":[{"text":"张三"}]}}]}\n\n',
      'data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"read_blueprint","args":{"chapter_id":"ch_1"}}}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":90,"candidatesTokenCount":30}}\n\n',
    ];
    const fetchImpl: FetchLike = async () => sseResponse(chunks);

    const events = await collect(streamGemini(request, { apiKey: 'k', fetchImpl }));

    expect(events.filter((e) => e.type === 'text').map((e) => (e as { delta: string }).delta).join('')).toBe(
      '张三'
    );
    const call = events.find((e) => e.type === 'tool_call');
    expect(call).toMatchObject({ name: 'read_blueprint' });
    expect(JSON.parse((call as { argsRaw: string }).argsRaw)).toEqual({ chapter_id: 'ch_1' });
    expect(events.find((e) => e.type === 'usage')).toMatchObject({ inputTokens: 90, outputTokens: 30 });
    expect(events[events.length - 1]).toMatchObject({ type: 'done', finishReason: 'tool_calls' });
  });

  it('无工具调用时按 STOP 收尾', async () => {
    const chunks = ['data: {"candidates":[{"content":{"parts":[{"text":"完"}]},"finishReason":"STOP"}]}\n\n'];
    const fetchImpl: FetchLike = async () => sseResponse(chunks);
    const events = await collect(streamGemini(request, { apiKey: 'k', fetchImpl }));
    expect(events[events.length - 1]).toMatchObject({ type: 'done', finishReason: 'stop' });
  });

  it('鉴权失败归一化为 auth', async () => {
    const fetchImpl: FetchLike = async () => new Response('invalid key', { status: 400 });
    const events = await collect(streamGemini(request, { apiKey: 'bad', fetchImpl }));
    expect(events[0].type).toBe('error');
  });
});