import { describe, expect, it } from 'vitest';
import { buildMarkdown } from '@/domain/export/text';
import { listZipEntries } from '@/domain/export/zip';

describe('覆盖补充 3', () => {
  it('markdown 无题材/作者时不输出引用块', () => {
    const text = buildMarkdown({
      title: '书',
      chapters: [{ idx: 1, title: '一', content: '甲。' }],
    });
    expect(text).not.toContain('> 题材');
    expect(text).not.toContain('> 作者');
    expect(text).toContain('## 第1章 一');
  });

  it('非 zip 数据返回空条目列表', () => {
    expect(listZipEntries(new Uint8Array([1, 2, 3, 4]))).toEqual([]);
  });
});