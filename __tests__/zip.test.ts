import { describe, expect, it } from 'vitest';
import { crc32, listZipEntries, zipStore } from '@/domain/export/zip';

const encoder = new TextEncoder();

describe('store zip 写入器', () => {
  it('crc32 与标准测试向量一致', () => {
    expect(crc32(encoder.encode('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });

  it('条目顺序与文件名可完整读回', () => {
    const bytes = zipStore([
      { name: 'mimetype', data: encoder.encode('application/epub+zip') },
      { name: 'META-INF/container.xml', data: encoder.encode('<container/>') },
      { name: 'OEBPS/chapter-1.xhtml', data: encoder.encode('<html/>') },
    ]);
    expect(listZipEntries(bytes)).toEqual([
      'mimetype',
      'META-INF/container.xml',
      'OEBPS/chapter-1.xhtml',
    ]);
  });

  it('空输入产出合法 EOCD', () => {
    const bytes = zipStore([]);
    expect(bytes.length).toBe(22);
    expect(listZipEntries(bytes)).toEqual([]);
  });
});