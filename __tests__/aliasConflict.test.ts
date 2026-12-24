import { describe, expect, it } from 'vitest';
import { entities, works } from '@/db/schema';
import { consistencyCheck } from '@/domain/services/consistency';
import { createTestDb } from './helpers/testDb';

describe('N001 别名冲突', () => {
  it('别名与他人正式名相同时给 warning', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_alias', title: '别名', createdAt: 1, updatedAt: 1 });
    await db.insert(entities).values([
      { id: 'e1', workId: 'w_alias', kind: 'character', name: '沈舟', aliasesJson: '["渡口沈"]' },
      { id: 'e2', workId: 'w_alias', kind: 'character', name: '渡口沈', aliasesJson: null },
    ]);

    const issues = await consistencyCheck(db, 'w_alias');
    const aliasIssues = issues.filter((item) => item.message.includes('别名'));
    expect(aliasIssues).toHaveLength(1);
    expect(aliasIssues[0].severity).toBe('warning');
    expect(aliasIssues[0].message).toContain('沈舟');
  });

  it('别名不冲突时不报', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_alias_ok', title: '别名', createdAt: 1, updatedAt: 1 });
    await db.insert(entities).values([
      { id: 'e1', workId: 'w_alias_ok', kind: 'character', name: '沈舟', aliasesJson: '["阿舟"]' },
      { id: 'e2', workId: 'w_alias_ok', kind: 'character', name: '柳婆婆', aliasesJson: '["柳婶"]' },
    ]);

    const issues = await consistencyCheck(db, 'w_alias_ok');
    expect(issues.filter((item) => item.message.includes('别名'))).toHaveLength(0);
  });
});