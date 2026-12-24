import type { Provider, ProviderConfig, ProviderKind } from '@/agent/providers/types';
import type { ProviderSession } from '@/agent/runtime/session';
import type { FetchLike } from '@/agent/providers/types';
import { anthropicProvider } from '@/agent/providers/anthropic';
import { geminiProvider } from '@/agent/providers/gemini';
import { compatibleProvider, openAIProvider } from '@/agent/providers/openai';
import type { DataStore } from './store';

export function providerForKind(kind: ProviderKind): Provider {
  switch (kind) {
    case 'anthropic': return anthropicProvider;
    case 'openai': return openAIProvider;
    case 'gemini': return geminiProvider;
    default: return compatibleProvider;
  }
}

function buildSession(input: {
  providerId: string;
  protocol: ProviderKind;
  apiKey: string;
  baseUrl?: string;
  model: string;
  maxOutputTokens?: number;
  contextWindow?: number;
  roleModels?: Record<string, string>;
}): ProviderSession {
  const config: ProviderConfig = {
    apiKey: input.apiKey,
    baseUrl: input.baseUrl,
    fetchImpl: fetch as unknown as FetchLike,
  };
  return {
    providerId: input.providerId,
    provider: providerForKind(input.protocol),
    config,
    model: input.model,
    contextWindow: input.contextWindow,
    maxOutputTokens: input.maxOutputTokens,
    roleModels: input.roleModels ?? {},
  };
}

export type ProviderSessionResolver = (userId: string) => ProviderSession | null;

function envPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

// 输出/上下文上限默认放大，并可用环境变量覆盖：
//   MODEL_MAX_OUTPUT_TOKENS   单次输出 token 上限（默认 65536）
//   MODEL_CONTEXT_WINDOW      上下文窗口（默认 262144）
// 若上游模型实际更小，调小即可；pipeline 内部仍会按目标字数二次封顶。
export const DEFAULT_MAX_OUTPUT_TOKENS = envPositiveInt('MODEL_MAX_OUTPUT_TOKENS', 65_536);
export const DEFAULT_CONTEXT_WINDOW = envPositiveInt('MODEL_CONTEXT_WINDOW', 262_144);

/**
 * 生成一个「按 userId 解析模型」的解析器：
 * 用户自配 provider 优先，否则回退管理员 env 默认；都没有则返回 null。
 */
export function createProviderSessionResolver(
  store: DataStore,
  fallback: { apiKey?: string; baseUrl?: string; model: string; protocol: ProviderKind }
): ProviderSessionResolver {
  return (userId: string) => {
    const user = store.getActiveUserProvider(userId);
    if (user) {
      return buildSession({
        providerId: user.id,
        protocol: user.kind as ProviderKind,
        apiKey: user.apiKey,
        baseUrl: user.baseUrl ?? undefined,
        model: user.model,
        roleModels: user.roleModels,
        maxOutputTokens: user.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
        contextWindow: user.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
      });
    }
    if (!fallback.apiKey) return null;
    return buildSession({
      providerId: `server:${fallback.protocol}`,
      protocol: fallback.protocol,
      apiKey: fallback.apiKey,
      baseUrl: fallback.baseUrl,
      model: fallback.model,
      maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
      contextWindow: DEFAULT_CONTEXT_WINDOW,
    });
  };
}