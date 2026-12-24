import { and, eq } from 'drizzle-orm';
import { it } from 'vitest';
import { compatibleProvider } from '@/agent/providers/openai';
import type { FetchLike } from '@/agent/providers/types';
import { registerCoreTools } from '@/agent/tools/defs';
import { chapterBlueprints, chapterRevisions, chapters, entities, entityStates, works } from '@/db/schema';
import { processQueue } from '@/domain/gates/qaQueue';
import { runChapterPipeline } from '@/domain/pipeline/chapterPipeline';
import { rebuildSnapshots } from '@/domain/services/rebuild';
import { loadLatestSnapshot } from '@/domain/services/snapshot';
import { RULEBOOK } from '@/domain/rules/rulebook';
import { createTestDb } from './helpers/testDb';

/**
 * 真实模型“改设定后重写受影响章节”：默认跳过。
 */
const API_KEY = process.env.LIVE_MODEL_KEY;
const BASE_URL = process.env.LIVE_MODEL_BASE;
const MODEL = process.env.LIVE_MODEL_NAME ?? 'DeepSeek-V4.1-Flash-1017';
const enabled = Boolean(API_KEY && BASE_URL);
const suite = enabled ? it : it.skip;

suite(
  '改设定后重写受影响章节',
  async () => {
    registerCoreTools();
    const { db } = await createTestDb();

    await db.insert(works).values({
      id: 'w_impact',
      title: '渡口纪事',
      hardRulesJson: JSON.stringify(['没有修真元素']),
      targetWordsPerChapter: 800,
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert(entities).values({
      id: 'ent_zhang',
      workId: 'w_impact',
      kind: 'character',
      name: '张三',
      aliasesJson: '["三哥"]',
      isCanonical: 1,
    });
    await db.insert(chapters).values([
      { id: 'ch_1', workId: 'w_impact', idx: 1, title: '第1章', status: 'canonical' },
      { id: 'ch_2', workId: 'w_impact', idx: 2, title: '第2章', status: 'canonical' },
    ]);
    await db.insert(chapterBlueprints).values([
      {
        id: 'bp_1',
        chapterId: 'ch_1',
        version: 1,
        goal: '张三在渡口落脚',
        sceneBeatsJson: '[]',
        mustAppearJson: '["ent_zhang"]',
        targetWords: 800,
        createdAt: 1,
        isActive: 1,
      },
      {
        id: 'bp_2',
        chapterId: 'ch_2',
        version: 1,
        goal: '张三接下摆渡的活',
        sceneBeatsJson: '[]',
        mustAppearJson: '["ent_zhang"]',
        targetWords: 800,
        createdAt: 1,
        isActive: 1,
      },
    ]);
    await db.insert(chapterRevisions).values([
      {
        id: 'rev_1',
        chapterId: 'ch_1',
        version: 1,
        content: '张三蹲在渡口石阶上，替人写家书换两文钱。',
        contentHash: 'h1',
        source: 'writer',
        createdAt: 1,
      },
    ]);
    await db.update(chapters).set({ canonicalRevisionId: 'rev_1' }).where(eq(chapters.id, 'ch_1'));

    // 模拟对话改稿结果：处境界从“替人写信”改成“摆渡为生”。
    await db.insert(entityStates).values({
      id: 'st_1',
      entityId: 'ent_zhang',
      dim: 'state',
      field: '处境',
      valueJson: JSON.stringify('在渡口摆渡为生'),
      chapterIdx: 1,
      updatedAt: 2,
    });

    const outcome = await runChapterPipeline({
      db,
      workId: 'w_impact',
      chapterId: 'ch_2',
      provider: compatibleProvider,
      providerConfig: {
        apiKey: API_KEY as string,
        baseUrl: BASE_URL,
        fetchImpl: fetch as unknown as FetchLike,
      },
      model: MODEL,
      contextWindow: 32_768,
      maxOutputTokens: 4_096,
      ask: async () => true,
      maxAttempts: 2,
      deferHeavy: true,
      bannedWords: [...RULEBOOK.banned_words],
    });

    if (outcome.status === 'pending_qa') {
      await processQueue(db, { workId: 'w_impact', rulebook: RULEBOOK, limit: 1 });
    }
    await rebuildSnapshots(db, 'w_impact');

    const chapter = (
      await db.select().from(chapters).where(and(eq(chapters.workId, 'w_impact'), eq(chapters.idx, 2)))
    )[0];
    const snapshot = await loadLatestSnapshot(db, 'w_impact');
    const revision = chapter?.canonicalRevisionId
      ? (
          await db
            .select({ content: chapterRevisions.content })
            .from(chapterRevisions)
            .where(eq(chapterRevisions.id, chapter.canonicalRevisionId))
            .limit(1)
        )[0]
      : null;

    console.log(
      'LIVE_REWRITE_RESULT ' +
        JSON.stringify(
          {
            model: MODEL,
            outcome: outcome.status,
            words: 'words' in outcome ? outcome.words : null,
            chapterStatus: chapter?.status ?? null,
            snapshotAsOf: snapshot.asOf,
            entityInSnapshot: snapshot.payload.characters.find((item) => item.id === 'ent_zhang')?.state,
            bodyPreview: revision?.content.slice(0, 80) ?? null,
          },
          null,
          2
        )
    );
  },
  900_000
);