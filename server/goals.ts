import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { and, eq, gt } from 'drizzle-orm';
import { chapterBlueprints, chapters } from '@/db/schema';
import type { Provider, ProviderConfig, FetchLike } from '@/agent/providers/types';
import { anthropicProvider } from '@/agent/providers/anthropic';
import { geminiProvider } from '@/agent/providers/gemini';
import { compatibleProvider, openAIProvider } from '@/agent/providers/openai';
import { extractJsonObject } from '@/domain/pipeline/spine';
import { openWorkDb, type PipelineDb } from './db';
import { DataStore } from './store';

/**
 * 蓝图目标重写：把「家庭遗憾线推进」这类抽象短目标，扩写成「谁在哪做什么、结果如何」。
 *
 * 背景（100 章实测）：114 章目标 <12 字，目标兑现率被拖到 40–65%。
 * 兑现率低的根因不是模型跑偏，而是目标本身不可判定——正文写对了也对不上关键词。
 *
 * 安全约束：
 *   - **只重写还没写正文的章**（status !== canonical && idx > 已落地最大章）；
 *     已落地章的正文已按旧目标写过，改目标会导致验收口径错位。
 *   - 分批调用（默认 20 章/批），每批要求输出 idx + 新目标，按 idx 精确回写。
 *
 *   node --import ./server/register.mjs dist-server/server/goals.js \
 *     --data-dir data/novel-100ch --work-id w_xxx [--apply] [--batch 20]
 */

export type GoalsArgs = {
  dataDir: string;
  workId: string;
  batch: number;
  apply: boolean;
  model: string;
  apiKey?: string;
  baseUrl?: string;
  protocol: 'compatible' | 'openai' | 'anthropic' | 'gemini';
};

const SYSTEM = `你是长篇网文的责编。给每个章节目标补写一句「可判定」的目标。
只输出 JSON：{ "goals": [ { "idx": 123, "goal": "……" } ] }
要求：
1. 每条 20–40 字，必须是「谁·在哪·做了什么·结果或变化」，能据此判断正文有没有写这件事；
2. 禁止抽象短语（如「推进某线」「家庭遗憾线推进」「能力代价具体化」）；
3. 与章节标题、相邻章节的目标保持因果衔接；
4. 不得引入新人物或新设定；只能使用给定的「主角姓名」与「已有实体清单」，禁止自造人名（这是硬约束：实测模型曾把主角写成另一个名字）。`;

function providerFor(protocol: GoalsArgs['protocol']): Provider {
  switch (protocol) {
    case 'anthropic':
      return anthropicProvider;
    case 'openai':
      return openAIProvider;
    case 'gemini':
      return geminiProvider;
    default:
      return compatibleProvider;
  }
}

export async function rewriteThinGoals(args: GoalsArgs) {
  const store = new DataStore(args.dataDir);
  let db: PipelineDb | null = null;
  try {
    const user = store.listUsers().find((item) =>
      existsSync(join(store.userRoot(item.id), 'works', args.workId, 'novel.db'))
    );
    if (!user) throw new Error(`找不到作品 ${args.workId} 所属账号`);
    db = openWorkDb({ path: join(store.userRoot(user.id), 'works', args.workId, 'novel.db') });

    const maxCanonical = db.sqlite
      .prepare("SELECT MAX(idx) AS idx FROM chapters WHERE work_id = ? AND status = 'canonical';")
      .get(args.workId) as { idx: number | null };
    const landedUpTo = maxCanonical.idx ?? 0;

    // 只取「未落地 + 目标过短」的章
    const rows = db.sqlite
      .prepare(
        `SELECT c.idx AS idx, c.title AS title, b.id AS bpId, b.goal AS goal
         FROM chapters c
         JOIN chapter_blueprints b ON b.chapter_id = c.id AND b.is_active = 1
         WHERE c.work_id = ? AND c.idx > ? AND c.status != 'canonical' AND LENGTH(TRIM(b.goal)) < 12
         ORDER BY c.idx;`
      )
      .all(args.workId, landedUpTo) as { idx: number; title: string; bpId: string; goal: string }[];

    console.log(`[goals] 已落地到第 ${landedUpTo} 章；待重写过短目标 ${rows.length} 章`);
    if (rows.length === 0) {
      db.close();
      return { rewritten: 0 };
    }
    if (!args.apply) {
      console.log('[goals] 预演模式（不加 --apply 不写库）。样例：');
      for (const row of rows.slice(0, 10)) console.log(`  第${row.idx}章「${row.title}」现目标：${row.goal}`);
      db.close();
      return { rewritten: 0, pending: rows.length };
    }
    if (!args.apiKey) throw new Error('需要 --api-key 或 MODEL_API_KEY');

    const provider = providerFor(args.protocol);
    const config: ProviderConfig = {
      apiKey: args.apiKey,
      baseUrl: args.baseUrl,
      fetchImpl: fetch as unknown as FetchLike,
    };

    // 主角名与已有实体：写进提示词，禁止模型自造人名
    const protagonist = (
      db.sqlite.prepare('SELECT protagonist AS p FROM works WHERE id = ?;').get(args.workId) as { p: string | null }
    ).p ?? '';
    const knownNames = (
      db.sqlite
        .prepare("SELECT name FROM entities WHERE work_id = ? ORDER BY first_chapter_idx LIMIT 40;")
        .all(args.workId) as { name: string }[]
    ).map((row) => row.name);

    let rewritten = 0;
    for (let start = 0; start < rows.length; start += args.batch) {
      const batch = rows.slice(start, start + args.batch);
      const list = batch
        .map((row, index) => `${index + 1}. idx=${row.idx} 标题「${row.title}」现目标：${row.goal}`)
        .join('\n');
      const userPrompt = [
        `主角姓名（必须原样使用）：${protagonist || '（未设置）'}`,
        `已有实体（只能用这些，不要造新人名）：${knownNames.join('、') || '（无）'}`,
        `共 ${batch.length} 章需要重写目标：`,
        list,
        '请为每一章给出一条 20–40 字、可判定的目标，输出 JSON。',
      ].join('\n');

      let text = '';
      for await (const event of provider.stream(
        {
          model: args.model,
          system: SYSTEM,
          messages: [{ role: 'user', content: userPrompt }],
          temperature: 0.5,
          maxTokens: 4096,
          timeoutMs: 180000,
        },
        config
      )) {
        if (event.type === 'text') text += event.delta;
        if (event.type === 'error') throw new Error(event.message);
      }

      const json = extractJsonObject(text) ?? {};
      const goals = Array.isArray(json.goals) ? json.goals : [];
      for (const item of goals) {
        const row = item as Record<string, unknown>;
        const idx = Number(row.idx ?? 0);
        const goal = String(row.goal ?? '').trim();
        const target = batch.find((entry) => entry.idx === idx);
        if (!target || goal.length < 12) continue;
        // 防幻觉：目标里出现的人名必须是主角或已登记实体
        const names = goal.match(/[\u4e00-\u9fa5]{2,4}(?=[在把将从与向对被])/g) ?? [];
        const unknown = names.filter(
          (name) => name !== protagonist && !knownNames.some((known) => known.startsWith(name.slice(0, 2)))
        );
        if (unknown.length > 0) {
          console.log(`  ! 第${idx}章目标含未登记人名 ${unknown.join('/')}，跳过`);
          continue;
        }
        await db.db
          .update(chapterBlueprints)
          .set({ goal })
          .where(eq(chapterBlueprints.id, target.bpId));
        rewritten += 1;
      }
      console.log(`[goals] 批 ${Math.floor(start / args.batch) + 1}：已重写 ${rewritten}/${rows.length}`);
    }

    console.log(`[goals] 完成：重写 ${rewritten} 章目标`);
    db.close();
    return { rewritten };
  } finally {
    store.close();
  }
}

function parseArgs(argv: string[]): GoalsArgs {
  const get = (name: string, fallback?: string): string | undefined => {
    const index = argv.indexOf(`--${name}`);
    return index >= 0 ? argv[index + 1] : fallback;
  };
  const workId = get('work-id');
  if (!workId) throw new Error('缺少 --work-id');
  const protocol = (get('protocol') ?? process.env.MODEL_PROTOCOL ?? 'compatible') as GoalsArgs['protocol'];
  return {
    dataDir: resolve(get('data-dir') ?? process.env.DATA_DIR ?? './data'),
    workId,
    batch: Number(get('batch') ?? 20),
    apply: argv.includes('--apply'),
    model: get('model') ?? process.env.MODEL_NAME ?? '',
    apiKey: get('api-key') ?? process.env.MODEL_API_KEY,
    baseUrl: get('base-url') ?? process.env.MODEL_BASE_URL,
    protocol,
  };
}

const isEntry = process.argv[1]?.endsWith('dist-server/server/goals.js');
if (isEntry) {
  try {
    void rewriteThinGoals(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(`[fatal] ${(error as Error).message}`);
    process.exit(1);
  }
}

export { and, gt, chapters };
