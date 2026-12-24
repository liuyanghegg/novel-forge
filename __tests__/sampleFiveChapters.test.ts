import { describe, expect, it } from 'vitest';
import {
  chapterRevisions,
  chapters,
  entities,
  entityStates,
  factSnapshots,
  foreshadows,
  works,
  workStates,
} from '@/db/schema';
import { consistencyCheck } from '@/domain/services/consistency';
import { createTestDb } from './helpers/testDb';

/**
 * 目标 3 的可执行断言：抽样 5 章，检查称谓 / 时间线 / 伏笔 / 实体状态四项。
 */
describe('抽样 5 章一致性', () => {
  it('五章样本在四项检查上全部通过', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({
      id: 'w_sample',
      title: '抽样',
      protagonist: '沈舟',
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert(entities).values([
      { id: 'e_sz', workId: 'w_sample', kind: 'character', name: '沈舟', aliasesJson: '["阿舟"]' },
      { id: 'e_ll', workId: 'w_sample', kind: 'character', name: '柳婆婆', aliasesJson: '["柳婶"]' },
    ]);

    for (let idx = 1; idx <= 5; idx += 1) {
      const chapterId = `ch_${idx}`;
      const revisionId = `rev_${idx}`;
      await db.insert(chapters).values({
        id: chapterId,
        workId: 'w_sample',
        idx,
        status: 'canonical',
        canonicalRevisionId: revisionId,
        currentRevisionId: revisionId,
      });
      await db.insert(chapterRevisions).values({
        id: revisionId,
        chapterId,
        version: 1,
        content: `沈舟第${idx}次回到渡口。柳婆婆在茶棚里等他。`,
        contentHash: `h${idx}`,
        source: 'draft',
        createdAt: idx,
      });
      await db.insert(workStates).values({
        id: `ws_${idx}`,
        workId: 'w_sample',
        key: 'timeline',
        valueJson: JSON.stringify({ day: idx, slot: '夜' }),
        chapterIdx: idx,
        updatedAt: idx,
      });
      await db.insert(entityStates).values({
        id: `es_${idx}`,
        entityId: 'e_sz',
        dim: 'state',
        field: '处境',
        valueJson: JSON.stringify(`第${idx}章`),
        chapterIdx: idx,
        updatedAt: idx,
      });
    }

    // 伏笔：第 2 章埋，第 4 章收（成对）。
    await db.insert(foreshadows).values({
      id: 'fs_1',
      workId: 'w_sample',
      code: 'F_OLD_CASE',
      tier: 1,
      setupChapterIdx: 2,
      payoffChapterIdx: 4,
      status: 'payoff',
      note: '旧案线索',
    });

    await db.insert(factSnapshots).values({
      id: 'snap_5',
      workId: 'w_sample',
      asOfChapterIdx: 5,
      payloadJson: JSON.stringify({ characters: [{ id: 'e_sz' }, { id: 'e_ll' }] }),
      payloadHash: 'hhhh',
      createdAt: 5,
    });

    const issues = await consistencyCheck(db, 'w_sample');
    expect(issues).toEqual([]);
  });
});