import { describe, expect, it } from 'vitest';
import { works } from '@/db/schema';
import { importReferenceSource, listReferenceSources } from '@/domain/references/analysis';
import {
  indexSemanticSource,
  searchSemanticChunks,
} from '@/domain/retrieval/semanticIndex';
import { createTestDb } from './helpers/testDb';

async function setup() {
  const { db } = await createTestDb();
  const now = Date.now();
  await db.insert(works).values({ id: 'w_ref', title: '参考测试', createdAt: now, updatedAt: now });
  return db;
}

describe('参考素材与语义检索', () => {
  it('语义检索按作用域与章节时点隔离', async () => {
    const db = await setup();
    await indexSemanticSource(db, {
      workId: 'w_ref',
      scope: 'story',
      sourceId: 'ch_1',
      sourceKind: 'chapter',
      chapterIdx: 1,
      text: '沈舟在渡口捡到一把生锈的钥匙，钥匙上刻着父亲的名字。',
      evidence: { chapterIdx: 1 },
    });
    await indexSemanticSource(db, {
      workId: 'w_ref',
      scope: 'story',
      sourceId: 'ch_80',
      sourceKind: 'chapter',
      chapterIdx: 80,
      text: '八十年后，钥匙打开仓库，露出沉船模型和一份旧航海图。',
      evidence: { chapterIdx: 80 },
    });
    await indexSemanticSource(db, {
      workId: 'w_ref',
      scope: 'reference',
      sourceId: 'ref_1',
      sourceKind: 'reference',
      text: '参考作品中钥匙总在雨夜出现。',
    });
    const hits = await searchSemanticChunks(db, {
      workId: 'w_ref',
      query: '父亲的钥匙',
      maxChapterIdx: 10,
      minScore: -1,
      embedding: { endpoint: 'http://127.0.0.1:1/v1', timeoutMs: 50 },
    });
    expect(hits.hits).toHaveLength(1);
    expect(hits.hits[0]?.sourceId).toBe('ch_1');
    expect(hits.degraded).toBe(true);
  });

  it('第三方素材只保留分析与短证据，不保留原文', async () => {
    const db = await setup();
    const text = '第一章 雨夜\n\n他把钥匙按进掌心，门后传来铁链拖地的声音。雨水顺着屋檐落下，街上已经没有人。\n\n第二章 旧船\n\n河面没有船，只有一盏熄掉的灯。他站在岸边，听见远处有人喊他的名字。';
    const result = await importReferenceSource(db, {
      workId: 'w_ref',
      title: '第三方样本',
      text,
      rights: 'third_party',
      format: 'txt',
      embedding: { endpoint: 'http://127.0.0.1:1/v1', timeoutMs: 50 },
    });
    expect(result.rawRetained).toBe(false);
    expect(result.insights).toBeGreaterThan(0);
    const list = await listReferenceSources(db, 'w_ref');
    expect(list[0]?.rawRetained).toBe(false);
    expect(list[0]?.insights.every((item) => item.evidenceQuote.length <= 160)).toBe(true);
    const refHits = await searchSemanticChunks(db, {
      workId: 'w_ref',
      scope: 'reference',
      query: '钥匙 铁链',
      minScore: -1,
      embedding: { endpoint: 'http://127.0.0.1:1/v1', timeoutMs: 50 },
    });
    expect(refHits.hits).toHaveLength(1);
    expect(refHits.hits[0]?.sourceKind).toBe('insight');
  });
});
