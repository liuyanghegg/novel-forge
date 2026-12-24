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

export const ANTHROPIC_DEFAULT_BASE = 'https://api.anthropic.com/v1';
export const ANTHROPIC_VERSION = '2023-06-01';

type AnthropicBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; tool_use_id: string; content: string };

type AnthropicMessage = { role: 'user' | 'assistant'; content: AnthropicBlock[] };

export function buildAnthropicMessages(messages: ChatMessage[]): {
  system?: string;
  messages: AnthropicMessage[];
} {
  const systemParts: string[] = [];
  const output: AnthropicMessage[] = [];

  const push = (role: 'user' | 'assistant', blocks: AnthropicBlock[]) => {
    const last = output[output.length - 1];
    if (last && last.role === role) {
      last.content.push(...blocks);
      return;
    }
    output.push({ role, content: [...blocks] });
  };

  for (const message of messages) {
    if (message.role === 'system') {
      systemParts.push(message.content);
      continue;
    }
    if (message.role === 'user') {
      push('user', [{ type: 'text', text: message.content }]);
      continue;
    }
    if (message.role === 'assistant') {
      const blocks: AnthropicBlock[] = [];
      if (message.content.length > 0) blocks.push({ type: 'text', text: message.content });
      for (const call of message.toolCalls ?? []) {
        blocks.push({
          type: 'tool_use',
          id: call.id,
          name: call.name,
          input: safeJsonParse<unknown>(call.argsRaw) ?? {},
        });
      }
      if (blocks.length === 0) blocks.push({ type: 'text', text: '' });
      push('assistant', blocks);
      continue;
    }
    push('user', [
      { type: 'tool_result', tool_use_id: message.toolCallId, content: message.content },
    ]);
  }

  return {
    system: systemParts.length > 0 ? systemParts.join('\n\n') : undefined,
    messages: output,
  };
}

export function buildAnthropicRequest(request: ChatRequest): Record<string, unknown> {
  const converted = buildAnthropicMessages(
    request.system ? [{ role: 'system', content: request.system }, ...request.messages] : request.messages
  );
  const body: Record<string, unknown> = {
    model: request.model,
    max_tokens: request.maxTokens ?? 4096,
    stream: true,
    messages: converted.messages,
  };
  if (converted.system) body.system = converted.system;
  if (request.tools && request.tools.length > 0) {
    body.tools = request.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.parameters,
    }));
  }
  if (request.temperature !== undefined) body.temperature = request.temperature;
  return body;
}

type AnthropicEvent = {
  type: string;
  index?: number;
  message?: { usage?: { input_tokens?: number } };
  content_block?: { type: string; id?: string; name?: string };
  delta?: {
    type?: string;
    text?: string;
    partial_json?: string;
    stop_reason?: string | null;
  };
  usage?: { output_tokens?: number };
  error?: { type?: string; message?: string };
};

function toFinishReason(raw: string | null | undefined): 'stop' | 'tool_calls' | 'length' | 'unknown' {
  if (raw === 'end_turn' || raw === 'stop_sequence') return 'stop';
  if (raw === 'tool_use') return 'tool_calls';
  if (raw === 'max_tokens') return 'length';
  return 'unknown';
}

export async function* streamAnthropic(
  request: ChatRequest,
  config: ProviderConfig
): AsyncGenerator<StreamEvent> {
  const fetchImpl = config.fetchImpl ?? (await loadDefaultFetch());
  const base = (config.baseUrl ?? ANTHROPIC_DEFAULT_BASE).replace(/\/+$/, '');
  const url = `${base}/messages`;

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': config.apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
      },
      body: JSON.stringify(buildAnthropicRequest(request)),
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
  const toolAcc = new Map<number, ToolCall>();
  let finishReason: 'stop' | 'tool_calls' | 'length' | 'unknown' = 'unknown';
  let inputTokens = 0;

  for await (const event of readSseBody(response, parse)) {
    const payload = safeJsonParse<AnthropicEvent>(event.data);
    if (!payload) continue;

    if (payload.type === 'message_start' && payload.message?.usage?.input_tokens) {
      inputTokens = payload.message.usage.input_tokens;
      continue;
    }

    if (payload.type === 'content_block_start' && payload.content_block?.type === 'tool_use') {
      toolAcc.set(payload.index ?? 0, {
        id: payload.content_block.id ?? '',
        name: payload.content_block.name ?? '',
        argsRaw: '',
      });
      continue;
    }

    if (payload.type === 'content_block_delta' && payload.delta) {
      if (payload.delta.type === 'text_delta' && payload.delta.text) {
        yield { type: 'text', delta: payload.delta.text };
      } else if (payload.delta.type === 'input_json_delta' && payload.delta.partial_json) {
        const current = toolAcc.get(payload.index ?? 0);
        if (current) current.argsRaw += payload.delta.partial_json;
      }
      continue;
    }

    if (payload.type === 'message_delta') {
      if (payload.delta?.stop_reason) {
        finishReason = toFinishReason(payload.delta.stop_reason);
      }
      if (payload.usage?.output_tokens !== undefined) {
        yield { type: 'usage', inputTokens, outputTokens: payload.usage.output_tokens };
      }
      continue;
    }

    if (payload.type === 'error') {
      yield {
        type: 'error',
        code: 'unknown',
        message: payload.error?.message ?? 'Anthropic 返回未知错误',
      };
      return;
    }
  }

  for (const call of toolAcc.values()) {
    if (call.name) {
      yield { type: 'tool_call', id: call.id || `toolu_${call.name}`, name: call.name, argsRaw: call.argsRaw };
    }
  }

  yield { type: 'done', finishReason };
}

export const anthropicProvider: Provider = {
  kind: 'anthropic',
  stream: streamAnthropic,
};