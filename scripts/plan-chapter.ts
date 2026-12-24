import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { registerCoreTools } from '@/agent/tools/defs';
import { chapters } from '@/db/schema';
import { runPlanner } from '@/domain/pipeline/planner';
import { providerForKind } from '../server/session';
import { openWorkDb } from '../server/db';

const dataDir = process.env.PLAN_DATA_DIR;
const userId = process.env.PLAN_USER_ID;
const workId = process.env.PLAN_WORK_ID;
const chapterIdx = Number(process.env.PLAN_CHAPTER_IDX);
const model = process.env.PLAN_MODEL ?? process.env.MODEL_NAME ?? '';
if (!model) throw new Error('缺少 PLAN_MODEL 或 MODEL_NAME');
const apiKey = process.env.PLAN_API_KEY ?? process.env.MODEL_API_KEY ?? '';
const baseUrl = process.env.PLAN_BASE_URL ?? process.env.MODEL_BASE_URL ?? '';
if (!apiKey) throw new Error('缺少 PLAN_API_KEY 或 MODEL_API_KEY');
if (!baseUrl) throw new Error('缺少 PLAN_BASE_URL 或 MODEL_BASE_URL');
if (!dataDir || !userId || !workId || !Number.isFinite(chapterIdx)) {
  throw new Error('需要 PLAN_DATA_DIR / PLAN_USER_ID / PLAN_WORK_ID / PLAN_CHAPTER_IDX');
}

registerCoreTools();
const pipeline = openWorkDb({
  path: join(dataDir, 'users', userId, 'works', workId, 'novel.db'),
});
try {
  const [chapter] = await pipeline.db
    .select({ id: chapters.id })
    .from(chapters)
    .where(and(eq(chapters.workId, workId), eq(chapters.idx, chapterIdx)))
    .limit(1);
  if (!chapter) throw new Error('章节不存在');
  const result = await runPlanner({
    db: pipeline.db,
    workId,
    chapterId: chapter.id,
    provider: providerForKind('compatible'),
    providerConfig: {
      apiKey,
      baseUrl,
    },
    model,
    contextWindow: 128000,
    maxOutputTokens: 8192,
    ask: async () => true,
  });
  console.log(JSON.stringify({ chapterIdx, result }));
} finally {
  pipeline.close();
}
