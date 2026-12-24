export type ExportChapter = { idx: number; title: string | null; content: string };
export type ExportBook = {
  title: string;
  author?: string;
  genre?: string | null;
  chapters: ExportChapter[];
};

function chapterHeading(chapter: ExportChapter): string {
  const title = chapter.title?.trim();
  if (title?.startsWith(`第${chapter.idx}章`)) return title;
  return `第${chapter.idx}章${title ? ` ${title}` : ''}`;
}

function cleanContent(text: string): string {
  return text.trim().replace(/\r\n/g, '\n');
}

/** 纯文本：书名 → 作者 → 逐章（章名、正文、空行分隔）。 */
export function buildTxt(book: ExportBook): string {
  const lines: string[] = [`《${book.title}》`];
  if (book.author) lines.push(`作者：${book.author}`);
  lines.push('');
  for (const chapter of book.chapters) {
    lines.push(chapterHeading(chapter));
    lines.push('');
    lines.push(cleanContent(chapter.content));
    lines.push('');
    lines.push('');
  }
  return lines.join('\n').trimEnd() + '\n';
}

/** Markdown：一级标题书名，二级标题章节。 */
export function buildMarkdown(book: ExportBook): string {
  const lines: string[] = [`# ${book.title}`, ''];
  if (book.genre) lines.push(`> 题材：${book.genre}`);
  if (book.author) lines.push(`> 作者：${book.author}`);
  if (book.genre || book.author) lines.push('');
  for (const chapter of book.chapters) {
    lines.push(`## ${chapterHeading(chapter)}`, '');
    for (const paragraph of cleanContent(chapter.content).split('\n')) {
      lines.push(paragraph);
      lines.push('');
    }
  }
  return lines.join('\n').trimEnd() + '\n';
}

export function exportFileName(title: string, ext: string): string {
  const safe = title
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || '未命名';
  return `${safe}.${ext}`;
}
