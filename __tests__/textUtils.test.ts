import { describe, expect, it } from 'vitest';
import { countBannedWords, countWords, tailByChars } from '@/lib/text';
import { hashText } from '@/lib/hash';

describe('文本工具', () => {
  it('countWords：中文按字、英文按词', () => {
    expect(countWords('沈舟接手渡口')).toBe(6);
    expect(countWords('hello world')).toBe(2);
    expect(countWords('沈舟 hello 渡口')).toBe(5);
    expect(countWords('')).toBe(0);
  });

  it('countBannedWords：计数并给出最多的五个', () => {
    const result = countBannedWords('不禁 不禁 突然 突然 突然 然后', ['不禁', '突然', '然后']);
    expect(result.total).toBe(6);
    expect(result.sample[0]).toBe('突然(3)');
    expect(result.sample).toHaveLength(3);
  });

  it('tailByChars 只取尾部，非法长度返回空', () => {
    expect(tailByChars('一二三四五', 2)).toBe('四五');
    expect(tailByChars('短', 10)).toBe('短');
    expect(tailByChars('一二三', 0)).toBe('');
    expect(tailByChars('一二三', -1)).toBe('');
  });

  it('hashText 同文同值、异文异值', () => {
    expect(hashText('沈舟')).toBe(hashText('沈舟'));
    expect(hashText('沈舟')).not.toBe(hashText('沈舟 '));
  });

  it('countWords 忽略标点与空白', () => {
    expect(countWords('沈舟，接手渡口。')).toBe(6);
    expect(countWords('   ')).toBe(0);
    expect(countWords('a-b-c')).toBe(3);
  });
});