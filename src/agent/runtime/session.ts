import { anthropicProvider } from '@/agent/providers/anthropic';
import { geminiProvider } from '@/agent/providers/gemini';
import { getApiKey } from '@/agent/providers/keyStore';
import { compatibleProvider, openAIProvider } from '@/agent/providers/openai';
import type { Provider, ProviderConfig, ProviderKind } from '@/agent/providers/types';
import type { AppDb } from '@/db/client';
import { getActiveProvider } from '@/db/repos/providers';

export type ProviderSession = {
  providerId: string;
  provider: Provider;
  config: ProviderConfig;
  model: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  /** 角色覆盖模型，缺省角色回落到主 model。 */
  roleModels: Record<string, string>;
};

export class SessionConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SessionConfigError';
  }
}

export function providerForKind(kind: ProviderKind): Provider {
  switch (kind) {
    case 'anthropic':
      return anthropicProvider;
    case 'openai':
      return openAIProvider;
    case 'compatible':
      return compatibleProvider;
    case 'gemini':
      return geminiProvider;
    default:
      throw new SessionConfigError('不支持的供应商协议');
  }
}

export async function createProviderSession(db: AppDb): Promise<ProviderSession> {
  const row = await getActiveProvider(db);
  if (!row) throw new SessionConfigError('还没有配置模型供应商，先到设置里添加一个');
  const apiKey = await getApiKey(row.id);
  if (!apiKey) throw new SessionConfigError('当前供应商缺少 API Key，请在设置里补上');

  return {
    providerId: row.id,
    provider: providerForKind(row.kind as ProviderKind),
    config: { apiKey, baseUrl: row.baseUrl ?? undefined },
    model: row.model,
    contextWindow: row.contextWindow ?? undefined,
    maxOutputTokens: row.maxOutputTokens ?? undefined,
    roleModels: parseRoleModels(row.roleModelsJson),
  };
}

function parseRoleModels(raw: string | null): Record<string, string> {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const result: Record<string, string> = {};
    for (const [role, model] of Object.entries(value)) {
      if (typeof model === 'string' && model.trim()) result[role] = model.trim();
    }
    return result;
  } catch {
    return {};
  }
}