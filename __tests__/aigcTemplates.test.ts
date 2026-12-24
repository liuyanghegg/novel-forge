import { describe, expect, it } from 'vitest';
import { AIGC_TEMPLATES } from '@/domain/prompts/aigcTemplates';

describe('AIGC 模板', () => {
  it('六个模板齐全且各自带任务段', () => {
    expect(AIGC_TEMPLATES).toHaveLength(6);
    for (const template of AIGC_TEMPLATES) {
      expect(template.id).toMatch(/^tpl-aigc-/);
      expect(template.name.length).toBeGreaterThan(0);
      expect(template.prompt).toContain('【任务】');
      expect(template.prompt).toContain('直接输出');
    }
  });

  it('名称唯一', () => {
    const names = new Set(AIGC_TEMPLATES.map((item) => item.name));
    expect(names.size).toBe(AIGC_TEMPLATES.length);
  });
});