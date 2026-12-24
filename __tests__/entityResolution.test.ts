import { describe, expect, it } from 'vitest';
import { findExistingEntityMatch } from '@/domain/services/entityResolution';

describe('实体归并规则', () => {
  it('把「收发员」归到档案身份里已经写明收发员的既有角色', () => {
    const rows = [
      {
        id: 'ent_receiver',
        kind: 'character',
        name: '第三号获救者',
        aliasesJson: '[]',
        profileJson: JSON.stringify({ 身份: '旧船检办公楼物业收发员，管四层信箱钥匙二十来年' }),
      },
    ];
    expect(findExistingEntityMatch(rows, { kind: 'character', name: '收发员' })).toBe('ent_receiver');
  });

  it('把带编号的别称归到已有实体，不因 kind 不同另建重复档案', () => {
    const rows = [
      {
        id: 'ent_402',
        kind: 'location',
        name: '港区旧船检办公楼四层 402',
        aliasesJson: '["402"]',
        profileJson: '{}',
      },
    ];
    expect(findExistingEntityMatch(rows, { kind: 'item', name: '402 信箱' })).toBe('ent_402');
  });
});
