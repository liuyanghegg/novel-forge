import { and, eq } from 'drizzle-orm';
import { it } from 'vitest';
import { compatibleProvider } from '@/agent/providers/openai';
import type { FetchLike } from '@/agent/providers/types';
import { runTurn } from '@/agent/runtime/turnLoop';
import { registerCoreTools } from '@/agent/tools/defs';
import { listVisibleToolSpecs } from '@/agent/tools/permissionGateway';
import { chapterRevisions, chapters, entities, entityStates, works } from '@/db/schema';
import { analyzeImpact, describeImpact } from '@/domain/services/impact';
import { loadPrompt } from '@/domain/prompts/loader';
import { createTestDb } from './helpers/testDb';

/**
 * 真实模型对话改稿：默认跳过。
 * LIVE_MODEL_KEY=... LIVE_MODEL_BASE=... npm run test:live-assistant
 */
const API_KEY = process.env.LIVE_MODEL_KEY;
const BASE_URL = process.env.LIVE_MODEL_BASE;
const MODEL = process.env.LIVE_MODEL_NAME ?? 'DeepSeek-V4.1-Flash-1017';
const enabled = Boolean(API_KEY && BASE_URL);

const suite = enabled ? it : it.skip;

suite(
  '真实模型对话改稿',
  async () => {
    registerCoreTools();
    const { db } = await createTestDb();

    await db.insert(works).values({
      id: 'w_chat',
      title: '渡口纪事',
      premise: '落第书生在渡口讨生活。',
      hardRulesJson: JSON.stringify(['没有修真元素']),
      targetWordsPerChapter: 800,
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert(entities).values({
      id: 'ent_zhang',
      workId: 'w_chat',
      kind: 'character',
      name: '张三',
      aliasesJson: '["三哥"]',
      profileJson: JSON.stringify({ 身份: '落第书生', 处境: '在渡口替人写信' }),
      isCanonical: 1,
    });
    await db.insert(chapters).values([
      { id: 'ch_1', workId: 'w_chat', idx: 1, title: '第1章', status: 'canonical' },
      { id: 'ch_2', workId: 'w_chat', idx: 2, title: '第2章', status: 'canonical' },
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
      {
        id: 'rev_2',
        chapterId: 'ch_2',
        version: 1,
        content: '三哥把写好的契据递给船夫，收了三枚铜钱。',
        contentHash: 'h2',
        source: 'writer',
        createdAt: 2,
      },
    ]);
    await db.update(chapters).set({ canonicalRevisionId: 'rev_1' }).where(eq(chapters.id, 'ch_1'));
    await db.update(chapters).set({ canonicalRevisionId: 'rev_2' }).where(eq(chapters.id, 'ch_2'));

    const prompt = await loadPrompt(db, 'assistant');
    const tools = await listVisibleToolSpecs(db, 'assistant');
    const system = [
      prompt.content,
      '',
      '# CONTEXT',
      'work_id: w_chat',
      '书名: 渡口纪事',
      'chapter_id: ch_1',
      '第1章（canonical）',
      '用户会用自然语言让你查看或修改作品数据，请先读后写。',
    ].join('\n');

    const turn = await runTurn({
      provider: compatibleProvider,
      config: { apiKey: API_KEY as string, baseUrl: BASE_URL, fetchImpl: fetch as unknown as FetchLike },
      request: {
        model: MODEL,
        system,
        messages: [
          {
            role: 'user',
            content: '把张三的处境改成“在渡口摆渡为生”，理由写“用户要求调整人物当前处境”。',
          },
        ],
        tools,
        temperature: 0.2,
        maxTokens: 1024,
      },
      ctx: { db, workId: 'w_chat', chapterId: 'ch_1', role: 'assistant', now: Date.now },
      ask: async () => true,
      maxRounds: 6,
    });

    const states = await db
      .select()
      .from(entityStates)
      .where(and(eq(entityStates.entityId, 'ent_zhang'), eq(entityStates.field, '处境')));

    const impact = await analyzeImpact(db, 'w_chat', {
      entityIds: ['ent_zhang'],
      stateChangedAtChapterIdx: 1,
    });

    console.log(
      'LIVE_ASSISTANT_RESULT ' +
        JSON.stringify(
          {
            model: MODEL,
            toolCalls: turn.toolTrace.map((call) => ({ name: call.name, ok: call.ok, error: call.error })),
            reply: turn.text.trim().slice(0, 200),
            written: states.map((row) => row.valueJson),
            impact: impact.map((finding) => describeImpact(finding)),
          },
          null,
          2
        )
    );
  },
  600_000
);