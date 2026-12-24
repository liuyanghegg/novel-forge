import { describe, expect, it } from 'vitest';
import { estimateTokens } from '@/agent/runtime/contextBudget';

describe('token 估算', () => {
  it('空串为 0', () => {
    expect(estimateTokens('')).toBe(0);
  });

  it('中文按字计，英文按四字符一 token', () => {
    expect(estimateTokens('沈舟渡口')).toBe(4);
    expect(estimateTokens('abcd')).toBe(1);
    expect(estimateTokens('abcde')).toBe(2);
    expect(estimateTokens('沈舟 abcd')).toBe(4);
  });

  it('标点按英文规则折算', () => {
    expect(estimateTokens('，。！？')).toBe(1);
  });
});