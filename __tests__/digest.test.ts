import { describe, expect, it } from 'vitest';
import { composeDigest } from '@/domain/services/digest';

describe('章后总结（digest）', () => {
  it('把状态、伏笔、时间、新实体都写进去', () => {
    const text = composeDigest({
      chapterIdx: 2,
      title: '旧账',
      ops: {
        states: [{ entityId: 'e1', field: '处境', before: '写信', after: '摆渡' }],
        foreshadows: [
          { code: 'F1', action: 'setup' },
          { code: 'F2', action: 'payoff' },
        ],
        timelineAfter: { day: 3, slot: '夜' },
      } as never,
      changes: { new_entities: [{ name: '老船工' }] } as never,
    });

    expect(text).toContain('第2章《旧账》');
    expect(text).toContain('状态：');
    expect(text).toContain('F1 埋设');
    expect(text).toContain('F2 回收');
    expect(text).toContain('推进至第3日');
    expect(text).toContain('新增实体：老船工');
  });

  it('没有任何变更时给出明确说明', () => {
    const text = composeDigest({
      chapterIdx: 5,
      title: null,
      ops: { states: [], foreshadows: [] } as never,
      changes: { new_entities: [] } as never,
    });
    expect(text).toContain('第5章');
    expect(text).toContain('无状态变更');
  });
});