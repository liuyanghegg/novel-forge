import { createProviderSession } from '@/agent/runtime/session';
import type { AppDb } from '@/db/client';
import {
  type DraftChatMessage,
  type DraftChatResult,
  type WorkDraft,
  type WorkDraftInput,
  type WorkStyle,
} from './workDraftSchema';
import {
  chatWorkDraftWithSession,
  completeWorkDraftWithSession,
  extractWorkStyleWithSession,
} from './workDraftSession';

export * from './workDraftSchema';

// APK 端入口：内部通过 createProviderSession 取 Key，再委派到纯注入版本。

export async function completeWorkDraft(db: AppDb, input: WorkDraftInput): Promise<WorkDraft> {
  const session = await createProviderSession(db);
  return completeWorkDraftWithSession(session, input);
}

export async function chatWorkDraft(
  db: AppDb,
  history: DraftChatMessage[],
  current: WorkDraftInput
): Promise<DraftChatResult> {
  const session = await createProviderSession(db);
  return chatWorkDraftWithSession(session, history, current);
}

export async function extractWorkStyle(db: AppDb, sample: string): Promise<WorkStyle> {
  const session = await createProviderSession(db);
  return extractWorkStyleWithSession(session, sample);
}