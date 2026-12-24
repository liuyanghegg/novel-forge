import { describe, expect, it } from 'vitest';
import { detectRepeatedSentences } from '@/domain/rules/repetition';

describe('detectRepeatedSentences', () => {
  it('识别完全相同的句子并按次数排序', () => {
    const text = [
      '雨还没停。',
      '张三踏进渡口，雨还没停。',
      '他摸了摸袖中的玉佩，裂纹比昨日更长。',
      '张三踏进渡口，雨还没停。',
      '他摸了摸袖中的玉佩，裂纹比昨日更长。',
    ].join('');
    const result = detectRepeatedSentences(text);
    expect(result.length).toBe(2);
    expect(result[0].count).toBe(2);
  });

  it('过短的句子不计入，避免把“他笑了”判成重复', () => {
    const result = detectRepeatedSentences('他笑了。他笑了。他笑了。', { minLength: 10 });
    expect(result).toHaveLength(0);
  });

  it('没有重复时返回空', () => {
    const result = detectRepeatedSentences('第一句完全不同的内容。第二句也是完全不同的内容。');
    expect(result).toHaveLength(0);
  });
});