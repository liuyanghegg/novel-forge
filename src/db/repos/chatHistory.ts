import { and, desc, eq } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { newId } from '@/db/ids';
import { messages, sessions } from '@/db/schema';

export type HistoryMessage = {
  role: 'user' | 'assistant';
  content: string;
  tools?: { name: string; ok: boolean }[];
};

/** 每本书 + 角色一条会话，重进页面继续聊。 */
export async function getOrCreateSession(
  db: AppDb,
  workId: string,
  role = 'assistant'
): Promise<string> {
  const rows = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.workId, workId), eq(sessions.role, role)))
    .orderBy(desc(sessions.updatedAt))
    .limit(1);
  if (rows[0]) return rows[0].id;

  const id = newId('sess');
  await db.insert(sessions).values({
    id,
    workId,
    role,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  return id;
}

export async function listHistory(
  db: AppDb,
  sessionId: string,
  limit = 60
): Promise<HistoryMessage[]> {
  const rows = await db
    .select({
      role: messages.role,
      content: messages.content,
      toolCallsJson: messages.toolCallsJson,
    })
    .from(messages)
    .where(eq(messages.sessionId, sessionId))
    // 先取最近 limit 条，再翻回时间正序：长对话不能把最新消息挤掉。
    .orderBy(desc(messages.seq))
    .limit(limit);
  return rows
    .reverse()
    .filter(
      (row): row is { role: 'user' | 'assistant'; content: string; toolCallsJson: string | null } =>
        (row.role === 'user' || row.role === 'assistant') && Boolean(row.content)
    )
    .map((row) => {
      let tools: { name: string; ok: boolean }[] | undefined;
      if (row.toolCallsJson) {
        try {
          const parsed = JSON.parse(row.toolCallsJson);
          if (Array.isArray(parsed)) tools = parsed;
        } catch {
          tools = undefined;
        }
      }
      return { role: row.role, content: row.content, tools };
    });
}

export async function appendHistory(
  db: AppDb,
  sessionId: string,
  role: 'user' | 'assistant',
  content: string,
  tools?: { name: string; ok: boolean }[]
): Promise<void> {
  const rows = await db
    .select({ seq: messages.seq })
    .from(messages)
    .where(eq(messages.sessionId, sessionId))
    .orderBy(desc(messages.seq))
    .limit(1);
  const seq = (rows[0]?.seq ?? 0) + 1;
  await db.insert(messages).values({
    id: newId('msg'),
    sessionId,
    seq,
    role,
    content,
    toolCallsJson: tools && tools.length > 0 ? JSON.stringify(tools) : null,
    createdAt: Date.now(),
  });
  await db.update(sessions).set({ updatedAt: Date.now() }).where(eq(sessions.id, sessionId));
}