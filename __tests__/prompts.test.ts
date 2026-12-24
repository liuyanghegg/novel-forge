import { describe, expect, it } from 'vitest';
import { ROLES } from '../src/agent/roles/roleToolsets';
import { BUILTIN_PROMPTS } from '../src/domain/prompts/loader';

/** 每个角色的主工具；提示词里必须出现它的调用形状。 */
const PRIMARY_TOOL: Record<string, string> = {
  planner: 'write_blueprint(',
  writer: 'submit_chapter_output(',
  critic: 'submit_gate_opinion(',
  polisher: 'write_chapter_draft(',
  statekeeper: 'update_fact(',
  assistant: 'update_fact(',
};

describe('内置提示词', () => {
  it('所有角色都有提示词', () => {
    for (const role of ROLES) {
      expect(BUILTIN_PROMPTS[role]).toBeDefined();
      expect(BUILTIN_PROMPTS[role].length).toBeGreaterThan(200);
    }
  });

  it('每个角色都声明角色与硬规则', () => {
    for (const role of ROLES) {
      expect(BUILTIN_PROMPTS[role]).toContain('【角色】');
      expect(BUILTIN_PROMPTS[role]).toContain('【硬规则】');
    }
  });

  it('每个角色都有工作步骤与自检清单', () => {
    for (const role of ROLES) {
      expect(BUILTIN_PROMPTS[role]).toContain('【工作步骤】');
      expect(BUILTIN_PROMPTS[role]).toContain('【自检】');
    }
  });

  it('每个角色都带主工具的调用示例', () => {
    for (const role of ROLES) {
      expect(BUILTIN_PROMPTS[role]).toContain(PRIMARY_TOOL[role]);
    }
  });

  it('写手提示词包含 CHANGES 协议要点', () => {
    const writer = BUILTIN_PROMPTS.writer;
    expect(writer).toContain('---CHANGES---');
    expect(writer).toContain('chapter_id');
    expect(writer).toContain('fact_updates');
    expect(writer).toContain('new_entities');
    expect(writer).toContain('tmp_');
  });

  it('写手提示词要求以快照为准，不靠记忆', () => {
    expect(BUILTIN_PROMPTS.writer).toContain('read_fact_snapshot');
    expect(BUILTIN_PROMPTS.writer).toContain('与快照冲突');
  });

  it('润色者禁止改变事实', () => {
    expect(BUILTIN_PROMPTS.polisher).toContain('不得新增或删除情节事件');
    expect(BUILTIN_PROMPTS.polisher).toContain('原样透传');
  });

  it('规划者要求沿用已有实体，不得另造主角', () => {
    expect(BUILTIN_PROMPTS.planner).toContain('不得另造');
    expect(BUILTIN_PROMPTS.planner).toContain('entity_id');
  });

  it('规划者与写手要求记录专业实体档案，不只记地点时间', () => {
    expect(BUILTIN_PROMPTS.planner).toContain('personality');
    expect(BUILTIN_PROMPTS.planner).toContain('appearance');
    expect(BUILTIN_PROMPTS.planner).toContain('说话方式');
    expect(BUILTIN_PROMPTS.planner).toContain('地点：地理与空间结构');
    expect(BUILTIN_PROMPTS.writer).toContain('外貌、性格、欲望、恐惧、缺陷、说话方式');
    expect(BUILTIN_PROMPTS.writer).toContain('组织写规则');
    expect(BUILTIN_PROMPTS.writer).toContain('物品写外观');
  });

  it('每个角色都声明输入与输出形式', () => {
    for (const role of ROLES) {
      expect(BUILTIN_PROMPTS[role]).toContain('【可用资料】');
    }
  });

  it('不再引用已废弃的文本契约', () => {
    for (const role of ROLES) {
      expect(BUILTIN_PROMPTS[role]).not.toContain('OUTPUT_CONTRACT');
      expect(BUILTIN_PROMPTS[role]).not.toContain('CHANGES_SHAPE');
    }
  });

  it('每个角色都有正反例对照', () => {
    for (const role of ROLES) {
      expect(BUILTIN_PROMPTS[role]).toContain('【正反例】');
      expect(BUILTIN_PROMPTS[role]).toContain('错误');
    }
  });

  it('提示词长度受控，不喧宾夺主', () => {
    for (const role of ROLES) {
      const limit = role === 'writer' ? 6_200 : 3_200;
      expect(BUILTIN_PROMPTS[role].length).toBeLessThanOrEqual(limit);
    }
  });

  it('提示词里不留占位符', () => {
    for (const role of ROLES) {
      expect(BUILTIN_PROMPTS[role]).not.toMatch(/TODO|FIXME|XXX|待补充/);
    }
  });
});
