import { describe, expect, it } from 'vitest';
import {
  CHANGES_DELIMITER,
  formatChangesBlock,
  completeChanges,
  parseChapterOutput,
  type Changes,
} from '../src/domain/protocol/changes';

const baseChanges: Changes = {
  chapter_id: 'ch_0012',
  fact_updates: [
    {
      entity_id: 'ent_zhang',
      dim: 'state',
      field: 'realm',
      value: '筑基后期',
      reason: '服下破障丹',
    },
  ],
  foreshadow_actions: [],
  new_entities: [],
  conflict_updates: [],
  time_advance: {},
};

const body = '张三踏进渡口，雨还没停。他摸了摸袖中的玉佩，裂纹比昨日更长。';

function build(changes: unknown = baseChanges, content = body): string {
  return `${content}\n${CHANGES_DELIMITER}\n${JSON.stringify(changes, null, 2)}`;
}

describe('parseChapterOutput', () => {
  it('正常输出：分离正文与 CHANGES', () => {
    const result = parseChapterOutput(build(), 'ch_0012');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.content).toBe(body);
    expect(result.changes.chapter_id).toBe('ch_0012');
    expect(result.changes.fact_updates[0].field).toBe('realm');
    expect(result.warnings).toHaveLength(0);
  });

  it('缺少分隔符 → G001', () => {
    const result = parseChapterOutput(body);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('G001');
    expect(result.content).toBe(body);
  });

  it('JSON 损坏 → G002', () => {
    const raw = `${body}\n${CHANGES_DELIMITER}\n{ "chapter_id": "ch_0012", `;
    const result = parseChapterOutput(raw, 'ch_0012');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('G002');
  });

  it('缺少必填 key → G003', () => {
    const broken = { ...baseChanges } as Record<string, unknown>;
    delete broken.fact_updates;
    const result = parseChapterOutput(build(broken), 'ch_0012');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('G003');
  });

  it('未知顶层 key → G003', () => {
    const broken = { ...baseChanges, chapter_summary: '张三渡口遇袭' };
    const result = parseChapterOutput(build(broken), 'ch_0012');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('G003');
    expect(result.error.message).toContain('chapter_summary');
  });

  it('JSON 被代码围栏包裹仍可解析', () => {
    const fenced = `${body}\n${CHANGES_DELIMITER}\n\`\`\`json\n${JSON.stringify(
      baseChanges,
      null,
      2
    )}\n\`\`\``;
    const result = parseChapterOutput(fenced, 'ch_0012');
    expect(result.ok).toBe(true);
  });

  it('正文重复出现分隔符：按最后一次切分并告警', () => {
    const dirty = `${body}\n${CHANGES_DELIMITER}\n这是误写的分隔符\n${CHANGES_DELIMITER}\n${JSON.stringify(
      baseChanges,
      null,
      2
    )}`;
    const result = parseChapterOutput(dirty, 'ch_0012');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.warnings[0]).toContain('2 次');
  });

  it('正文为空 → G008', () => {
    const raw = `${CHANGES_DELIMITER}\n${JSON.stringify(baseChanges)}`;
    const result = parseChapterOutput(raw);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('G008');
  });

  it('chapter_id 不匹配 → G004', () => {
    const result = parseChapterOutput(build(), 'ch_0013');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('G004');
  });

  it('全角引号与尾逗号可被二次修正', () => {
    const broken = JSON.stringify(baseChanges, null, 2).replace(/"/g, '\u201d');
    const raw = `${body}\n${CHANGES_DELIMITER}\n${broken},`;
    const result = parseChapterOutput(raw, 'ch_0012');
    expect(result.ok).toBe(true);
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('temp_id 未以 tmp_ 开头时自动补前缀', () => {
    const broken = {
      ...baseChanges,
      new_entities: [
        { temp_id: 'ent_fake', kind: 'character', name: '灰袍老者' },
      ],
    };
    const result = parseChapterOutput(build(broken), 'ch_0012');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.changes.new_entities[0].temp_id).toBe('tmp_ent_fake');
  });

  it('伏笔动作的中文与变体会归一', () => {
    const result = parseChapterOutput(
      build({ ...baseChanges, foreshadow_actions: [{ code: 'FS-1', action: '埋设' }] }),
      'ch_0012'
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.changes.foreshadow_actions[0].action).toBe('setup');
  });

  it('新实体缺 tmp_ 前缀时自动补上，kind 中文会归一', () => {
    const result = parseChapterOutput(
      build({ ...baseChanges, new_entities: [{ id: 'ent_x', kind: '角色', name: '老船工' }] }),
      'ch_0012'
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.changes.new_entities[0].temp_id).toBe('tmp_ent_x');
    expect(result.changes.new_entities[0].kind).toBe('character');
  });

  it('fact_updates 缺 field 的条目被丢弃，不阻断整章', () => {
    const result = parseChapterOutput(
      build({
        ...baseChanges,
        fact_updates: [{ entity_id: 'ent_a', dim: 'state', value: 'x', reason: '测试' }],
      }),
      'ch_0012'
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.changes.fact_updates).toHaveLength(0);
  });

  it('fact_updates 用 attribute 代替 field 时能归一', () => {
    const result = parseChapterOutput(
      build({
        ...baseChanges,
        fact_updates: [
          { entity_id: 'ent_a', dim: 'state', attribute: '处境', value: '渡口', reason: '测试' },
        ],
      }),
      'ch_0012'
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.changes.fact_updates[0].field).toBe('处境');
  });

  it('completeChanges 补齐缺失的六个 key', () => {
    const result = completeChanges({ chapter_id: 'ch_1', fact_updates: [] }, 'ch_1');
    expect(result.foreshadow_actions).toEqual([]);
    expect(result.new_entities).toEqual([]);
    expect(result.conflict_updates).toEqual([]);
    expect(result.time_advance).toEqual({});
    expect(result.chapter_id).toBe('ch_1');
  });

  it('formatChangesBlock 与解析器互逆', () => {
    const raw = formatChangesBlock(body, baseChanges);
    const result = parseChapterOutput(raw, 'ch_0012');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.changes).toEqual(baseChanges);
  });

  it('模型只输出一个含 content/changes 的 JSON 时也能解析', () => {
    const raw = [
      '```json',
      JSON.stringify({ content: '正文内容', changes: baseChanges }),
      '```',
    ].join('\n');
    const result = parseChapterOutput(raw, 'ch_0012');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.content).toBe('正文内容');
    expect(result.changes.chapter_id).toBe('ch_0012');
    expect(result.warnings.some((item) => item.includes('未找到分隔符'))).toBe(true);
  });
});