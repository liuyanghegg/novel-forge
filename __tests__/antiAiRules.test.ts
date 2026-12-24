import { describe, expect, it } from 'vitest';
import { scoreAntiAi } from '@/domain/rules/antiAi';

describe('去 AI 味本地评分', () => {
  it('同时命中字面词与正则', () => {
    const result = scoreAntiAi('他感到震撼，然后他感到震撼了', {
      banned_words: ['他感到震撼'],
      banned_patterns: [{ id: 'pat-然后', pattern: '然后' }],
    });
    expect(result.byRule['word:他感到震撼']).toBe(2);
    expect(result.byRule['pat-然后']).toBe(1);
    expect(result.total).toBe(3);
  });
});
