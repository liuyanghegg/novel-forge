import { describe, expect, it } from 'vitest';
import { parseChineseNumber, repairMoneyArithmetic, toChineseNumber } from '@/domain/services/moneyRepair';

describe('金额算式自动校正', () => {
  it('中文数字可互转', () => {
    expect(parseChineseNumber('二百三十一')).toBe(231);
    expect(parseChineseNumber('一百八十六')).toBe(186);
    expect(toChineseNumber(213)).toBe('二百一十三');
  });

  it('算式正确但末页余额抄错时按算式纠正正文与 CHANGES', () => {
    const repaired = repairMoneyArithmetic(
      '末页记账。\n\n二百三十一减七减四减二减三减二。\n\n一百八十六。\n\n他把本子合上。',
      { money: '一百八十六', note: '二百三十一减房钱七、船钱四、抄录二、电话两块' }
    );
    expect(repaired.changed).toBe(true);
    expect(repaired.content).toContain('二百一十三。');
    expect(repaired.content).not.toContain('一百八十六。');
    expect(repaired.changes.money).toBe('二百一十三');
  });

  it('普通叙述中的金额不误改', () => {
    const repaired = repairMoneyArithmetic('他数出二百块，放回口袋。', { money: '二百块' });
    expect(repaired.changed).toBe(false);
    expect(repaired.content).toBe('他数出二百块，放回口袋。');
  });
});
