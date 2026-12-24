import { describe, expect, it } from 'vitest';
import { describeDiff, diffSummary } from '@/domain/services/diff';

describe('版本对照', () => {
  it('统计新增/删除/共有行与字数差', () => {
    const from = '第一行\n第二行\n第三行';
    const to = '第一行\n第三行\n第四行\n第五行';
    const summary = diffSummary(from, to);
    expect(summary.addedLines).toBe(2);
    expect(summary.removedLines).toBe(1);
    expect(summary.commonLines).toBe(2);
    expect(summary.charDelta).toBe(to.length - from.length);
  });

  it('相同内容零差异', () => {
    const text = '沈舟接手渡口。\n夜里听见水声。';
    const summary = diffSummary(text, text);
    expect(summary.addedLines).toBe(0);
    expect(summary.removedLines).toBe(0);
    expect(describeDiff(summary)).toContain('字数持平');
  });

  it('描述文案区分增多与减少', () => {
    expect(describeDiff(diffSummary('短', '变长了一些'))).toContain('多');
    expect(describeDiff(diffSummary('长一些的句子', '短'))).toContain('少');
  });

  it('空内容与空行不影响统计', () => {
    const summary = diffSummary('', '第一行\n\n第二行');
    expect(summary.addedLines).toBe(2);
    expect(summary.removedLines).toBe(0);
    expect(diffSummary('', '')).toEqual({
      addedLines: 0,
      removedLines: 0,
      commonLines: 0,
      charDelta: 0,
    });
  });
});