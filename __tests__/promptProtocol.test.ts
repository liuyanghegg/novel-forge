import { describe, expect, it } from 'vitest';
import { BUILTIN_PROMPTS } from '@/domain/prompts/loader';

describe('writer 提示词与门禁一致', () => {
  it('三条协议约束都写在提示词里', () => {
    const text = BUILTIN_PROMPTS.writer;
    // 门禁 G003：fact_updates 必须带 entity_id
    expect(text).toContain('entity_id');
    // 门禁 H005：时间只能前进或持平
    expect(text).toContain('只能前进');
    // 门禁 H002：单章新增实体上限
    expect(text).toContain('按千字 5 个、最少 5 个');
  });

  it('提示词要求提交完整正文而非占位符', () => {
    const text = BUILTIN_PROMPTS.writer;
    expect(text).toContain('正文');
    expect(text.length).toBeGreaterThan(300);
  });
});
