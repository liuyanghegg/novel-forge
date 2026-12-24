import { describe, expect, it } from 'vitest';
import { emptySnapshot } from '@/domain/services/snapshot';
import { trimSnapshotToBudget } from '@/domain/services/chapterContext';

const payload = {
  ...emptySnapshot(1),
  characters: [
    { id: 'e1', name: '沈舟', profile: '摆渡人，怕水' },
    { id: 'e2', name: '老船工', profile: '沉默寡言' },
  ],
  factions: [{ id: 'f1', name: '渡口行会' }],
  items: [{ id: 'i1', name: '船票' }],
  registry: [
    { id: 'e1', name: '沈舟' },
    { id: 'e2', name: '老船工' },
  ],
  foreshadows: [{ code: 'F1', status: 'open', note: '船底藏物' }],
  conflicts: [{ id: 'cf1', name: '旧债', heat: 3 }],
} as never;

describe('快照按预算降级', () => {
  it('预算充足时不裁剪', () => {
    const result = trimSnapshotToBudget(payload, 100_000);
    expect(result.trimmed).toBe(false);
  });

  it('预算极小也至少留一个角色', () => {
    const result = trimSnapshotToBudget(payload, 60);
    expect(result.trimmed).toBe(true);
    expect(result.payload.characters.length).toBeGreaterThanOrEqual(1);
    expect(result.payload.conflicts).toHaveLength(0);
  });
});