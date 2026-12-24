import { executeToolCall, type AskHandler } from '@/agent/tools/executor';
import type { ToolContext } from '@/agent/tools/registry';
import { estimateTokens } from '@/agent/runtime/contextBudget';
import type {
  ChatMessage,
  ChatRequest,
  Provider,
  ProviderConfig,
  StreamEvent,
  ToolCall,
} from '@/agent/providers/types';
import { safeJsonParse } from '@/agent/providers/sse';
import { logger } from '@/lib/logger';

export type TurnToolTrace = {
  name: string;
  args: unknown;
  ok: boolean;
  error?: string;
  errorDetail?: unknown;
};

export type TurnResult = {
  text: string;
  toolTrace: TurnToolTrace[];
  usage: { inputTokens: number; outputTokens: number };
  finishReason: string;
  rounds: number;
};

export class ProviderStreamError extends Error {
  constructor(
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'ProviderStreamError';
  }
}

const TRIM_MARK = '…（历史已裁剪）';

function messageText(message: ChatMessage): string {
  if (message.role === 'assistant') {
    return message.content + (message.toolCalls?.map((call) => call.argsRaw).join('') ?? '');
  }
  if (message.role === 'tool') return message.content;
  return message.content;
}

/**
 * 工具回合会把 tool 结果堆进 messages，这里对历史做二次预算：
 * 只截断内容，不删除消息，避免 tool_call_id 对不上导致上游 400。
 */
export function trimMessagesToBudget(
  messages: ChatMessage[],
  maxInputTokens: number,
  system = ''
): { messages: ChatMessage[]; trimmed: number } {
  const next = messages.map((message) => ({ ...message })) as ChatMessage[];
  const estimate = () =>
    estimateTokens(system) +
    next.reduce((sum, message) => sum + estimateTokens(messageText(message)) + 4, 0);

  if (estimate() <= maxInputTokens) return { messages: next, trimmed: 0 };

  let trimmed = 0;
  const cut = (text: string, keep: number) =>
    text.length > keep ? text.slice(0, keep) + TRIM_MARK : text;

  for (const message of next) {
    if (estimate() <= maxInputTokens) break;
    if (message.role === 'tool' && message.content.length > 240) {
      message.content = cut(message.content, 240);
      trimmed += 1;
    }
  }

  for (const message of next) {
    if (estimate() <= maxInputTokens) break;
    if (message.role === 'assistant' && message.content.length > 200) {
      message.content = cut(message.content, 200);
      trimmed += 1;
    }
  }

  const lastUser = [...next].reverse().find((message) => message.role === 'user');
  for (const message of next) {
    if (estimate() <= maxInputTokens) break;
    if (message.role === 'user' && message !== lastUser && message.content.length > 200) {
      message.content = cut(message.content, 200);
      trimmed += 1;
    }
  }

  return { messages: next, trimmed };
}

/**
 * 单轮对话循环：模型可以连续调用工具，直到不再请求工具或达到轮数上限。
 * 工具调用一律经 executeToolCall，权限与审计不可绕过。
 */
export async function runTurn(params: {
  provider: Provider;
  config: ProviderConfig;
  request: ChatRequest;
  ctx: ToolContext;
  ask: AskHandler;
  maxRounds?: number;
  /** 上游窗口大小；给出时每轮前对 messages 做二次预算。 */
  contextWindow?: number;
  /** 本轮输出预留，默认 4096。 */
  reservedForOutput?: number;
  onEvent?: (event: StreamEvent) => void;
  /** 工具开始执行（前端可显示“正在调用什么”）。 */
  onToolStart?: (call: { name: string; args: unknown }) => void;
  /** 工具执行结束。 */
  onToolEnd?: (call: { name: string; args: unknown; ok: boolean; error?: string }) => void;
  signal?: AbortSignal;
}): Promise<TurnResult> {
  const { provider, config, request, ctx, ask } = params;
  const maxRounds = params.maxRounds ?? 4;
  const inputBudget = params.contextWindow
    ? Math.max(1024, params.contextWindow - (params.reservedForOutput ?? 4096) - 400)
    : null;
  let messages: ChatMessage[] = [...request.messages];
  const toolTrace: TurnToolTrace[] = [];
  const usage = { inputTokens: 0, outputTokens: 0 };
  let text = '';
  let finishReason = 'stop';
  let rounds = 0;

  for (let round = 0; round < maxRounds; round += 1) {
    if (params.signal?.aborted) break;
    rounds += 1;

    if (inputBudget) {
      const compacted = trimMessagesToBudget(messages, inputBudget, request.system);
      if (compacted.trimmed > 0) {
        messages = compacted.messages;
        logger.warn('provider', '工具回合历史超预算，已裁剪', {
          trimmed: compacted.trimmed,
          inputBudget,
          round,
        });
      }
    }

    const roundText: string[] = [];
    const calls: ToolCall[] = [];
    let roundFinish = 'stop';

    for await (const event of provider.stream(
      { ...request, messages, signal: params.signal ?? request.signal },
      config
    )) {
      params.onEvent?.(event);
      if (event.type === 'text') {
        roundText.push(event.delta);
        continue;
      }
      if (event.type === 'tool_call') {
        calls.push({ id: event.id, name: event.name, argsRaw: event.argsRaw });
        continue;
      }
      if (event.type === 'usage') {
        usage.inputTokens += event.inputTokens;
        usage.outputTokens += event.outputTokens;
        continue;
      }
      if (event.type === 'error') {
        logger.error('provider', '模型流返回错误', {
          code: event.code,
          message: event.message,
          round,
          model: request.model,
        });
        throw new ProviderStreamError(event.code, event.message);
      }
      if (event.type === 'done') {
        roundFinish = event.finishReason;
      }
    }

    const assistantText = roundText.join('');
    text += assistantText;
    finishReason = roundFinish;

    if (calls.length === 0) break;

    messages.push({ role: 'assistant', content: assistantText, toolCalls: calls });

    for (const call of calls) {
      const parsedArgs = safeJsonParse<unknown>(call.argsRaw) ?? {};
      params.onToolStart?.({ name: call.name, args: parsedArgs });
      const result = await executeToolCall({ toolName: call.name, args: parsedArgs, ctx, ask });
      params.onToolEnd?.({
        name: call.name,
        args: parsedArgs,
        ok: result.ok,
        error: result.ok ? undefined : result.error.message,
      });
      toolTrace.push({
        name: call.name,
        args: parsedArgs,
        ok: result.ok,
        error: result.ok ? undefined : result.error.message,
        errorDetail: result.ok ? undefined : result.error.detail,
      });
      messages.push({
        role: 'tool',
        toolCallId: call.id,
        content: JSON.stringify(result.ok ? result.data : { error: result.error }),
      });
    }
  }

  return { text, toolTrace, usage, finishReason, rounds };
}