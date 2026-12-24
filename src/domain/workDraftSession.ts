import type { ProviderSession } from '@/agent/runtime/session';
import {
  buildChatPrompt,
  buildDraftPrompt,
  CHAT_SYSTEM,
  DRAFT_SYSTEM,
  parseChatReply,
  parseWorkDraft,
  parseWorkStyle,
  STYLE_SYSTEM,
  type DraftChatMessage,
  type DraftChatResult,
  type WorkDraft,
  type WorkDraftInput,
  type WorkStyle,
} from './workDraftSchema';

/**
 * 服务器端 / 任何注入 session 的调用方使用的工作草稿函数。
 * 只依赖 ProviderSession 类型，不 import createProviderSession，
 * 因此不会把 expo-secure-store / react-native 拉进服务端 bundle。
 */

const MAX_SAMPLE = 4000;

async function collectText(
  session: ProviderSession,
  system: string,
  user: string,
  maxTokens: number
): Promise<string> {
  let text = '';
  const request = {
    model: session.model,
    system,
    messages: [{ role: 'user' as const, content: user }],
    temperature: 0.7,
    maxTokens,
    timeoutMs: 120000,
  };
  for await (const event of session.provider.stream(request, session.config)) {
    if (event.type === 'text') text += event.delta;
    if (event.type === 'error') throw new Error(event.message);
  }
  return text;
}

export async function completeWorkDraftWithSession(
  session: ProviderSession,
  input: WorkDraftInput
): Promise<WorkDraft> {
  // 需要同时产出设定 + 多条初始资料，900 tokens 会被截断导致 JSON 解析失败。
  const text = await collectText(session, DRAFT_SYSTEM, buildDraftPrompt(input), 4000);
  return parseWorkDraft(text, input);
}

export async function chatWorkDraftWithSession(
  session: ProviderSession,
  history: DraftChatMessage[],
  current: WorkDraftInput
): Promise<DraftChatResult> {
  const text = await collectText(session, CHAT_SYSTEM, buildChatPrompt(history, current), 900);
  return parseChatReply(text, current);
}

export async function extractWorkStyleWithSession(session: ProviderSession, sample: string): Promise<WorkStyle> {
  const trimmed = sample.trim().slice(0, MAX_SAMPLE);
  if (trimmed.length < 60) throw new Error('参考文章太短，至少给 60 字');
  const text = await collectText(session, STYLE_SYSTEM, `参考文章：\n${trimmed}`, 700);
  return parseWorkStyle(text);
}