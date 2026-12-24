import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { driftReport, formatDriftReport } from '@/domain/services/drift';
import { openWorkDb, type PipelineDb } from './db';
import { DataStore } from './store';

/**
 * 漂移报告 CLI：对某个已写正文的作品跑一次「有没有写偏 / AI 味重不重」。
 *
 *   node --import ./server/register.mjs dist-server/server/drift.js \
 *     --data-dir /tmp/bp500 --work-id w_xxx --window 10 --out docs/reports
 */

export type DriftArgs = {
  dataDir: string;
  workId: string;
  windowSize: number;
  aiWarnPerK: number;
  goalCoverageWarn: number;
  overlapWarn: number;
  outDir?: string;
};

export async function runDriftReport(args: DriftArgs) {
  const store = new DataStore(args.dataDir);
  let db: PipelineDb | null = null;
  try {
    const user = store.listUsers().find((item) =>
      existsSync(join(store.userRoot(item.id), 'works', args.workId, 'novel.db'))
    );
    if (!user) throw new Error(`找不到作品 ${args.workId} 所属账号`);
    db = openWorkDb({ path: join(store.userRoot(user.id), 'works', args.workId, 'novel.db') });

    const report = await driftReport(db.db, args.workId, {
      windowSize: args.windowSize,
      aiWarnPerK: args.aiWarnPerK,
      goalCoverageWarn: args.goalCoverageWarn,
      overlapWarn: args.overlapWarn,
    });
    const markdown = formatDriftReport(report);
    console.log(markdown);

    if (args.outDir) {
      mkdirSync(args.outDir, { recursive: true });
      const stamp = new Date().toISOString().slice(0, 10);
      const file = join(args.outDir, `drift-${args.workId}-${stamp}.md`);
      writeFileSync(file, markdown, 'utf8');
      writeFileSync(file.replace(/\.md$/, '.json'), JSON.stringify(report, null, 2), 'utf8');
      console.log(`\n[drift] 报告已写入 ${file}`);
    }
    return report;
  } finally {
    db?.close();
    store.close();
  }
}

function parseArgs(argv: string[]): DriftArgs {
  const get = (name: string, fallback?: string): string | undefined => {
    const index = argv.indexOf(`--${name}`);
    return index >= 0 ? argv[index + 1] : fallback;
  };
  const workId = get('work-id');
  if (!workId) throw new Error('缺少 --work-id');
  return {
    dataDir: resolve(get('data-dir') ?? process.env.DATA_DIR ?? './data'),
    workId,
    windowSize: Number(get('window') ?? 10),
    aiWarnPerK: Number(get('ai-warn') ?? 3),
    goalCoverageWarn: Number(get('goal-warn') ?? 0.4),
    overlapWarn: Number(get('overlap-warn') ?? 0.12),
    outDir: get('out'),
  };
}

const isEntry = process.argv[1]?.endsWith('dist-server/server/drift.js');
if (isEntry) {
  try {
    void runDriftReport(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(`[fatal] ${(error as Error).message}`);
    process.exit(1);
  }
}