import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { eq } from 'drizzle-orm';
import { foreshadows, works } from '@/db/schema';
import {
  batchResolveForeshadows,
  rankDueForeshadows,
  summarizeForeshadowHealth,
} from '@/domain/services/foreshadowLedger';
import { rebuildSnapshots } from '@/domain/services/rebuild';
import { openWorkDb, type PipelineDb } from './db';
import { DataStore } from './store';

/**
 * 伏笔清理：把「埋了 150 条、一条没收」的历史债收敛到可管理规模。
 *
 * 策略（不交给模型，纯规则，可复现）：
 *   - 保留：最近 30 章内埋设的（还没到该收的时候）
 *   - 保留：tier 1（主线伏笔，必须由正文自然回收）
 *   - 回收：埋设 30–50 章、tier 2、且备注里含「已兑现」类词的（可在下一章一笔带过）
 *   - 放弃：埋设超过 50 章、tier 3、且从未在后续正文被提及的（读者早已遗忘）
 *
 * 注意：这是**清理历史债**的一次性工具；正常写作应靠上下文待收段 + 提示词约束自然回收。
 *
 *   node --import ./server/register.mjs dist-server/server/foreshadows.js \
 *     --data-dir data/novel-100ch --work-id w_xxx [--apply] [--keep-recent 30]
 */

export type ForeshadowArgs = {
  dataDir: string;
  workId: string;
  keepRecent: number;
  dropAfter: number;
  apply: boolean;
};

type Plan = {
  keep: { code: string; setup: number; tier: number | null; reason: string }[];
  payoff: { code: string; setup: number; tier: number | null }[];
  drop: { code: string; setup: number; tier: number | null; reason: string }[];
};

const PAYOFF_HINTS = /已兑现|已应验|已经应验|已经发生|已回收|已揭晓|已在.*出现|成了事实/;

export async function cleanForeshadows(args: ForeshadowArgs) {
  const store = new DataStore(args.dataDir);
  let db: PipelineDb | null = null;
  try {
    const user = store.listUsers().find((item) =>
      existsSync(join(store.userRoot(item.id), 'works', args.workId, 'novel.db'))
    );
    if (!user) throw new Error(`找不到作品 ${args.workId} 所属账号`);
    db = openWorkDb({ path: join(store.userRoot(user.id), 'works', args.workId, 'novel.db') });

    const workRows = await db.db.select().from(works).where(eq(works.id, args.workId)).limit(1);
    if (!workRows[0]) throw new Error('作品不存在');
    const content = JSON.stringify(workRows[0]);

    // 当前写到第几章：取最后 canonical 章
    const maxIdxRow = db.sqlite
      .prepare("SELECT MAX(idx) AS idx FROM chapters WHERE work_id = ? AND status = 'canonical';")
      .get(args.workId) as { idx: number | null };
    const chapterIdx = maxIdxRow.idx ?? 0;

    const rows = await db.db.select().from(foreshadows).where(eq(foreshadows.workId, args.workId));
    // 全书正文拼起来，用于判断「这条伏笔后来有没有被提到」
    const revs = db.sqlite
      .prepare(
        `SELECT r.content AS content FROM chapter_revisions r
         JOIN chapters c ON c.canonical_revision_id = r.id
         WHERE c.work_id = ? AND c.status = 'canonical';`
      )
      .all(args.workId) as { content: string }[];
    const fullText = revs.map((row) => row.content).join('\n');

    const health = summarizeForeshadowHealth(rows, chapterIdx);
    console.log(
      `[foreshadow] 第 ${chapterIdx} 章：共 ${health.total} 条，未收 ${health.pending}，已收 ${health.paid}，` +
        `逾期 ${health.overdue}，最老 ${health.oldestPendingAge} 章，近 20 章新埋 ${health.recentSetups}`
    );
    void content;

    const plan: Plan = { keep: [], payoff: [], drop: [] };
    for (const row of rows) {
      if (row.status === 'paid' || row.status === 'dropped') continue;
      const setup = row.setupChapterIdx ?? 0;
      const age = chapterIdx - setup;
      const tier = row.tier ?? 2;
      const note = row.note ?? '';
      // 备注里去掉 code 前缀后再查正文，避免误判
      const mentionedLater = note.length >= 4 && fullText.includes(note.slice(0, 6));

      if (age <= args.keepRecent) {
        plan.keep.push({ code: row.code, setup, tier, reason: `近 ${args.keepRecent} 章内，待自然回收` });
        continue;
      }
      if (tier === 1) {
        plan.keep.push({ code: row.code, setup, tier, reason: 'Tier 1 主线，留给正文回收' });
        continue;
      }
      if (age >= args.dropAfter && !mentionedLater) {
        plan.drop.push({ code: row.code, setup, tier, reason: `埋 ${age} 章且正文未再提及` });
        continue;
      }
      if (PAYOFF_HINTS.test(note)) {
        plan.payoff.push({ code: row.code, setup, tier });
        continue;
      }
      plan.keep.push({ code: row.code, setup, tier, reason: `埋 ${age} 章，仍可能在用` });
    }

    const due = rankDueForeshadows(rows, { chapterIdx, limit: 10 });
    console.log(
      `[foreshadow] 清理计划：保留 ${plan.keep.length} / 标记已收 ${plan.payoff.length} / 放弃 ${plan.drop.length}`
    );
    console.log(`[foreshadow] 最该先收的 ${due.length} 条：`);
    for (const row of due) {
      console.log(`  - ${row.code}（埋 ${chapterIdx - (row.setupChapterIdx ?? 0)} 章，Tier ${row.tier}）${row.note ?? ''}`);
    }

    if (args.apply) {
      const paid = await batchResolveForeshadows(db.db, {
        workId: args.workId,
        codes: plan.payoff.map((item) => item.code),
        action: 'payoff',
        chapterIdx,
      });
      const dropped = await batchResolveForeshadows(db.db, {
        workId: args.workId,
        codes: plan.drop.map((item) => item.code),
        action: 'drop',
        chapterIdx,
      });
      const rebuilt = await rebuildSnapshots(db.db, args.workId);
      const after = summarizeForeshadowHealth(
        await db.db.select().from(foreshadows).where(eq(foreshadows.workId, args.workId)),
        chapterIdx
      );
      console.log(
        `[foreshadow] 已应用：收 ${paid.updated} / 弃 ${dropped.updated}；` +
          `重建快照 ${rebuilt.rebuilt.length} 个；剩余未收 ${after.pending}（逾期 ${after.overdue}）`
      );
    } else {
      console.log('[foreshadow] 这是预演，加 --apply 才会写库');
    }

    return { health, plan };
  } finally {
    db?.close();
    store.close();
  }
}

function parseArgs(argv: string[]): ForeshadowArgs {
  const get = (name: string, fallback?: string): string | undefined => {
    const index = argv.indexOf(`--${name}`);
    return index >= 0 ? argv[index + 1] : fallback;
  };
  const workId = get('work-id');
  if (!workId) throw new Error('缺少 --work-id');
  return {
    dataDir: resolve(get('data-dir') ?? process.env.DATA_DIR ?? './data'),
    workId,
    keepRecent: Number(get('keep-recent') ?? 30),
    dropAfter: Number(get('drop-after') ?? 50),
    apply: argv.includes('--apply'),
  };
}

const isEntry = process.argv[1]?.endsWith('dist-server/server/foreshadows.js');
if (isEntry) {
  try {
    void cleanForeshadows(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(`[fatal] ${(error as Error).message}`);
    process.exit(1);
  }
}