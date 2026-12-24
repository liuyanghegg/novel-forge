import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { compatibleProvider, openAIProvider } from '@/agent/providers/openai';
import { anthropicProvider } from '@/agent/providers/anthropic';
import type { FetchLike, Provider, ProviderKind } from '@/agent/providers/types';
import { newId } from '@/db/ids';
import { and, eq } from 'drizzle-orm';
import { chapterBlueprints, chapters, volumes, works } from '@/db/schema';
import {
  fixDuplicateTitles,
  generateSpineWithRetry,
  generateVolumeWithRetry,
  renderSpineMarkdown,
  summarizeVolume,
  type Spine,
  type VolumeOutline,
} from '@/domain/pipeline/spine';
import { chapterBlueprints as blueprintsTable } from '@/db/schema';
import { openWorkDb, type PipelineDb } from './db';
import { DataStore } from './store';

/**
 * 500 章蓝图生成器（CLI）。
 *
 *   node --import ./server/register.mjs dist-server/server/blueprint.js \
 *     --title 重生二〇〇〇 --chapters 500 --words 3000 --inspiration "……"
 *
 * 产物：
 *   - 写入某个作品库：volumes / chapters / chapter_blueprints（Web 控制台可见、可开始写作）
 *   - 写到 docs/reports/blueprint-<slug>.md：全书脊柱 + 分卷 + 章纲，供人工审阅
 *
 * 策略：先脊柱（一次调用 + 自修复重试），再逐卷展开（每卷一次 + 自修复重试）。
 * 单卷失败不会拖垮整体：记录问题、继续下一卷，最后统一报告。
 */

type Args = {
  title: string;
  inspiration: string;
  chapters: number;
  words: number;
  dataDir: string;
  userId?: string;
  username: string;
  model: string;
  protocol: ProviderKind;
  baseUrl?: string;
  apiKey: string;
  outDir: string;
  genre: string;
  protagonist: string;
  /** 只生成前 N 卷（调试用） */
  maxVolumes?: number;
  /** 断点续跑：复用同 slug 的脊柱与已完成卷 */
  resume?: boolean;
  /** 只对已有作品修复撞名章标题，不重新生成 */
  workId?: string;
};

function parseArgs(argv: string[]): Args {
  const get = (name: string, fallback?: string): string | undefined => {
    const index = argv.indexOf(`--${name}`);
    return index >= 0 ? argv[index + 1] : fallback;
  };
  const apiKey = get('api-key') ?? process.env.MODEL_API_KEY;
  const inspiration = get('inspiration');
  const title = get('title');
  if (!apiKey) throw new Error('缺少 --api-key 或 MODEL_API_KEY');
  if (!inspiration) throw new Error('缺少 --inspiration');
  if (!title) throw new Error('缺少 --title');
  return {
    title,
    inspiration,
    chapters: Number(get('chapters') ?? 500),
    words: Number(get('words') ?? 3000),
    dataDir: resolve(get('data-dir') ?? process.env.DATA_DIR ?? './data'),
    userId: get('user-id'),
    username: get('username') ?? process.env.ADMIN_USERNAME ?? 'admin',
    model: get('model') ?? process.env.MODEL_NAME ?? '',
    protocol: (get('protocol') ?? process.env.MODEL_PROTOCOL ?? 'compatible') as ProviderKind,
    baseUrl: get('base-url') ?? process.env.MODEL_BASE_URL,
    apiKey,
    outDir: resolve(get('out-dir') ?? './docs/reports'),
    genre: get('genre') ?? '都市',
    protagonist: get('protagonist') ?? '林一舟',
    maxVolumes: get('max-volumes') ? Number(get('max-volumes')) : undefined,
    resume: argv.includes('--resume'),
    workId: get('work-id'),
  };
}

function providerFor(protocol: ProviderKind): Provider {
  switch (protocol) {
    case 'anthropic':
      return anthropicProvider;
    case 'openai':
      return openAIProvider;
    default:
      return compatibleProvider;
  }
}

function slugify(title: string): string {
  // 保留中日韩统一表意文字扩展（〇 等）、汉字、字母数字与连字符
  return title
    .replace(/[^\w\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3007]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * 修复已有作品的重复章名（不重新生成章节）。
 * 用法：--work-id w_xxx --fix-duplicates
 */
export async function fixDuplicates(args: Args & { workId: string }) {
  const store = new DataStore(args.dataDir);
  try {
    const user = store.listUsers().find((item) => existsSync(join(store.userRoot(item.id), 'works', args.workId, 'novel.db')));
    if (!user) throw new Error(`找不到作品 ${args.workId} 所属账号`);
    const dbPath = join(store.userRoot(user.id), 'works', args.workId, 'novel.db');
    const db = openWorkDb({ path: dbPath });

    const rows = db.sqlite
      .prepare(
        `SELECT c.idx, c.title, b.goal FROM chapters c
         LEFT JOIN chapter_blueprints b ON b.chapter_id = c.id
         WHERE c.title IN (SELECT title FROM chapters GROUP BY title HAVING COUNT(*) > 1)
         ORDER BY c.idx`
      )
      .all() as { idx: number; title: string; goal: string | null }[];

    if (rows.length === 0) {
      console.log('[fix] 没有重复章名');
      db.close();
      return { fixed: 0, problems: [] };
    }

    // 每组重复里保留首次出现，其余重命名
    const firstSeen = new Map<string, number>();
    const toFix: { idx: number; title: string; goal: string }[] = [];
    const usedTitles = new Set<string>();
    for (const row of rows) {
      if (!firstSeen.has(row.title)) {
        firstSeen.set(row.title, row.idx);
        usedTitles.add(row.title);
      }
    }
    for (const row of rows) {
      if (firstSeen.get(row.title) === row.idx) continue;
      toFix.push({ idx: row.idx, title: row.title, goal: row.goal ?? '' });
    }

    const allTitles = db.sqlite.prepare('SELECT title FROM chapters').all() as { title: string }[];
    for (const item of allTitles) usedTitles.add(item.title);

    console.log(`[fix] 需要重命名 ${toFix.length} 章`);
    const provider = providerFor(args.protocol);
    const config = { apiKey: args.apiKey, baseUrl: args.baseUrl, fetchImpl: fetch as unknown as FetchLike };
    const result = await fixDuplicateTitles({
      provider,
      config,
      model: args.model,
      duplicates: toFix,
      usedTitles: [...usedTitles],
    });

    const update = db.sqlite.prepare('UPDATE chapters SET title = ? WHERE idx = ?');
    for (const item of result.fixed) update.run(item.title, item.idx);
    console.log(`[fix] 已重命名 ${result.fixed.length} 章`);
    for (const problem of result.problems) console.log(`  ! ${problem}`);

    db.close();
    return { fixed: result.fixed.length, problems: result.problems };
  } finally {
    store.close();
  }
}

export async function generateBlueprint(args: Args) {
  const store = new DataStore(args.dataDir);
  try {
    // 离线也能用：没有账号时自动建一个占位账号（只用于挂作品）
    const user =
      (args.userId ? store.getUserById(args.userId) : null) ??
      store.getUserByUsername(args.username) ??
      store.listUsers()[0] ??
      store.createUser({ username: args.username, password: `bp-${Date.now()}`, role: 'admin' });

    const workId = newId('w');
    const dbPath = join(store.userRoot(user.id), 'works', workId, 'novel.db');
    mkdirSync(dirname(dbPath), { recursive: true });
    const db: PipelineDb = openWorkDb({ path: dbPath });

    const now = Date.now();
    await db.db.insert(works).values({
      id: workId,
      title: args.title,
      genre: args.genre,
      premise: args.inspiration.slice(0, 200),
      inspiration: args.inspiration,
      protagonist: args.protagonist,
      hardRulesJson: JSON.stringify([
        '无系统、无超能力、无完整未来记忆',
        '只保留模糊的大众记忆与关键时间点',
        '不描写具体可复制的现实敏感操作',
      ]),
      targetWordsPerChapter: args.words,
      narrativePerson: 'third',
      narrativeVoice: 'limited',
      createdAt: now,
      updatedAt: now,
    });

    const provider = providerFor(args.protocol);
    const config = { apiKey: args.apiKey, baseUrl: args.baseUrl, fetchImpl: fetch as unknown as FetchLike };

    const slug = slugify(args.title);
    mkdirSync(args.outDir, { recursive: true });
    const spineJsonPath = join(args.outDir, `blueprint-${slug}-spine.json`);
    const volumeJsonPath = (idx: number) => join(args.outDir, `blueprint-${slug}-v${String(idx).padStart(2, '0')}.json`);

    if (args.resume && existsSync(spineJsonPath)) {
      console.log(`[spine] 复用已有脊柱：${spineJsonPath}`);
    }
    console.log(`[spine] 生成全书脊柱（${args.chapters} 章）…`);
    const spineResult = await generateSpineWithRetry({
      provider,
      config,
      model: args.model,
      inspiration: args.inspiration,
      totalChapters: args.chapters,
      targetWords: args.words,
      constraints: [
        `总章数 ${args.chapters}，五幕结构，幕区间首尾相接覆盖 1..${args.chapters}`,
        '分卷覆盖 1..总章数，每卷 30–60 章',
        '金手指必须有代价与天花板：模糊记忆、会记错、不能预知细节',
        '主角 12 岁初一开局，时间线从 2000 年起',
        '主线：改善家庭 → 谨慎预言 → 被国家发现 → 合作开发记忆能力',
      ],
      maxAttempts: 4,
    });
    let spine: Spine = spineResult.spine;
    if (args.resume && existsSync(spineJsonPath)) {
      spine = JSON.parse(readFileSync(spineJsonPath, 'utf8')) as Spine;
    } else {
      writeFileSync(spineJsonPath, JSON.stringify(spine, null, 2), 'utf8');
    }
    console.log(`[spine] ${spineResult.attempts} 次通过；剩余问题 ${spineResult.problems.length} 条`);
    for (const problem of spineResult.problems) console.log(`  ! ${problem}`);

    // 落卷
    const volumeIdByIdx = new Map<number, string>();
    for (const volume of spine.volumes) {
      const volumeId = newId('vol');
      volumeIdByIdx.set(volume.idx, volumeId);
      await db.db.insert(volumes).values({
        id: volumeId,
        workId,
        idx: volume.idx,
        title: volume.title,
        arcGoal: volume.arcGoal,
        summary: volume.conflict,
        targetChapters: volume.to - volume.from + 1,
        state: volume.idx === 1 ? 'active' : 'planned',
      });
    }

    const outlines: VolumeOutline[] = [];
    const volumeProblems: { volumeIdx: number; problems: string[] }[] = [];
    const failedVolumes: { volumeIdx: number; error: string }[] = [];
    // 跨卷章名去重：500 章里「母亲的怀疑」这类名字很容易撞
    const usedTitles = new Set<string>();
    let previousSummary = '';
    const limit = args.maxVolumes ?? spine.volumes.length;

    for (const volume of spine.volumes.slice(0, limit)) {
      const cachePath = volumeJsonPath(volume.idx);
      let outline: VolumeOutline;
      if (existsSync(cachePath)) {
        outline = JSON.parse(readFileSync(cachePath, 'utf8')) as VolumeOutline;
        console.log(`[volume ${volume.idx}/${spine.volumes.length}] 复用 ${cachePath}`);
      } else {
        console.log(
          `[volume ${volume.idx}/${spine.volumes.length}] ${volume.title}（${volume.from}–${volume.to}）…`
        );
        try {
          const result = await generateVolumeWithRetry({
            provider,
            config,
            model: args.model,
            spine,
            volume,
            inspiration: args.inspiration,
            previousSummary,
            usedTitles: [...usedTitles],
            maxAttempts: 3,
          });
          outline = result.outline;
          if (result.problems.length > 0) {
            volumeProblems.push({ volumeIdx: volume.idx, problems: result.problems });
            for (const problem of result.problems) console.log(`  ! ${problem}`);
          }
          writeFileSync(cachePath, JSON.stringify(outline, null, 2), 'utf8');
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          failedVolumes.push({ volumeIdx: volume.idx, error: message });
          console.log(`  x 第${volume.idx}卷失败：${message}`);
          console.log(`  续跑命令：--resume（已完成 ${outlines.length} 卷会复用）`);
          break;
        }
      }
      for (const chapter of outline.chapters) usedTitles.add(chapter.title);
      outlines.push(outline);
      previousSummary = summarizeVolume(outline);

      const volumeId = volumeIdByIdx.get(volume.idx) ?? volumeIdByIdx.values().next().value!;
      let inserted = 0;
      let skipped = 0;
      for (const chapter of outline.chapters) {
        const exists = await db.db
          .select({ id: chapters.id })
          .from(chapters)
          .where(and(eq(chapters.workId, workId), eq(chapters.idx, chapter.idx)))
          .limit(1);
        if (exists.length > 0) {
          skipped += 1;
          continue;
        }
        const chapterId = newId('ch');
        await db.db.insert(chapters).values({
          id: chapterId,
          workId,
          volumeId,
          idx: chapter.idx,
          title: chapter.title || `第${chapter.idx}章`,
          status: 'blueprint_ready',
        });
        await db.db.insert(chapterBlueprints).values({
          id: newId('bp'),
          chapterId,
          version: 1,
          goal: chapter.goal,
          sceneBeatsJson: JSON.stringify(chapter.beats.map((beat, index) => ({ idx: index + 1, beat }))),
          mustAppearJson: '[]',
          targetWords: args.words,
          createdAt: Date.now(),
          isActive: 1,
        });
        inserted += 1;
      }
      console.log(`  已落库 ${inserted} 章${skipped > 0 ? `（跳过已存在 ${skipped} 章）` : ''}`);
    }

    // 产物
    mkdirSync(args.outDir, { recursive: true });
    const spineMd = renderSpineMarkdown(spine, { title: args.title, totalChapters: args.chapters });
    writeFileSync(join(args.outDir, `blueprint-${slug}-spine.md`), spineMd, 'utf8');

    const volumeMd: string[] = [`# 《${args.title}》分卷章纲`, ''];
    for (const outline of outlines.sort((a, b) => a.volumeIdx - b.volumeIdx)) {
      volumeMd.push(`## 第${outline.volumeIdx}卷 · ${outline.arcGoal}`, '');
      if (outline.cast.length > 0) volumeMd.push(`人物：${outline.cast.join('、')}`, '');
      if (outline.props.length > 0) volumeMd.push(`线索：${outline.props.join('、')}`, '');
      volumeMd.push('| 章 | 标题 | 目标 | 节拍 |', '|---|---|---|---|');
      for (const chapter of outline.chapters) {
        volumeMd.push(
          `| ${chapter.idx} | ${chapter.title} | ${chapter.goal} | ${chapter.beats.join('；')} |`
        );
      }
      volumeMd.push('');
    }
    writeFileSync(join(args.outDir, `blueprint-${slug}-volumes.md`), volumeMd.join('\n'), 'utf8');

    const chapterCount = outlines.reduce((sum, outline) => sum + outline.chapters.length, 0);
    const summary = {
      workId,
      title: args.title,
      totalChapters: args.chapters,
      plannedChapters: chapterCount,
      volumes: outlines.length,
      spineProblems: spineResult.problems,
      volumeProblems,
      failedVolumes,
      era: spine.era,
      ability: spine.ability,
    };
    writeFileSync(join(args.outDir, `blueprint-${slug}-summary.json`), JSON.stringify(summary, null, 2), 'utf8');

    console.log('\n[result]', JSON.stringify(summary, null, 2));
    db.close();
    return summary;
  } finally {
    store.close();
  }
}

const isEntry = process.argv[1]?.endsWith('dist-server/server/blueprint.js');
if (isEntry) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (process.argv.includes('--fix-duplicates')) {
      if (!args.workId) throw new Error('--fix-duplicates 需要 --work-id');
      void fixDuplicates({ ...args, workId: args.workId });
    } else {
      void generateBlueprint(args);
    }
  } catch (error) {
    console.error(`[fatal] ${(error as Error).message}`);
    process.exit(1);
  }
}
