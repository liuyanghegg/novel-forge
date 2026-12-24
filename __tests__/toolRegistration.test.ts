import { describe, expect, it } from 'vitest';
import { CORE_TOOLS } from '@/agent/tools/defs';
import { ROLE_TOOLSETS } from '@/agent/roles/roleToolsets';
import { DEFAULT_TOOL_POLICIES } from '@/db/migrations';

const registered = CORE_TOOLS.map((tool) => tool.name);

describe('工具注册完整性', () => {
  it('核心工具都注册了', () => {
    expect(registered).toContain('read_work_brief');
    expect(registered).toContain('submit_chapter_output');
    expect(registered).toContain('update_work_setting');
    expect(registered).toContain('update_entity_profile');
  });

  it('每个注册工具都有默认策略', () => {
    const missing = registered.filter(
      (name) => !DEFAULT_TOOL_POLICIES.some((policy) => policy.toolName === name)
    );
    expect(missing).toEqual([]);
  });

  it('助手能改作品设定与人物档案', () => {
    expect(ROLE_TOOLSETS.assistant).toContain('update_work_setting');
    expect(ROLE_TOOLSETS.assistant).toContain('update_entity_profile');
  });

  it('助手没有正文写入权限', () => {
    expect(ROLE_TOOLSETS.assistant).not.toContain('submit_chapter_output');
    expect(ROLE_TOOLSETS.assistant).not.toContain('write_chapter_draft');
  });

  it('写工具默认仍是询问，读工具默认放行', () => {
    const byName = new Map(DEFAULT_TOOL_POLICIES.map((policy) => [policy.toolName, policy.mode]));
    expect(byName.get('read_work_brief')).toBe('allow');
    expect(byName.get('update_work_setting')).toBe('ask');
    expect(byName.get('update_entity_profile')).toBe('ask');
  });
});