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
} from './types';

export const GEMINI_DEFAULT_BASE = 'https://generativelanguage.googleapis.com/v1beta';

type GeminiPart =
  | { text: string }
  | { functionCall: { name: string; args: unknown } }
  | { functionResponse: { name: string; response: { content: string } } };

type GeminiContent = { role: 'user' | 'model'; parts: GeminiPart[] };

export function buildGeminiContents(messages: ChatMessage[]): GeminiContent[] {
  const contents: GeminiContent[] = [];
  const callNames = new Map<string, string>();

  const push = (role: 'user' | 'model', parts: GeminiPart[]) => {
    const last = contents[contents.length - 1];
    if (last && last.role === role) {
      last.parts.push(...parts);
      return;
    }
    contents.push({ role, parts: [...parts] });
  };

  for (const message of messages) {
    if (message.role === 'system') continue;
    if (message.role === 'user') {
      push('user', [{ text: message.content }]);
      continue;
    }
    if (message.role === 'assistant') {
      const parts: GeminiPart[] = [];
      if (message.content.length > 0) parts.push({ text: message.content });
      for (const call of message.toolCalls ?? []) {
        callNames.set(call.id, call.name);
        parts.push({
          functionCall: { name: call.name, args: safeJsonParse<unknown>(call.argsRaw) ?? {} },
        });
      }
      if (parts.length === 0) parts.push({ text: '' });
      push('model', parts);
      continue;
    }
    const name = callNames.get(message.toolCallId) ?? message.toolCallId;
    push('user', [
      { functionResponse: { name, response: { content: message.content } } },
    ]);
  }

  return contents;
}

export function buildGeminiRequest(request: ChatRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {
    contents: buildGeminiContents(
      request.system ? [{ role: 'system', content: request.system }, ...request.messages] : request.messages
    ),
  };
  if (request.system) {
    body.systemInstruction = { parts: [{ text: request.system }] };
  }
  if (request.tools && request.tools.length > 0) {
    body.tools = [
      {
        functionDeclarations: request.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        })),
      },
    ];
  }
  const generationConfig: Record<string, unknown> = {};
  if (request.temperature !== undefined) generationConfig.temperature = request.temperature;
  if (request.maxTokens !== undefined) generationConfig.maxOutputTokens = request.maxTokens;
  if (Object.keys(generationConfig).length > 0) body.generationConfig = generationConfig;
  return body;
}

type GeminiChunk = {
  candidates?: {
    content?: { parts?: GeminiPart[] };
    finishReason?: string;
  }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
};

function toFinishReason(raw: string | undefined): 'stop' | 'tool_calls' | 'length' | 'unknown' {
  if (!raw) return 'unknown';
  if (raw === 'STOP') return 'stop';
  if (raw === 'MAX_TOKENS') return 'length';
  if (raw === 'SAFETY' || raw === 'RECITATION') return 'stop';
  return 'unknown';
}

export async function* streamGemini(
  request: ChatRequest,
  config: ProviderConfig
): AsyncGenerator<StreamEvent> {
  const fetchImpl = config.fetchImpl ?? (await loadDefaultFetch());
  const base = (config.baseUrl ?? GEMINI_DEFAULT_BASE).replace(/\/+$/, '');
  const url = `${base}/models/${request.model}:streamGenerateContent?alt=sse&key=${encodeURIComponent(
    config.apiKey
  )}`;

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildGeminiRequest(request)),
      signal: request.signal,
    });
  } catch (error) {
    yield { type: 'error', code: 'network', message: (error as Error).message };
    return;
  }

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
  let finishReason: 'stop' | 'tool_calls' | 'length' | 'unknown' = 'unknown';
  let sawToolCall = false;
  let toolIndex = 0;

  for await (const event of readSseBody(response, parse)) {
    const chunk = safeJsonParse<GeminiChunk>(event.data);
    if (!chunk) continue;

    if (chunk.usageMetadata) {
      yield {
        type: 'usage',
        inputTokens: chunk.usageMetadata.promptTokenCount ?? 0,
        outputTokens: chunk.usageMetadata.candidatesTokenCount ?? 0,
      };
    }

    const candidate = chunk.candidates?.[0];
    if (!candidate) continue;
    if (candidate.finishReason) finishReason = toFinishReason(candidate.finishReason);

    for (const part of candidate.content?.parts ?? []) {
      if ('text' in part && part.text) {
        yield { type: 'text', delta: part.text };
      } else if ('functionCall' in part && part.functionCall) {
        sawToolCall = true;
        yield {
          type: 'tool_call',
          id: `call_${part.functionCall.name}_${toolIndex++}`,
          name: part.functionCall.name,
          argsRaw: JSON.stringify(part.functionCall.args ?? {}),
        };
      }
    }
  }

  yield { type: 'done', finishReason: sawToolCall ? 'tool_calls' : finishReason };
}

export const geminiProvider: Provider = {
  kind: 'gemini',
  stream: streamGemini,
};