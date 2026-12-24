import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Provider } from '@/agent/providers/types';
import type { AppDb } from '@/db/client';
import { chapterBlueprints, chapterRevisions, chapters, works } from '@/db/schema';
import { runChapterPipeline } from '@/domain/pipeline/chapterPipeline';
import { registerCoreTools } from '@/agent/tools/defs';
import { getTool } from '@/agent/tools/registry';
import { createTestDb } from './helpers/testDb';

async function setup(): Promise<AppDb> {
  const { db } = await createTestDb();
  await db.insert(works).values({
    id: 'w_f',
    title: '故障注入',
    hardRulesJson: '[]',
    targetWordsPerChapter: 300,
    createdAt: 1,
    updatedAt: 1,
  });
  await db.insert(chapters).values({ id: 'c_f', workId: 'w_f', idx: 1, status: 'planned' });
  await db.insert(chapterBlueprints).values({
    id: 'bp_f',
    chapterId: 'c_f',
    version: 1,
    goal: '推进渡口线',
    sceneBeatsJson: JSON.stringify([{ idx: 1, beat: '渡口遇袭' }]),
    targetWords: 300,
    createdAt: 1,
    isActive: 1,
  });
  return db;
}

function base(db: AppDb, provider: Provider, signal?: AbortSignal) {
  return {
    db,
    workId: 'w_f',
    chapterId: 'c_f',
    provider,
    providerConfig: { apiKey: 'test' },
    model: 'test-model',
    ask: async () => true,
    maxAttempts: 1,
    now: () => 1_000,
    signal,
  };
}

async function chapterStatus(db: AppDb): Promise<string> {
  const rows = await db.select().from(chapters).where(eq(chapters.id, 'c_f'));
  return rows[0].status;
}

describe('故障注入', () => {
  it('429：报 rate_limit，章节状态不前进', async () => {
    const db = await setup();
    const provider: Provider = {
      kind: 'compatible',
      async *stream() {
        yield { type: 'error', code: 'rate_limit', message: '429 too many requests' };
      },
    };
    const outcome = await runChapterPipeline(base(db, provider));
    expect(outcome.status).toBe('error');
    expect('message' in outcome ? outcome.message : '').toContain('429');
    expect(await chapterStatus(db)).toBe('planned');
  });

  it('超时：abort 后尽快失败，不无限等', async () => {
    const db = await setup();
    const controller = new AbortController();
    const provider: Provider = {
      kind: 'compatible',
      async *stream(request) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 5_000);
          request.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new Error('aborted by signal'));
          });
        });
        yield { type: 'text', delta: '迟到的正文' };
      },
    };
    setTimeout(() => controller.abort(), 80);
    const startedAt = Date.now();
    const outcome = await runChapterPipeline(base(db, provider, controller.signal));
    expect(outcome.status).toBe('error');
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(await chapterStatus(db)).toBe('planned');
  });

  it('断网：网络异常上报，不写半截数据', async () => {
    const db = await setup();
    const provider: Provider = {
      kind: 'compatible',
      async *stream() {
        throw new Error('network down');
      },
    };
    const outcome = await runChapterPipeline(base(db, provider));
    expect(outcome.status).toBe('error');
    expect('message' in outcome ? outcome.message : '').toContain('network down');
    const revisions = await db.select().from(chapterRevisions).where(eq(chapterRevisions.chapterId, 'c_f'));
    expect(revisions).toHaveLength(0);
  });

  it('重复提交：两次写正文版本递增，currentRevisionId 指向最新', async () => {
    const db = await setup();
    registerCoreTools();
    const tool = getTool('write_chapter_draft')!;
    const ctx = { db, workId: 'w_f', chapterId: 'c_f', role: 'writer', now: () => 2_000 } as never;
    const changes = JSON.stringify({
      chapter_id: 'c_f',
      fact_updates: [],
      foreshadow_actions: [],
      new_entities: [],
      conflict_updates: [],
      time_advance: {},
    });

    await tool.execute({ content: '第一版正文。'.repeat(40), changes_raw: changes }, ctx);
    await tool.execute({ content: '第二版正文。'.repeat(40), changes_raw: changes }, ctx);

    const revisions = await db
      .select()
      .from(chapterRevisions)
      .where(eq(chapterRevisions.chapterId, 'c_f'));
    expect(revisions).toHaveLength(2);
    expect(new Set(revisions.map((row) => row.version)).size).toBe(2);

    const rows = await db.select().from(chapters).where(eq(chapters.id, 'c_f'));
    const current = revisions.find((row) => row.id === rows[0].currentRevisionId);
    expect(current?.content.startsWith('第二版正文')).toBe(true);
  });

  it('缺章节上下文：写类工具直接报错，不落库', async () => {
    const db = await setup();
    registerCoreTools();
    const tool = getTool('write_chapter_draft')!;
    const ctx = { db, workId: 'w_f', role: 'writer', now: () => 1_000 } as never;
    await expect(
      tool.execute({ content: '正文'.repeat(10), changes_raw: '{}' }, ctx)
    ).rejects.toThrow('缺少当前章节上下文');
    const revisions = await db.select().from(chapterRevisions).where(eq(chapterRevisions.chapterId, 'c_f'));
    expect(revisions).toHaveLength(0);
  });
});