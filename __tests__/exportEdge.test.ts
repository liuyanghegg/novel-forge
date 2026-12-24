import { describe, expect, it } from 'vitest';
import { buildEpub } from '@/domain/export/epub';
import { buildMarkdown, buildTxt, exportFileName } from '@/domain/export/text';
import { listZipEntries } from '@/domain/export/zip';

describe('导出边界', () => {
  it('超长书名截断到 40 字', () => {
    const name = exportFileName('长'.repeat(60), 'txt');
    expect(name.length).toBe(44); // 40 + '.txt'
  });

  it('没有章节时 txt/md 只输出书名', () => {
    const book = { title: '空书', chapters: [] };
    expect(buildTxt(book)).toBe('《空书》\n');
    expect(buildMarkdown(book)).toBe('# 空书\n');
  });

  it('没有章节的 epub 仍是合法 zip', () => {
    const bytes = buildEpub({ title: '空书', chapters: [] });
    const names = listZipEntries(bytes);
    expect(names[0]).toBe('mimetype');
    expect(names).toContain('OEBPS/content.opf');
    expect(names).toContain('OEBPS/nav.xhtml');
    expect(names.some((name) => name.startsWith('OEBPS/chapter-'))).toBe(false);
  });
});