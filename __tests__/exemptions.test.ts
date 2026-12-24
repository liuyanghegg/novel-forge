import { describe, expect, it } from 'vitest';
import { exemptions, works } from '@/db/schema';
import {
  filterExempted,
  findingSignature,
  isExemptable,
} from '@/domain/services/exemptions';
import { createTestDb } from './helpers/testDb';

describe('豁免规则', () => {
  it('只允许业务规则豁免，协议类不可豁免', () => {
    expect(isExemptable('G006')).toBe(true);
    expect(isExemptable('H005')).toBe(true);
    expect(isExemptable('G003')).toBe(false);
    expect(isExemptable('G001')).toBe(false);
  });

  it('签名只由 code+field 决定，跨章稳定', () => {
    expect(findingSignature({ code: 'G006', field: 'content' })).toBe(
      findingSignature({ code: 'G006', field: 'content' })
    );
    expect(findingSignature({ code: 'G006', field: 'content' })).not.toBe(
      findingSignature({ code: 'G006', field: 'other' })
    );
  });

  it('命中豁免的失败被过滤，未豁免的保留', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_ex', title: '豁免', createdAt: 1, updatedAt: 1 });
    await db.insert(exemptions).values({
      id: 'ex1',
      workId: 'w_ex',
      signature: findingSignature({ code: 'G006', field: 'content' }),
      code: 'G006',
      field: 'content',
      reason: '作者刻意压缩篇幅',
      createdAt: 1,
    });

    const result = await filterExempted(db, {
      workId: 'w_ex',
      chapterIdx: 1,
      failures: [
        { code: 'G006', message: '字数超出', field: 'content' } as never,
        { code: 'H002', message: '实体过多', field: 'entities' } as never,
      ],
    });

    expect(result.exempted).toHaveLength(1);
    expect(result.exempted[0].code).toBe('G006');
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0].code).toBe('H002');
  });
});