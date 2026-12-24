import { describe, expect, it } from 'vitest';
import { chapterRevisions, chapters, works } from '@/db/schema';
import { buildEpub } from '@/domain/export/epub';
import { exportChapter, exportWork, loadExportBook } from '@/domain/export/exportWork';
import { buildMarkdown, buildTxt, exportFileName } from '@/domain/export/text';
import { listZipEntries } from '@/domain/export/zip';
import { createTestDb } from './helpers/testDb';

const book = {
  title: '夜渡无归人',
  author: '某作者',
  genre: '悬疑',
  chapters: [
    { idx: 1, title: '夜船初渡', content: '沈舟接手渡口。\n\n第一夜，船身轻得异常。' },
    { idx: 2, title: null, content: '旧账浮出水面。' },
  ],
};

describe('导出 txt / markdown', () => {
  it('txt 含书名与章名，LF 结尾', () => {
    const text = buildTxt(book);
    expect(text).toContain('《夜渡无归人》');
    expect(text).toContain('作者：某作者');
    expect(text).toContain('第1章 夜船初渡');
    expect(text).toContain('第2章');
    expect(text.endsWith('\n')).toBe(true);
    expect(text.includes('\r')).toBe(false);
  });

  it('md 用标题层级与题材引用', () => {
    const text = buildMarkdown(book);
    expect(text.startsWith('# 夜渡无归人')).toBe(true);
    expect(text).toContain('> 题材：悬疑');
    expect(text).toContain('## 第1章 夜船初渡');
    expect(text).toContain('## 第2章');
  });

  it('章名已带“第N章”时不再重复编号', () => {
    const text = buildMarkdown({
      title: '测试书',
      chapters: [{ idx: 1, title: '第1章', content: '正文。' }],
    });
    expect(text).toContain('## 第1章\n');
    expect(text).not.toContain('第1章 第1章');
  });

  it('文件名过滤非法字符', () => {
    expect(exportFileName('夜渡/无归:*人', 'txt')).toBe('夜渡_无归_人.txt');
    expect(exportFileName('   ', 'md')).toBe('未命名.md');
  });
});

describe('导出 epub', () => {
  it('zip 结构含 mimetype 且位于第一项', () => {
    const bytes = buildEpub(book);
    const names = listZipEntries(bytes);
    expect(names[0]).toBe('mimetype');
    expect(names).toContain('META-INF/container.xml');
    expect(names).toContain('OEBPS/content.opf');
    expect(names).toContain('OEBPS/nav.xhtml');
    expect(names).toContain('OEBPS/toc.ncx');
    expect(names).toContain('OEBPS/chapter-1.xhtml');
    expect(names).toContain('OEBPS/chapter-2.xhtml');
  });

  it('mimetype 内容符合规范', () => {
    const bytes = buildEpub(book);
    const decoder = new TextDecoder();
    // 本地文件头 30 字节 + 名字 8 字节后就是内容
    const start = 30 + 'mimetype'.length;
    const content = decoder.decode(bytes.slice(start, start + 20));
    expect(content).toBe('application/epub+zip');
  });

  it('章节 xhtml 含正文并转义', () => {
    const bytes = buildEpub({
      title: '书<名>',
      chapters: [{ idx: 1, title: 'a&b', content: '他问：“为什么？”' }],
    });
    const decoder = new TextDecoder();
    const names = listZipEntries(bytes);
    const indexOfExtras = names.indexOf('OEBPS/chapter-1.xhtml');
    expect(indexOfExtras).toBeGreaterThan(-1);
    const all = decoder.decode(bytes);
    expect(all).toContain('a&amp;b');
    expect(all).toContain('他问');
  });
});

describe('exportWork 从库导出', () => {
  it('三种格式都能生成，空作品报错', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_ex', title: '夜渡', genre: '悬疑', createdAt: 1, updatedAt: 1 });
    await db.insert(chapters).values({
      id: 'c_ex',
      workId: 'w_ex',
      idx: 1,
      title: '夜船初渡',
      status: 'canonical',
      currentRevisionId: 'rev_ex',
    });
    await db.insert(chapterRevisions).values({
      id: 'rev_ex',
      chapterId: 'c_ex',
      version: 1,
      content: '沈舟接手渡口。',
      contentHash: 'h',
      source: 'draft',
      createdAt: 1,
    });

    const loaded = await loadExportBook(db, 'w_ex');
    expect(loaded.chapters).toHaveLength(1);

    const txt = await exportWork(db, 'w_ex', 'txt');
    expect(txt.name).toBe('夜渡.txt');
    expect(txt.text).toContain('沈舟接手渡口。');

    const md = await exportWork(db, 'w_ex', 'md');
    expect(md.text).toContain('# 夜渡');

    const epub = await exportWork(db, 'w_ex', 'epub');
    expect(epub.bytes && epub.bytes.length).toBeGreaterThan(0);

    await db.insert(works).values({ id: 'w_empty', title: '空书', createdAt: 1, updatedAt: 1 });
    await expect(exportWork(db, 'w_empty', 'txt')).rejects.toThrow('还没有正文');
  });

  it('单章导出带书名与章号，无正文时报错', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_one', title: '夜渡', createdAt: 1, updatedAt: 1 });
    await db.insert(chapters).values([
      {
        id: 'c_one1',
        workId: 'w_one',
        idx: 3,
        title: '旧账',
        status: 'canonical',
        currentRevisionId: 'rev_one1',
      },
      { id: 'c_one2', workId: 'w_one', idx: 4, title: '无正文', status: 'planned' },
    ]);
    await db.insert(chapterRevisions).values({
      id: 'rev_one1',
      chapterId: 'c_one1',
      version: 1,
      content: '旧账浮出水面。',
      contentHash: 'h',
      source: 'draft',
      createdAt: 1,
    });

    const file = await exportChapter(db, 'c_one1', 'md');
    expect(file.name).toBe('夜渡_第3章.md');
    expect(file.text).toContain('## 第3章 旧账');
    expect(file.text).toContain('旧账浮出水面。');
    expect(file.text).not.toContain('无正文');

    await expect(exportChapter(db, 'c_one2', 'txt')).rejects.toThrow('还没有正文');
    await expect(exportChapter(db, 'missing', 'txt')).rejects.toThrow('章节不存在');
  });
});
