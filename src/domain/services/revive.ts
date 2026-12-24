import { eq, sql } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { newId } from '@/db/ids';
import { chapterRevisions, chapters } from '@/db/schema';
import { enqueueHeavyGate } from '@/domain/gates/qaQueue';
import type { Changes } from '@/domain/protocol/changes';
import { hashText } from '@/lib/hash';
import { countWords } from '@/lib/text';

/**
 * 回滚到某个历史版本：不直接把旧版本设为当前（那会绕过门禁），
 * 而是把旧版本内容复制成一条新修订，置 pending_qa 并排队重量校验，
 * 校验通过后自动成为 canonical。
 */
export async function reviveRevision(
  db: AppDb,
  chapterId: string,
  revisionId: string
): Promise<{ revisionId: string; words: number }> {
  const chapterRows = await db.select().from(chapters).where(eq(chapters.id, chapterId)).limit(1);
  const chapter = chapterRows[0];
  if (!chapter) throw new Error('章节不存在');

  const sourceRows = await db
    .select({ content: chapterRevisions.content })
    .from(chapterRevisions)
    .where(eq(chapterRevisions.id, revisionId))
    .limit(1);
  const content = sourceRows[0]?.content ?? '';
  if (!content.trim()) throw new Error('这个版本没有正文');

  const wordCount = countWords(content);
  const saved = await db.transaction(async (tx) => {
    const maxRows = await tx
      .select({ maxVersion: sql<number>`COALESCE(MAX(${chapterRevisions.version}), 0)` })
      .from(chapterRevisions)
      .where(eq(chapterRevisions.chapterId, chapterId));
    const version = Number(maxRows[0]?.maxVersion ?? 0) + 1;
    const nextId = newId('rev');
    await tx.insert(chapterRevisions).values({
      id: nextId,
      chapterId,
      version,
      content,
      contentHash: hashText(content),
      source: 'rollback',
      parentRevisionId: revisionId,
      changesJson: JSON.stringify({}),
      createdAt: Date.now(),
    });
    await tx
      .update(chapters)
      .set({ currentRevisionId: nextId, wordCount, status: 'pending_qa' })
      .where(eq(chapters.id, chapterId));
    return { revisionId: nextId };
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