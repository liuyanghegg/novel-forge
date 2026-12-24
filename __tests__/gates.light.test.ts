import { describe, expect, it } from 'vitest';
import {
  CHANGES_DELIMITER,
  countBannedWords,
  countWords,
  runLightGate,
  type ReferenceLookup,
} from '../src/domain/gates/light';
import type { Changes } from '../src/domain/protocol/changes';

const body =
  '张三踏进渡口，雨还没停。他摸了摸袖中的玉佩，裂纹比昨日更长。'.repeat(20);

const baseChanges: Changes = {
  chapter_id: 'ch_0012',
  fact_updates: [
    { entity_id: 'ent_zhang', dim: 'state', field: 'realm', value: '筑基后期', reason: '服丹' },
  ],
  foreshadow_actions: [{ code: 'fs_jade', action: 'payoff' }],
  new_entities: [],
  conflict_updates: [],
  time_advance: {},
};

function raw(changes: Changes = baseChanges, content = body): string {
  return `${content}\n${CHANGES_DELIMITER}\n${JSON.stringify(changes)}`;
}

const completeLookup: ReferenceLookup = {
  entityExists: async (id) => id === 'ent_zhang' || id === 'ent_cf1',
  foreshadowExists: async (code) => code === 'fs_jade',
};

function lookupOf(entities: string[], foreshadows: string[]): ReferenceLookup {
  return {
    entityExists: async (id) => entities.includes(id),
    foreshadowExists: async (code) => foreshadows.includes(code),
  };
}

describe('runLightGate', () => {
  it('全部通过', async () => {
    const result = await runLightGate({
      raw: raw(),
      chapterId: 'ch_0012',
      lookup: completeLookup,
      targetWords: countWords(body),
    });
    expect(result.passed).toBe(true);
    expect(result.failures).toHaveLength(0);
    expect(result.changes?.chapter_id).toBe('ch_0012');
  });

  it('G005：fact_updates 引用不存在的实体', async () => {
    const result = await runLightGate({
      raw: raw(),
      chapterId: 'ch_0012',
      lookup: lookupOf([], ['fs_jade']),
    });
    expect(result.passed).toBe(false);
    expect(result.failures[0].code).toBe('G005');
    expect(result.failures[0].message).toContain('ent_zhang');
  });

  it('G005：conflict_updates 引用不存在的实体', async () => {
    const changes: Changes = {
      ...baseChanges,
      foreshadow_actions: [],
      conflict_updates: [{ conflict_id: 'ent_cf9', status: '升级', event: '封山' }],
    };
    const result = await runLightGate({
      raw: raw(changes),
      chapterId: 'ch_0012',
      lookup: lookupOf(['ent_zhang'], []),
    });
    expect(result.passed).toBe(false);
    expect(result.failures.some((f) => f.code === 'G005' && f.field === 'conflict_updates')).toBe(
      true
    );
  });

  it('G005：payoff 引用不存在的伏笔', async () => {
    const result = await runLightGate({
      raw: raw(),
      chapterId: 'ch_0012',
      lookup: lookupOf(['ent_zhang'], []),
    });
    expect(result.passed).toBe(false);
    expect(result.failures.some((f) => f.field === 'foreshadow_actions')).toBe(true);
  });

  it('setup 不要求伏笔已存在', async () => {
    const changes: Changes = {
      ...baseChanges,
      foreshadow_actions: [{ code: 'fs_new', action: 'setup', tier: 1 }],
    };
    const result = await runLightGate({
      raw: raw(changes),
      chapterId: 'ch_0012',
      lookup: lookupOf(['ent_zhang'], []),
    });
    expect(result.passed).toBe(true);
  });

  it('G006：字数越界', async () => {
    const result = await runLightGate({
      raw: raw(),
      chapterId: 'ch_0012',
      lookup: completeLookup,
      targetWords: countWords(body) * 2,
    });
    expect(result.passed).toBe(false);
    expect(result.failures[0].code).toBe('G006');
  });

  it('G003：temp_id 重复', async () => {
    const changes: Changes = {
      ...baseChanges,
      new_entities: [
        { temp_id: 'tmp_a', kind: 'character', name: '灰袍老者' },
        { temp_id: 'tmp_a', kind: 'character', name: '青衣少年' },
      ],
    };
    const result = await runLightGate({
      raw: raw(changes),
      chapterId: 'ch_0012',
      lookup: completeLookup,
    });
    expect(result.passed).toBe(false);
    expect(result.failures[0].code).toBe('G003');
  });

  it('G007：禁用词只统计不拦截', async () => {
    const text = '他缓缓抬头，眼中闪过一丝寒意。'.repeat(5);
    const result = await runLightGate({
      raw: raw(baseChanges, text),
      chapterId: 'ch_0012',
      lookup: completeLookup,
      bannedWords: ['缓缓', '眼中闪过一丝'],
    });
    expect(result.passed).toBe(true);
    expect(result.metrics.bannedHits).toBe(10);
    expect(result.metrics.bannedSample[0]).toContain('缓缓');
  });
});

describe('countWords', () => {
  it('统计中文字符与英文单词', () => {
    expect(countWords('张三 abc 李四')).toBe(5);
  });
});

describe('countBannedWords', () => {
  it('重叠词各自计数', () => {
    const stats = countBannedWords('缓缓缓缓', ['缓缓']);
    expect(stats.total).toBe(2);
  });
});