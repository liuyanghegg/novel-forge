import { describe, expect, it } from 'vitest';
import { describeToolActivity } from '@/agent/tools/activity';

describe('工具动作描述', () => {
  it('创建人物带名字', () => {
    const text = describeToolActivity(
      'upsert_entity',
      JSON.stringify({ kind: 'character', name: '沈舟' })
    );
    expect(text).toContain('人物');
    expect(text).toContain('沈舟');
  });

  it('修改状态带实体与字段', () => {
    const text = describeToolActivity(
      'update_fact',
      JSON.stringify({ entity_id: 'ent_1', field: 'location', value: '渡口' })
    );
    expect(text).toContain('ent_1');
    expect(text).toContain('location');
  });

  it('提交正文带字数', () => {
    const text = describeToolActivity(
      'submit_chapter_output',
      JSON.stringify({ content: '一二三四五六七八九十' })
    );
    expect(text).toContain('10 字');
  });

  it('蓝图描述带目标', () => {
    const text = describeToolActivity(
      'write_blueprint',
      JSON.stringify({ goal: '主角在渡口遇到怪客' })
    );
    expect(text).toContain('蓝图');
    expect(text).toContain('渡口');
  });

  it('参数缺失或非法时回退到动作名', () => {
    expect(describeToolActivity('read_work_brief', '')).toBe('读取作品设定');
    expect(describeToolActivity('unknown_tool', '')).toBe('unknown_tool');
  });
});