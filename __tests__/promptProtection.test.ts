import { describe, expect, it } from 'vitest';
import {
  BUILTIN_PROMPTS,
  extractPlaceholders,
  protectedBlock,
  validatePromptContent,
} from '@/domain/prompts/loader';

describe('prompt 编辑保护', () => {
  it('内置提示词自身通过校验', () => {
    for (const role of Object.keys(BUILTIN_PROMPTS) as (keyof typeof BUILTIN_PROMPTS)[]) {
      expect(validatePromptContent(role, BUILTIN_PROMPTS[role])).toEqual([]);
    }
  });

  it('planner 受保护块覆盖 write_blueprint 输出格式', () => {
    const block = protectedBlock('planner');
    expect(block).toContain('write_blueprint');
    expect(block).toContain('scene_beats');
  });

  it('writer 受保护块是完整提交契约', () => {
    const block = protectedBlock('writer');
    expect(block).toContain('submit_chapter_output');
    expect(block).toContain('fact_updates');
  });

  it('删掉受保护段落会被拒绝', () => {
    const builtin = BUILTIN_PROMPTS.planner;
    const block = protectedBlock('planner');
    const tampered = builtin.replace(block, '【输出格式】\n（用户乱改）');
    const errors = validatePromptContent('planner', tampered);
    expect(errors.some((e) => e.includes('受保护'))).toBe(true);
  });

  it('改写自然语言部分可通过', () => {
    const builtin = BUILTIN_PROMPTS.writer;
    const edited = `【自定义补充】\n请多用短句。\n\n${builtin}`;
    expect(validatePromptContent('writer', edited)).toEqual([]);
  });

  it('提取占位符', () => {
    expect(extractPlaceholders('a {{x}} b ${Y} c').sort()).toEqual(['${Y}', '{{x}}']);
  });
});
