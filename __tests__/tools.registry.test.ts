import { describe, expect, it } from 'vitest';
import { executeToolCall } from '../src/agent/tools/executor';
import { registerCoreTools } from '../src/agent/tools/defs';
import { parseChangesArgument } from '../src/agent/tools/defs/writeChapterDraft';
import {
  getTool,
  listRegisteredTools,
  listToolSpecsForRole,
  listToolsForRole,
  type ToolContext,
} from '../src/agent/tools/registry';
import type { AppDb } from '../src/db/client';

registerCoreTools();

const mockDb = {
  insert: () => ({ values: async () => undefined }),
} as unknown as AppDb;

function context(role: ToolContext['role']): ToolContext {
  return { db: mockDb, workId: 'w_1', chapterId: 'ch_1', role, now: () => 1 };
}

const neverAsk = async () => true;

describe('工具注册表', () => {
  it('注册核心工具且不重复', () => {
    const names = listRegisteredTools().sort();
    expect(names).toEqual(
      expect.arrayContaining([
        'read_blueprint',
        'read_fact_snapshot',
        'read_prev_chapter_tail',
        'write_chapter_draft',
        'read_chapter_revision',
        'submit_gate_opinion',
        'update_fact',
      ])
    );
    registerCoreTools();
    expect(listRegisteredTools()).toHaveLength(names.length);
  });

  it('写手的可见工具只含白名单内已注册项', () => {
    const names = listToolsForRole('writer').map((tool) => tool.name);
    expect(names).toContain('submit_chapter_output');
    expect(names).not.toContain('write_chapter_draft');
    expect(names).not.toContain('update_fact');
    expect(names).not.toContain('commit_chapter');
  });

  it('对话助手能读写作品数据，但不能碰正文写入', () => {
    const names = listToolsForRole('assistant').map((tool) => tool.name);
    expect(names).toContain('update_fact');
    expect(names).toContain('upsert_entity');
    expect(names).toContain('write_blueprint');
    expect(names).toContain('read_entity');
    expect(names).not.toContain('write_chapter_draft');
    expect(names).not.toContain('submit_chapter_output');
    expect(names).not.toContain('commit_chapter');
  });

  it('生成的 JSON Schema 可用于模型工具声明', () => {
    const spec = listToolSpecsForRole('writer').find(
      (item) => item.name === 'submit_chapter_output'
    );
    expect(spec).toBeDefined();
    const parameters = spec?.parameters as { type: string; properties: Record<string, unknown> };
    expect(parameters.type).toBe('object');
    expect(Object.keys(parameters.properties)).toEqual(['content', 'changes']);
    expect(Object.prototype.hasOwnProperty.call(parameters, '$schema')).toBe(false);
  });

  it('危险工具不对任何角色暴露', () => {
    for (const role of ['planner', 'writer', 'critic', 'polisher', 'statekeeper'] as const) {
      const names = listToolsForRole(role).map((tool) => tool.name);
      expect(names).not.toContain('commit_chapter');
      expect(names).not.toContain('restore_checkpoint');
    }
  });
});

describe('executeToolCall', () => {
  it('未注册工具直接拒绝并落审计', async () => {
    const result = await executeToolCall({
      toolName: 'delete_everything',
      args: {},
      ctx: context('writer'),
      ask: neverAsk,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('unknown_tool');
  });

  it('角色越权调用被拒绝', async () => {
    const result = await executeToolCall({
      toolName: 'write_chapter_draft',
      args: { content: 'x', changes_raw: '{}' },
      ctx: context('critic'),
      ask: neverAsk,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('forbidden');
  });
});

describe('parseChangesArgument', () => {
  const valid = {
    chapter_id: 'ch_1',
    fact_updates: [],
    foreshadow_actions: [],
    new_entities: [],
    conflict_updates: [],
    time_advance: {},
  };

  it('接受纯 JSON', () => {
    expect(parseChangesArgument(JSON.stringify(valid)).ok).toBe(true);
  });

  it('接受被代码围栏包裹的 JSON', () => {
    const raw = '```json\n' + JSON.stringify(valid) + '\n```';
    expect(parseChangesArgument(raw).ok).toBe(true);
  });

  it('缺字段时返回可读问题列表', () => {
    const result = parseChangesArgument(JSON.stringify({ chapter_id: 'ch_1' }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.length).toBeGreaterThan(0);
  });
});

describe('getTool', () => {
  it('返回已注册定义', () => {
    expect(getTool('read_blueprint')?.isWrite).toBe(false);
    expect(getTool('write_chapter_draft')?.isWrite).toBe(true);
  });
});