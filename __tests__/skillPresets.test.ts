import { describe, expect, it } from 'vitest';
import { SKILL_PRESETS } from '@/domain/prompts/skillPresets';
import { ROLES } from '@/agent/roles/roleToolsets';

describe('内置写作 Skill 预设', () => {
  it('包含 5 个预设且阶段合法、内容非空', () => {
    expect(SKILL_PRESETS).toHaveLength(5);
    for (const p of SKILL_PRESETS) {
      expect((ROLES as readonly string[]).includes(p.role)).toBe(true);
      expect(p.name.length).toBeGreaterThan(0);
      expect(p.content.length).toBeGreaterThan(0);
    }
  });
});