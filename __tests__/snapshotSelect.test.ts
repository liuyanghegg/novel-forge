import { describe, expect, it } from 'vitest';
import { emptySnapshot, type SnapshotPayload } from '@/domain/services/snapshot';
import { selectSnapshotForChapter } from '@/domain/services/chapterContext';

function snapshot(): SnapshotPayload {
  return {
    ...emptySnapshot(1),
    characters: [
      { id: 'e1', name: '沈舟' },
      { id: 'e2', name: '老船工' },
    ],
    factions: [],
    items: [
      { id: 'i1', name: '船票', holder: 'e2' },
      { id: 'i2', name: '旧账', holder: 'e1' },
    ],
    registry: [
      { id: 'e1', name: '沈舟' },
      { id: 'e2', name: '老船工' },
    ],
  } as unknown as SnapshotPayload;
}

describe('按章裁剪快照', () => {
  it('只保留必须出场/视角/近期实体，及其持有的道具', () => {
    const result = selectSnapshotForChapter(snapshot(), {
      mustAppear: ['e1'],
      povEntityId: null,
      recentEntityIds: [],
    });
    expect(result.characters.map((item) => item.id)).toEqual(['e1']);
    expect(result.items.map((item) => item.id)).toEqual(['i2']);
    expect(result.registry.map((item) => item.id)).toEqual(['e1']);
  });

  it('第一章没有聚焦实体时至少给前 8 个角色', () => {
    const base = snapshot();
    const many = {
      ...base,
      characters: Array.from({ length: 12 }, (_, index) => ({
        id: `x${index}`,
        name: `角色${index}`,
      })),
    } as unknown as SnapshotPayload;
    const result = selectSnapshotForChapter(many, {
      mustAppear: [],
      povEntityId: null,
      recentEntityIds: [],
    });
    expect(result.characters).toHaveLength(8);
  });
});