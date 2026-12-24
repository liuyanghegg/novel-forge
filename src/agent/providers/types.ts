export type ProviderKind = 'openai' | 'anthropic' | 'gemini' | 'compatible';

export type FinishReason = 'stop' | 'tool_calls' | 'length' | 'unknown';

export type ProviderErrorCode =
  | 'auth'
  | 'rate_limit'
  | 'context_overflow'
  | 'network'
  | 'server'
  | 'unknown';

export type ToolCall = {
  id: string;
  name: string;
  argsRaw: string;
};

export type ToolSpec = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
};

export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; content: string };

export type StreamEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool_call'; id: string; name: string; argsRaw: string }
  | { type: 'usage'; inputTokens: number; outputTokens: number }
  | { type: 'error'; code: ProviderErrorCode; message: string }
  | { type: 'done'; finishReason: FinishReason };

export type ChatRequest = {
  model: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  /** 强制或限定工具调用；部分上游不支持，不支持时必须能回退。 */
  toolChoice?: 'required' | { name: string };
  /** 单次请求的超时毫秒数，默认 180000。手机端不能无限等。 */
  timeoutMs?: number;
  /** 流式读取的空闲超时（长时间无数据则中止），默认 30–90s。 */
  idleTimeoutMs?: number;
  temperature?: number;
  maxTokens?: number;
  system?: string;
  signal?: AbortSignal;
};

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type ProviderConfig = {
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: FetchLike;
};

export interface Provider {
  readonly kind: ProviderKind;
  stream(request: ChatRequest, config: ProviderConfig): AsyncGenerator<StreamEvent>;
}

export function mapHttpError(status: number, body: string): ProviderErrorCode {
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate_limit';
  if (status === 413) return 'context_overflow';
  if (status >= 500) return 'server';
  if (/context_length|maximum context|too many tokens|prompt is too long/i.test(body)) {
    return 'context_overflow';
  }
  return 'unknown';
}

function isReactNativeRuntime(): boolean {
  return typeof navigator !== 'undefined'
    && (navigator as { product?: string }).product === 'ReactNative';
}

export async function loadDefaultFetch(): Promise<FetchLike> {
  // 服务端（Node）与 Web 直接用全局 fetch（Node 22 内置，支持流式 body）。
  // 仅 React Native 运行时才需要 expo/fetch：其原生实现支持流式与代理。
  // 服务端若走 expo/fetch，会加载 expo 包内 `export * from './fetch'` 的无扩展名
  // 相对导入，裸 ESM 无法解析，报 "Cannot find module .../fetch/fetch"。
  const isRN = isReactNativeRuntime();
  if (!isRN && typeof globalThis.fetch === 'function') {
    return globalThis.fetch as unknown as FetchLike;
  }
  const mod = await import('expo/fetch');
  return mod.fetch as unknown as FetchLike;
}

export async function* readSseBody(
  response: Response,
  parse: (chunk: string) => SseEvent[]
): AsyncGenerator<SseEvent> {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const text = decoder.decode(value, { stream: true });
      for (const event of parse(text)) yield event;
    }
  } finally {
    reader.releaseLock();
  }
}

export type SseEvent = { event?: string; data: string };