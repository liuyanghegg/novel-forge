import { describe, expect, it } from 'vitest';
import { ChangesSchema } from '@/domain/protocol/changes';

function parseRole(role: unknown) {
  const parsed = ChangesSchema.safeParse({
    chapter_id: 'c1',
    fact_updates: [],
    foreshadow_actions: [],
    new_entities: [{ temp_id: 'tmp_1', kind: 'character', name: '老船工', role }],
    conflict_updates: [],
    time_advance: {},
  });
  if (!parsed.success) return { ok: false as const, issues: parsed.error.issues };
  return { ok: true as const, role: parsed.data.new_entities[0]?.role };
}

describe('new_entities.role 归一', () => {
  it('中文/英文别名映射到协议枚举', () => {
    expect(parseRole('主角')).toMatchObject({ ok: true, role: 'main' });
    expect(parseRole('配角')).toMatchObject({ ok: true, role: 'supporting' });
    expect(parseRole('龙套')).toMatchObject({ ok: true, role: '龙套' });
    expect(parseRole('supporting')).toMatchObject({ ok: true, role: 'supporting' });
  });

  it('未知 role 被丢弃而不是整条打回', () => {
    const result = parseRole('boss');
    expect(result.ok).toBe(true);
    expect(result.ok && result.role).toBeUndefined();
  });
});