import { eq } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { chapterRevisions, chapters, works } from '@/db/schema';
import { buildEpub } from './epub';
import { buildMarkdown, buildTxt, exportFileName, type ExportBook } from './text';

export type ExportFormat = 'txt' | 'md' | 'epub';

export type ExportedFile = {
  name: string;
  mime: string;
  /** txt/md 是字符串，epub 是二进制。 */
  text?: string;
  bytes?: Uint8Array;
};

export async function loadExportBook(db: AppDb, workId: string): Promise<ExportBook> {
  const workRows = await db.select().from(works).where(eq(works.id, workId)).limit(1);
  const work = workRows[0];
  if (!work) throw new Error('作品不存在');

  const chapterRows = await db
    .select()
    .from(chapters)
    .where(eq(chapters.workId, workId))
    .orderBy(chapters.idx);

  const result: ExportBook = { title: work.title, genre: work.genre, chapters: [] };
  for (const chapter of chapterRows) {
    const revisionId = chapter.currentRevisionId ?? chapter.canonicalRevisionId;
    if (!revisionId) continue;
    const revRows = await db
      .select({ content: chapterRevisions.content })
      .from(chapterRevisions)
      .where(eq(chapterRevisions.id, revisionId))
      .limit(1);
    const content = revRows[0]?.content ?? '';
    if (!content.trim()) continue;
    result.chapters.push({ idx: chapter.idx, title: chapter.title, content });
  }
  return result;
}

export async function exportWork(
  db: AppDb,
  workId: string,
  format: ExportFormat
): Promise<ExportedFile> {
  const book = await loadExportBook(db, workId);
  if (book.chapters.length === 0) throw new Error('这本书还没有正文，先写一章再导出');
  return render(book, format);
}

/** 单章导出：书名_第N章.格式。 */
export async function exportChapter(
  db: AppDb,
  chapterId: string,
  format: ExportFormat
): Promise<ExportedFile> {
  const rows = await db.select().from(chapters).where(eq(chapters.id, chapterId)).limit(1);
  const chapter = rows[0];
  if (!chapter) throw new Error('章节不存在');
  const revisionId = chapter.currentRevisionId ?? chapter.canonicalRevisionId;
  if (!revisionId) throw new Error('这一章还没有正文');
  const revRows = await db
    .select({ content: chapterRevisions.content })
    .from(chapterRevisions)
    .where(eq(chapterRevisions.id, revisionId))
    .limit(1);
  const content = revRows[0]?.content ?? '';
  if (!content.trim()) throw new Error('这一章还没有正文');

  const workRows = await db.select().from(works).where(eq(works.id, chapter.workId)).limit(1);
  const book: ExportBook = {
    title: `${workRows[0]?.title ?? '未命名'}_第${chapter.idx}章`,
    genre: workRows[0]?.genre,
    chapters: [{ idx: chapter.idx, title: chapter.title, content }],
  };
  return render(book, format);
}

function render(book: ExportBook, format: ExportFormat): ExportedFile {
  if (format === 'txt') {
    return { name: exportFileName(book.title, 'txt'), mime: 'text/plain', text: buildTxt(book) };
  }
  if (format === 'md') {
    return {
      name: exportFileName(book.title, 'md'),
      mime: 'text/markdown',
      text: buildMarkdown(book),
    };
  }
  return {
    name: exportFileName(book.title, 'epub'),
    mime: 'application/epub+zip',
    bytes: buildEpub(book),
  };
}