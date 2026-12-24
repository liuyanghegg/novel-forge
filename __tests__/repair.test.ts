import { describe, expect, it } from 'vitest';
import { buildRepairHints, groupFailures } from '@/domain/pipeline/repair';

const failure = (code: string, message: string, field?: string) => ({ code, message, field });

describe('门禁失败聚合与修复提示', () => {
  it('同 code 同字段合并并计数', () => {
    const grouped = groupFailures([
      failure('H002', '新增实体过多', 'entities'),
      failure('H002', '新增实体过多', 'entities'),
      failure('H002', '另有 1 个重复', 'entities'),
    ]);
    expect(grouped).toHaveLength(1);
    expect(grouped[0].message).toContain('（共 3 处）');
  });

  it('不同 code 或字段不合并', () => {
    const grouped = groupFailures([
      failure('H002', '实体过多', 'entities'),
      failure('H004', 'AI 味超阈值', 'content'),
      failure('H002', '实体过多', 'other'),
    ]);
    expect(grouped).toHaveLength(3);
  });

  it('修复提示带策略箭头，未知 code 用默认策略', () => {
    const hints = buildRepairHints([
      failure('G006', '字数不足', 'content'),
      failure('X999', '未知问题'),
    ]);
    expect(hints).toHaveLength(2);
    expect(hints[0]).toContain('G006');
    expect(hints[0]).toContain('→');
    expect(hints[1]).toContain('→');
  });
});