import { expect, it } from 'vitest';
import { compatibleProvider } from '@/agent/providers/openai';
import type { FetchLike } from '@/agent/providers/types';
import { registerCoreTools } from '@/agent/tools/defs';
import { autoWriteChapters } from '@/domain/services/autoWrite';
import { formatCostReport } from '@/domain/services/cost';
import { consistencyCheck } from '@/domain/services/consistency';
import { loadLatestSnapshot } from '@/domain/services/snapshot';
import { RULEBOOK } from '@/domain/rules/rulebook';
import { entities, works, chapters, chapterRevisions } from '@/db/schema';
import { eq } from 'drizzle-orm';
import { createTestDb } from './helpers/testDb';

/**
 * 真实模型自动连写冒烟：默认跳过。
 * LIVE_MODEL_KEY=... LIVE_MODEL_BASE=... LIVE_CHAPTERS=2 LIVE_TARGET_WORDS=1000 npm run test:live-auto
 */
const API_KEY = process.env.LIVE_MODEL_KEY;
const BASE_URL = process.env.LIVE_MODEL_BASE;
const MODEL = process.env.LIVE_MODEL_NAME ?? 'GLM-5.2';
const CHAPTERS = Number(process.env.LIVE_CHAPTERS ?? 2);
const MAX_MINUTES = Number(process.env.LIVE_MAX_MINUTES ?? 25);
const MAX_TOKENS = Number(process.env.LIVE_MAX_TOKENS ?? 40_000);
const TARGET_WORDS = Number(process.env.LIVE_TARGET_WORDS ?? 1000);
const enabled = Boolean(API_KEY && BASE_URL);

const suite = enabled ? it : it.skip;

suite(
  '真实模型自动连写',
  async () => {
    registerCoreTools();
    const { db } = await createTestDb();
    await db.insert(works).values({
      id: 'w_auto',
      title: '渡口纪事',
      genre: '古风',
      premise: '落第书生在南方渡口讨生活，卷入一桩旧案。',
      hardRulesJson: JSON.stringify(['没有修真元素', '不出现现代器物']),
      targetWordsPerChapter: TARGET_WORDS,
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert(entities).values({
      id: 'ent_zhang',
      workId: 'w_auto',
      kind: 'character',
      name: '张三',
      profileJson: JSON.stringify({ 身份: '落第书生', desire: '赎回家宅', fear: '再被赶上船' }),
      isCanonical: 1,
    });

    const progress: string[] = [];
    const result = await autoWriteChapters({
      db,
      workId: 'w_auto',
      count: CHAPTERS,
      provider: compatibleProvider,
      providerConfig: {
        apiKey: API_KEY as string,
        baseUrl: BASE_URL,
        fetchImpl: fetch as unknown as FetchLike,
      },
      model: MODEL,
      contextWindow: 32_768,
      maxOutputTokens: 16_384,
      ask: async () => true,
      rulebook: RULEBOOK,
      planFirst: false,
      maxOutputTokensTotal: MAX_TOKENS,
      maxDurationMs: MAX_MINUTES * 60 * 1000,
      onProgress: (message) => progress.push(message),
    });

    console.log(
      'AUTO_RESULT ' +
        JSON.stringify(
          {
            stoppedReason: result.stoppedReason,
            outputTokens: result.outputTokens,
            chapters: result.chapters.map((chapter) => ({
              idx: chapter.idx,
              status: chapter.status,
              words: chapter.words,
              attempts: chapter.attempts,
              failure: chapter.failure,
            })),
            progress,
          },
          null,
          2
        )
    );

    const costReport = await formatCostReport(db, 'w_auto', '长跑成本');
    console.log('COST_REPORT\n' + costReport);

    const issues = await consistencyCheck(db, 'w_auto');
    console.log('CONSISTENCY', JSON.stringify(issues));
    const snapshot = await loadLatestSnapshot(db, 'w_auto');
    console.log('SNAPSHOT_ASOF', JSON.stringify({ asOf: snapshot.asOf, chapters: result.chapters.length }));
    expect(issues.filter((item) => item.severity === 'error' && item.code === 'N001')).toHaveLength(0);
    expect(issues.filter((item) => item.code === 'N002' && item.severity === 'error')).toHaveLength(0);

    expect(result.chapters.length).toBeGreaterThanOrEqual(Math.min(CHAPTERS, 5));
    expect(['done', 'blocked', 'rejected', 'error']).toContain(result.stoppedReason);
    const idxs = result.chapters.map((chapter) => chapter.idx).sort((a, b) => a - b);
    for (let i = 1; i < idxs.length; i += 1) {
      expect(idxs[i] - idxs[i - 1]).toBe(1);
    }
    const landed = result.chapters.filter(
      (chapter) => chapter.status !== 'rejected' && chapter.status !== 'pending_qa_blocked'
    );
    for (const chapter of landed) {
      expect(['draft_ready', 'canonical', 'pending_qa']).toContain(chapter.status);
      // 失败章没有 words（error 时 undefined），只断言真正产出了正文的章。
      if (chapter.words !== undefined) {
        expect(chapter.words).toBeGreaterThan(200);
      }
    }
    // 未 done 时：最后一章必须带失败原因（模型输出过短/网络/门禁），便于人工修复。
    if (result.stoppedReason !== 'done') {
      const last = result.chapters[result.chapters.length - 1];
      expect(last.failure ?? '').toMatch(/[A-Z]\d+|网络|超时|前一章/);
    }

    const chapterRows = await db.select().from(chapters).where(eq(chapters.workId, 'w_auto'));
    const orderedIds = chapterRows.sort((a, b) => a.idx - b.idx).map((row) => row.id);
    const bodies: string[] = [];
    for (const id of orderedIds) {
      const revs = await db
        .select()
        .from(chapterRevisions)
        .where(eq(chapterRevisions.chapterId, id));
      const latest = revs.sort((a, b) => b.version - a.version)[0];
      if (latest?.content?.trim()) bodies.push(latest.content);
    }
    expect(bodies.length).toBeGreaterThanOrEqual(Math.min(CHAPTERS, 3));
    for (let i = 1; i < bodies.length; i += 1) {
      expect(bodies[i].slice(0, 40)).not.toBe(bodies[i - 1].slice(0, 40));
    }

    // L3 称谓一致（抽样）：主角名应贯穿全书，不能被中途改成别的称呼。
    const sample = bodies.length <= 5 ? bodies : bodies.filter((_, index) => index % Math.ceil(bodies.length / 5) === 0).slice(0, 5);
    for (const body of sample) {
      expect(body.includes('张三')).toBe(true);
    }
  },
  3_600_000
);