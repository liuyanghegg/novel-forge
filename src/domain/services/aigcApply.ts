import { eq, sql } from 'drizzle-orm';
import type { ProviderSession } from '@/agent/runtime/session';
import type { AppDb } from '@/db/client';
import { newId } from '@/db/ids';
import { chapterRevisions, chapters } from '@/db/schema';
import { enqueueHeavyGate } from '@/domain/gates/qaQueue';
import type { Changes } from '@/domain/protocol/changes';
import type { AigcTemplate } from '@/domain/prompts/aigcTemplates';
import { hashText } from '@/lib/hash';
import { countWords } from '@/lib/text';

async function collectText(
  session: ProviderSession,
  system: string,
  user: string,
  maxTokens: number,
  signal?: AbortSignal
): Promise<string> {
  let text = '';
  const request = {
    model: session.model,
    system,
    messages: [{ role: 'user' as const, content: user }],
    temperature: 0.5,
    maxTokens,
    timeoutMs: 180_000,
    signal,
  };
  for await (const event of session.provider.stream(request, session.config)) {
    if (event.type === 'text') text += event.delta;
    if (event.type === 'error') throw new Error(event.message);
  }
  return text;
}

/** 把当前正文整章套一遍 AIGC 模板，结果落成新修订并排队重量校验。 */
export async function applyAigcTemplate(params: {
  db: AppDb;
  chapterId: string;
  template: AigcTemplate;
  /** 调用方提供会话（页面用 createProviderSession，测试可注入 mock）。 */
  session: ProviderSession;
  signal?: AbortSignal;
}): Promise<{ revisionId: string; words: number }> {
  const { db, chapterId, template } = params;
  const chapterRows = await db.select().from(chapters).where(eq(chapters.id, chapterId)).limit(1);
  const chapter = chapterRows[0];
  if (!chapter) throw new Error('章节不存在');
  if (!chapter.currentRevisionId) throw new Error('这一章还没有正文，先写正文再套模板');

  const revRows = await db
    .select({ content: chapterRevisions.content })
    .from(chapterRevisions)
    .where(eq(chapterRevisions.id, chapter.currentRevisionId))
    .limit(1);
  const source = revRows[0]?.content ?? '';
  if (!source.trim()) throw new Error('这一章还没有正文，先写正文再套模板');

  const session = params.session;
  const text = await collectText(
    session,
    template.prompt,
    source,
    Math.min(8000, session.maxOutputTokens ?? 4096),
    params.signal
  );
  const content = text.trim();
  if (!content) throw new Error('模型没有返回内容，稍后重试');

  const wordCount = countWords(content);
  const saved = await db.transaction(async (tx) => {
    const maxRows = await tx
      .select({ maxVersion: sql<number>`COALESCE(MAX(${chapterRevisions.version}), 0)` })
      .from(chapterRevisions)
      .where(eq(chapterRevisions.chapterId, chapterId));
    const version = Number(maxRows[0]?.maxVersion ?? 0) + 1;
    const revisionId = newId('rev');
    await tx.insert(chapterRevisions).values({
      id: revisionId,
      chapterId,
      version,
      content,
      contentHash: hashText(content),
      source: 'aigc-template',
      changesJson: JSON.stringify({}),
      createdAt: Date.now(),
    });
    await tx
      .update(chapters)
      .set({ currentRevisionId: revisionId, wordCount, status: 'pending_qa' })
      .where(eq(chapters.id, chapterId));
    return { revisionId };
  });

  await enqueueHeavyGate(db, {
    workId: chapter.workId,
    chapterId,
    chapterIdx: chapter.idx,
    revisionId: saved.revisionId,
    content,
    changes: {} as Changes,
    draftHits: null,
    now: Date.now(),
  });

  return { revisionId: saved.revisionId, words: wordCount };
}