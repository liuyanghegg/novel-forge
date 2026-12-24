import { describe, expect, it } from 'vitest';
import { works } from '@/db/schema';
import { openWorkDb } from '../server/db';

describe('服务端 SQLite 事务', () => {
  it('事务内抛错时写入全部回滚', async () => {
    const pipeline = openWorkDb({ path: ':memory:' });
    try {
      await expect(
        pipeline.db.transaction(async (tx) => {
          await tx.insert(works).values({
            id: 'w_rollback',
            title: '不应保留',
            createdAt: 1,
            updatedAt: 1,
          });
          throw new Error('rollback');
        })
      ).rejects.toThrow('rollback');
      const rows = await pipeline.db.select().from(works);
      expect(rows).toHaveLength(0);
    } finally {
      pipeline.close();
    }
  });
});
