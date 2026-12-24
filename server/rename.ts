import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { eq } from 'drizzle-orm';
import { chapterRevisions, entities, works } from '@/db/schema';
import { rebuildSnapshots } from '@/domain/services/rebuild';
import { openWorkDb, type PipelineDb } from './db';
import { DataStore } from './store';

/**
 * 全书改名工具：把某个实体名在所有正文、别名、快照里统一替换，并重建快照。
 *
 * 场景：长篇写到中段，发现主角在不同章被写成两个名字（蓝图「陈默」/ 正文「林一舟」），
 * 实体表里出现两个主角，后续章节引用混乱。
 *
 * 为什么不能只 UPDATE entities 表：
 * 快照是**物化**产物，`fact_snapshots` 里存的是当时投影的 JSON；改实体表不会改历史快照，
 * 模型下一章还会从旧快照里读到旧名字与旧 id。所以必须：
 *   1. 替换正文（chapter_revisions）
 *   2. 合并/改名实体（entities + entity_states）
 *   3. **重建快照**（rebuildSnapshots）——这一步是关键
 *
 *   node --import ./server/register.mjs dist-server/server/rename.js \
 *     --data-dir /tmp/bp500 --work-id w_xxx --from 林一舟 --to 陈默 [--dry-run]
 */

export type RenameArgs = {
  dataDir: string;
  workId: string;
  from: string;
  to: string;
  dryRun: boolean;
  /** merge：把 from 整体并入 to（保留 to 的正式名），用于「同一人物两条记录」 */
  mode: 'rename' | 'merge';
};

export type RenameResult = {
  revisionsChanged: number;
  entitiesMerged: number;
  entitiesRenamed: number;
  snapshotsRebuilt: number;
  protagonistUpdated: boolean;
};

export async function renameAcrossWork(args: RenameArgs): Promise<RenameResult> {
  const store = new DataStore(args.dataDir);
  let db: PipelineDb | null = null;
  try {
    const user = store.listUsers().find((item) =>
      existsSync(join(store.userRoot(item.id), 'works', args.workId, 'novel.db'))
    );
    if (!user) throw new Error(`找不到作品 ${args.workId} 所属账号`);
    db = openWorkDb({ path: join(store.userRoot(user.id), 'works', args.workId, 'novel.db') });

    const result: RenameResult = {
      revisionsChanged: 0,
      entitiesMerged: 0,
      entitiesRenamed: 0,
      snapshotsRebuilt: 0,
      protagonistUpdated: false,
    };

    // 1) 正文替换
    const revisions = await db.db
      .select({ id: chapterRevisions.id, content: chapterRevisions.content })
      .from(chapterRevisions);
    for (const revision of revisions) {
      if (!revision.content.includes(args.from)) continue;
      const next = revision.content.split(args.from).join(args.to);
      if (!args.dryRun) {
        await db.db
          .update(chapterRevisions)
          .set({ content: next })
          .where(eq(chapterRevisions.id, revision.id));
      }
      result.revisionsChanged += 1;
    }

    // 2) 实体合并：若「to」已存在，删掉「from」并把状态迁过去；否则直接改名
    const entityRows = await db.db.select().from(entities);
    const source = entityRows.find((row) => row.name === args.from);
    const target = entityRows.find((row) => row.name === args.to);
    if (args.mode === 'merge' && !target) {
      throw new Error(`merge 模式要求目标实体「${args.to}」已存在；若只想改名请去掉 --merge`);
    }
    if (source) {
      if (target) {
        if (!args.dryRun) {
          await db.sqlite
            .prepare('UPDATE entity_states SET entity_id = ? WHERE entity_id = ?')
            .run(target.id, source.id);
          await db.sqlite.prepare('DELETE FROM entities WHERE id = ?').run(source.id);
        }
        result.entitiesMerged += 1;
      } else {
        if (!args.dryRun) {
          await db.db.update(entities).set({ name: args.to }).where(eq(entities.id, source.id));
        }
        result.entitiesRenamed += 1;
      }
    }
    // 别处把「from」当别名 → 一并替换
    for (const row of entityRows) {
      const aliases = row.aliasesJson ? (JSON.parse(row.aliasesJson) as string[]) : [];
      if (!aliases.includes(args.from)) continue;
      const nextAliases = [...new Set(aliases.map((alias) => (alias === args.from ? args.to : alias)))];
      if (!args.dryRun) {
        await db.db
          .update(entities)
          .set({ aliasesJson: JSON.stringify(nextAliases) })
          .where(eq(entities.id, row.id));
      }
    }
    // entity_states 里 value_json 可能是名字字符串
    if (!args.dryRun) {
      await db.sqlite
        .prepare("UPDATE entity_states SET value_json = REPLACE(value_json, ?, ?) WHERE value_json LIKE ?")
        .run(args.from, args.to, `%${args.from}%`);
    }

    // 3) 作品主角字段（若写的是旧名）
    const workRows = await db.db.select().from(works).where(eq(works.id, args.workId)).limit(1);
    const work = workRows[0];
    if (work && (work.protagonist ?? '').includes(args.from)) {
      if (!args.dryRun) {
        await db.db
          .update(works)
          .set({ protagonist: (work.protagonist ?? '').split(args.from).join(args.to) })
          .where(eq(works.id, args.workId));
      }
      result.protagonistUpdated = true;
    }

    // 4) 重建快照（关键：让后续章节从新投影读数据）
    if (!args.dryRun) {
      const rebuilt = await rebuildSnapshots(db.db, args.workId);
      result.snapshotsRebuilt = rebuilt.rebuilt.length;
    }

    console.log(
      `[rename] ${args.from} → ${args.to}` +
        `${args.dryRun ? '（dry-run）' : ''}：正文 ${result.revisionsChanged} 处，` +
        `实体合并 ${result.entitiesMerged} / 改名 ${result.entitiesRenamed}，` +
        `主角字段 ${result.protagonistUpdated ? '已更新' : '无需改'}，` +
        `快照重建 ${result.snapshotsRebuilt} 个`
    );
    return result;
  } finally {
    db?.close();
    store.close();
  }
}

function parseArgs(argv: string[]): RenameArgs {
  const get = (name: string, fallback?: string): string | undefined => {
    const index = argv.indexOf(`--${name}`);
    return index >= 0 ? argv[index + 1] : fallback;
  };
  const workId = get('work-id');
  const from = get('from');
  const to = get('to');
  if (!workId || !from || !to) throw new Error('需要 --work-id --from --to');
  return {
    dataDir: resolve(get('data-dir') ?? process.env.DATA_DIR ?? './data'),
    workId,
    from,
    to,
    dryRun: argv.includes('--dry-run'),
    mode: argv.includes('--merge') ? 'merge' : 'rename',
  };
}

const isEntry = process.argv[1]?.endsWith('dist-server/server/rename.js');
if (isEntry) {
  try {
    void renameAcrossWork(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(`[fatal] ${(error as Error).message}`);
    process.exit(1);
  }
}