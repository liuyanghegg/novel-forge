import { createSseParser, safeJsonParse } from './sse';
import {
  loadDefaultFetch,
  mapHttpError,
  readSseBody,
  type ChatMessage,
  type ChatRequest,
  type Provider,
  type ProviderConfig,
  type StreamEvent,
  type ToolCall,
} from './types';

export const OPENAI_DEFAULT_BASE = 'https://api.openai.com/v1';

type OpenAIMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: unknown[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export function toOpenAIMessages(messages: ChatMessage[]): OpenAIMessage[] {
  return messages.map((message) => {
    if (message.role === 'system' || message.role === 'user') {
      return { role: message.role, content: message.content };
    }
    if (message.role === 'tool') {
      return { role: 'tool', tool_call_id: message.toolCallId, content: message.content };
    }
    const base: OpenAIMessage = {
      role: 'assistant',
      content: message.content.length > 0 ? message.content : null,
    };
    if (message.toolCalls && message.toolCalls.length > 0) {
      base.tool_calls = message.toolCalls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: call.argsRaw },
      }));
    }
    return base;
  });
}

export function buildOpenAIRequest(request: ChatRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: request.model,
    messages: toOpenAIMessages(
      request.system ? [{ role: 'system', content: request.system }, ...request.messages] : request.messages
    ),
    stream: true,
    stream_options: { include_usage: true },
  };
  if (request.tools && request.tools.length > 0) {
    body.tools = request.tools.map((tool) => ({
      type: 'function',
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    }));
    if (request.toolChoice === 'required') {
      body.tool_choice = 'required';
    } else if (request.toolChoice && typeof request.toolChoice === 'object') {
      body.tool_choice = { type: 'function', function: { name: request.toolChoice.name } };
    }
  }
  if (request.temperature !== undefined) body.temperature = request.temperature;
  if (request.maxTokens !== undefined) body.max_tokens = request.maxTokens;
  return body;
}

type OpenAIChunk = {
  choices?: {
    delta?: {
      content?: string | null;
      tool_calls?: {
        index: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }[];
    };
    finish_reason?: string | null;
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
};

function toFinishReason(raw: string | null | undefined): 'stop' | 'tool_calls' | 'length' | 'unknown' {
  if (raw === 'stop') return 'stop';
  if (raw === 'tool_calls' || raw === 'function_call') return 'tool_calls';
  if (raw === 'length') return 'length';
  return 'unknown';
}

export async function* streamOpenAI(
  request: ChatRequest,
  config: ProviderConfig
): AsyncGenerator<StreamEvent> {
  const fetchImpl = config.fetchImpl ?? (await loadDefaultFetch());
  const base = (config.baseUrl ?? OPENAI_DEFAULT_BASE).replace(/\/+$/, '');
  const url = `${base}/chat/completions`;

  let response: Response;
  const controller = new AbortController();
  const timeoutMs = request.timeoutMs ?? 180_000;
  let abortReason: 'timeout' | 'idle' | 'hard' | 'external' | null = null;
  const markAbort = (reason: 'timeout' | 'idle' | 'hard' | 'external') => {
    if (!abortReason) abortReason = reason;
    controller.abort();
  };
  let timer: ReturnType<typeof setTimeout> = setTimeout(() => markAbort('timeout'), timeoutMs);
  // 总时长硬上限：防止上游「滴流」（每次少量数据）让 idle 计时永远不触发。
  const hardTimer = setTimeout(() => markAbort('hard'), timeoutMs * 2);
  const onAbort = () => markAbort('external');
  request.signal?.addEventListener('abort', onAbort);
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(buildOpenAIRequest(request)),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    clearTimeout(hardTimer);
    request.signal?.removeEventListener('abort', onAbort);
    const fetchReason: Record<string, string> = {
      timeout: `请求超时（${Math.round(timeoutMs / 1000)}s）`,
      hard: `总时长超上限（${Math.round((timeoutMs * 2) / 1000)}s）`,
      external: '已取消',
    };
    const message = abortReason
      ? fetchReason[abortReason] ?? '请求中止'
      : (error as Error).message;
    yield { type: 'error', code: 'network', message };
    return;
  }
  // 响应头已返回：切换为流式 idle 超时，避免服务端挂起导致无限等待。
  const idleMs = request.idleTimeoutMs ?? Math.max(30_000, Math.min(timeoutMs, 90_000));
  const armIdle = () => {
    clearTimeout(timer);
    timer = setTimeout(() => markAbort('idle'), idleMs);
  };
  armIdle();

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    yield {
      type: 'error',
      code: mapHttpError(response.status, body),
      message: `HTTP ${response.status}: ${body.slice(0, 300)}`,
    };
    return;
  }

  const parse = createSseParser();
  const toolAcc = new Map<number, ToolCall>();
  let finishReason: 'stop' | 'tool_calls' | 'length' | 'unknown' = 'unknown';
  let done = false;

  try {
    for await (const event of readSseBody(response, parse)) {
      armIdle();
      if (event.data === '[DONE]') {
        done = true;
        break;
      }
      const chunk = safeJsonParse<OpenAIChunk>(event.data);
      if (!chunk) continue;

      if (chunk.usage) {
        yield {
          type: 'usage',
          inputTokens: chunk.usage.prompt_tokens ?? 0,
          outputTokens: chunk.usage.completion_tokens ?? 0,
        };
      }

      const choice = chunk.choices?.[0];
      if (!choice) continue;

      const delta = choice.delta;
      if (delta?.content) {
        yield { type: 'text', delta: delta.content };
      }
      if (delta?.tool_calls) {
        for (const call of delta.tool_calls) {
          const existing = toolAcc.get(call.index) ?? { id: '', name: '', argsRaw: '' };
          if (call.id) existing.id = call.id;
          if (call.function?.name) existing.name = call.function.name;
          if (call.function?.arguments) existing.argsRaw += call.function.arguments;
          toolAcc.set(call.index, existing);
        }
      }
      if (choice.finish_reason) {
        finishReason = toFinishReason(choice.finish_reason);
      }
    }
  } catch (error) {
    if (controller.signal.aborted) {
      const streamReason: Record<string, string> = {
        idle: `流式读取空闲超时（${Math.round(idleMs / 1000)}s 无数据）`,
        hard: `总时长超上限（${Math.round((timeoutMs * 2) / 1000)}s）`,
        timeout: `请求超时（${Math.round(timeoutMs / 1000)}s，响应头后仍未完成）`,
        external: '已取消',
      };
      yield {
        type: 'error',
        code: 'network',
        message: streamReason[abortReason ?? 'idle'] ?? '流式读取中止',
      };
      return;
    }
    throw error;
  } finally {
    clearTimeout(timer);
    clearTimeout(hardTimer);
    request.signal?.removeEventListener('abort', onAbort);
  }

  for (const call of toolAcc.values()) {
    if (call.name) {
      yield { type: 'tool_call', id: call.id || `call_${call.name}`, name: call.name, argsRaw: call.argsRaw };
    }
  }

  yield { type: 'done', finishReason: done ? finishReason : finishReason === 'unknown' ? 'stop' : finishReason };
}

export const openAIProvider: Provider = {
  kind: 'openai',
  stream: streamOpenAI,
};

export const compatibleProvider: Provider = {
  kind: 'compatible',
  stream: streamOpenAI,
};