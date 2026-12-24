import { describe, expect, it } from 'vitest';
import { polishImproved, scoreAntiAi, topRules } from '../src/domain/rules/antiAi';
import { RULEBOOK } from '../src/domain/rules/rulebook';

describe('scoreAntiAi', () => {
  it('统计禁用词出现次数', () => {
    const result = scoreAntiAi('他缓缓抬头，心中缓缓一沉。', RULEBOOK);
    expect(result.byRule['word:缓缓']).toBe(2);
    expect(result.total).toBeGreaterThanOrEqual(2);
  });

  it('识别句式正则', () => {
    const result = scoreAntiAi('他眼中闪过一丝寒意。', RULEBOOK);
    expect(result.byRule.eye_flash).toBe(1);
    expect(result.hits[0].excerpt).toContain('眼中');
  });

  it('干净的文本命中为零', () => {
    const result = scoreAntiAi('张三踏进渡口，雨还没停。', RULEBOOK);
    expect(result.total).toBe(0);
  });

  it('同一输入多次评分结果一致', () => {
    const text = '他缓缓抬头，眼中闪过一丝寒意，顿时明白了什么。';
    const first = scoreAntiAi(text, RULEBOOK);
    const second = scoreAntiAi(text, RULEBOOK);
    expect(second.total).toBe(first.total);
    expect(second.byRule).toEqual(first.byRule);
  });

  it('命中按出现位置排序', () => {
    const result = scoreAntiAi('缓缓之后，又是缓缓。', RULEBOOK);
    expect(result.hits[0].index).toBeLessThan(result.hits[1].index);
  });

  it('topRules 只给最高频的几项', () => {
    const result = scoreAntiAi('缓缓缓缓缓缓，眼中闪过一丝寒意。', RULEBOOK);
    expect(topRules(result.byRule, 1)[0]).toContain('缓缓');
  });
});

describe('polishImproved', () => {
  const draft = { total: 12, hits: [], byRule: {} };
  const polishedGood = { total: 4, hits: [], byRule: {} };
  const polishedBad = { total: 12, hits: [], byRule: {} };

  it('命中下降且低于阈值才算改善', () => {
    expect(polishImproved(draft, polishedGood, 8)).toBe(true);
  });

  it('没有下降就不算改善', () => {
    expect(polishImproved(draft, polishedBad, 8)).toBe(false);
  });

  it('降到阈值以下但未下降同样不算', () => {
    const equal = { total: 12, hits: [], byRule: {} };
    expect(polishImproved(equal, equal, 20)).toBe(false);
  });
});