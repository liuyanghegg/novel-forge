import { eq } from 'drizzle-orm';
import { it } from 'vitest';
import { compatibleProvider } from '@/agent/providers/openai';
import type { FetchLike } from '@/agent/providers/types';
import { runTurn } from '@/agent/runtime/turnLoop';
import { registerCoreTools } from '@/agent/tools/defs';
import { listVisibleToolSpecs } from '@/agent/tools/permissionGateway';
import { chapters, works } from '@/db/schema';
import { loadPrompt } from '@/domain/prompts/loader';
import { createTestDb } from './helpers/testDb';

/**
 * 真实模型对话改作品设定：默认跳过。
 * LIVE_MODEL_KEY=... LIVE_MODEL_BASE=... npx vitest run __tests__/liveAssistantSetting.test.ts
 */
const API_KEY = process.env.LIVE_MODEL_KEY;
const BASE_URL = process.env.LIVE_MODEL_BASE;
const MODEL = process.env.LIVE_MODEL_NAME ?? 'DeepSeek-V4.1-Flash-1017';
const enabled = Boolean(API_KEY && BASE_URL);

const suite = enabled ? it : it.skip;

suite(
  '真实模型改作品设定',
  async () => {
    registerCoreTools();
    const { db } = await createTestDb();

    await db.insert(works).values({
      id: 'w_set',
      title: '夜渡',
      genre: '悬疑',
      premise: '渡口少年替亡父摆渡。',
      protagonist: '张三',
      narrativePerson: 'third',
      narrativeVoice: 'limited',
      hardRulesJson: JSON.stringify(['没有修真元素']),
      targetWordsPerChapter: 800,
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert(chapters).values({
      id: 'ch_1',
      workId: 'w_set',
      idx: 1,
      title: '第1章',
      status: 'canonical',
    });

    const prompt = await loadPrompt(db, 'assistant');
    const tools = await listVisibleToolSpecs(db, 'assistant');
    const system = [
      prompt.content,
      '',
      '# CONTEXT',
      'work_id: w_set',
      '书名: 夜渡',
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
            content: '主角改名成李四，人称改成第一人称；硬规则保留原样，不要动其他字段。',
          },
        ],
        tools,
        temperature: 0.2,
        maxTokens: 1024,
      },
      ctx: { db, workId: 'w_set', chapterId: 'ch_1', role: 'assistant', now: Date.now },
      ask: async () => true,
      maxRounds: 6,
    });

    const rows = await db.select().from(works).where(eq(works.id, 'w_set')).limit(1);
    const work = rows[0];

    console.log(
      'LIVE_ASSISTANT_SETTING_RESULT ' +
        JSON.stringify(
          {
            model: MODEL,
            toolCalls: turn.toolTrace.map((call) => ({ name: call.name, ok: call.ok, error: call.error })),
            reply: turn.text.trim().slice(0, 200),
            protagonist: work?.protagonist,
            narrativePerson: work?.narrativePerson,
            premise: work?.premise,
            hardRules: work?.hardRulesJson,
          },
          null,
          2
        )
    );
  },
  600_000
);