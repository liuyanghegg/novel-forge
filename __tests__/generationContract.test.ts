import { describe, expect, it } from 'vitest';
import type { Changes } from '@/domain/protocol/changes';
import {
  formatGenerationContract,
  type GenerationContract,
  validateGenerationDraft,
} from '@/domain/pipeline/generationContract';
import { RULEBOOK } from '@/domain/rules/rulebook';

const contract: GenerationContract = {
  workId: 'w_1',
  workTitle: '雾港',
  chapterId: 'ch_1',
  chapterIdx: 1,
  chapterTitle: '渡口',
  goal: '沈舟在渡口找到第一份证词',
  targetWords: 120,
  minWords: 80,
  maxWords: 160,
  povEntityId: 'ent_shen',
  protagonistName: '沈舟',
  mustAppear: [
    {
      id: 'ent_shen',
      kind: 'character',
      name: '沈舟',
      aliases: [],
      status: 'active',
      profile: {},
    },
  ],
  entities: [
    {
      id: 'ent_shen',
      kind: 'character',
      name: '沈舟',
      aliases: [],
      status: 'active',
      profile: {},
    },
    {
      id: 'ent_old',
      kind: 'character',
      name: '旧船工',
      aliases: [],
      status: 'active',
      profile: {},
    },
  ],
  foreshadows: [
    { code: 'FS-001', tier: 1, status: 'open', age: 3, note: '渡船底的铁链' },
  ],
  timelineDay: 2,
  newEntityLimit: 5,
  forbidden: [],
  sceneBeats: [
    { idx: 1, beat: '沈舟到渡口', wordBudget: 60 },
    { idx: 2, beat: '旧船工给出证词', wordBudget: 60 },
  ],
  hardRules: [],
};

function changes(patch: Partial<Changes> = {}): Changes {
  return {
    chapter_id: 'ch_1',
    fact_updates: [],
    foreshadow_actions: [],
    new_entities: [],
    conflict_updates: [],
    time_advance: { day: 2 },
    ...patch,
  };
}

const CLEAN =
  '沈舟在渡口停下，雨水顺着屋檐落到石阶上。他问旧船工昨夜谁出过船。旧船工没有抬头，只说雾太大，看不清人脸。沈舟把船票放到桌上，旧船工的手指停了一下。船票边角有盐渍，像在水里泡过。沈舟把票翻面，背面写着一个旧编号。';

describe('生成契约', () => {
  it('把实体、字数、时间线和伏笔 code 渲染成写手可执行清单', () => {
    const text = formatGenerationContract(contract);
    expect(text).toContain('ent_shen｜character｜沈舟');
    expect(text).toContain('80–160');
    expect(text).toContain('第 2 天');
    expect(text).toContain('FS-001');
  });

  it('提交前校验直接指出未登记实体、时间线倒退和字数越界', () => {
    const check = validateGenerationDraft({
      contract,
      content: '太短。',
      changes: changes({
        fact_updates: [
          { entity_id: 'ent_missing', dim: 'state', field: '位置', value: '渡口', reason: '到场' },
        ],
        time_advance: { day: 1 },
      }),
      rulebook: RULEBOOK,
    });
    expect(check.passed).toBe(false);
    expect(check.issues.map((item) => item.code)).toContain('G005');
    expect(check.issues.map((item) => item.code)).toContain('H005');
    expect(check.issues.map((item) => item.code)).toContain('G006');
    expect(check.hints.length).toBeGreaterThan(0);
  });

  it('干净正文与已登记实体通过生成契约', () => {
    const check = validateGenerationDraft({
      contract,
      content: CLEAN,
      changes: changes({
        fact_updates: [
          {
            entity_id: 'ent_shen',
            dim: 'state',
            field: '线索',
            value: '拿到旧船工证词',
            reason: '正文中旧船工给出证词',
          },
        ],
        foreshadow_actions: [{ code: 'FS-001', action: 'payoff', note: '铁链被提起' }],
      }),
      rulebook: RULEBOOK,
    });
    expect(check.passed).toBe(true);
    expect(check.issues).toHaveLength(0);
  });

  it('相邻章同形文本在提交前触发重复率校验', () => {
    const check = validateGenerationDraft({
      contract,
      content: CLEAN,
      changes: changes(),
      previousContent: CLEAN,
      rulebook: RULEBOOK,
    });
    expect(check.passed).toBe(false);
    expect(check.issues.map((item) => item.code)).toContain('X001');
  });

  it('新实体与既有别称重复时要求直接引用已有 ID', () => {
    const check = validateGenerationDraft({
      contract,
      content: CLEAN,
      changes: changes({
        new_entities: [
          {
            temp_id: 'tmp_old',
            kind: 'character',
            name: '旧船工',
            profile: { appearance: '背驼' },
          },
        ],
      }),
      rulebook: RULEBOOK,
    });
    expect(check.passed).toBe(false);
    expect(check.issues.map((item) => item.code)).toContain('ENTITY_REUSE');
  });
});
