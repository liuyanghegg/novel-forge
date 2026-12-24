import { describe, expect, it } from 'vitest';
import { maskUsername } from '../server/feedback';

describe('反馈用户名脱敏', () => {
  it('不显示完整用户名', () => {
    expect(maskUsername('jdsy1234')).toBe('j***');
    expect(maskUsername('admin')).not.toContain('dmin');
  });

  it('掩码长度固定，不随真实长度变化', () => {
    const a = maskUsername('abc');
    const b = maskUsername('a'.repeat(32));
    expect(a.length).toBe(4);
    expect(b.length).toBe(4);
    expect(a.length).toBe(b.length);
  });

  it('空用户名回退为固定掩码', () => {
    expect(maskUsername('')).toBe('***');
    expect(maskUsername('   ')).toBe('***');
  });
});