import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Provider } from '@/agent/providers/types';
import { chapterRevisions, chapters, qaJobs, works } from '@/db/schema';
import { applyAigcTemplate } from '@/domain/services/aigcApply';
import { AIGC_TEMPLATES } from '@/domain/prompts/aigcTemplates';
import { createTestDb } from './helpers/testDb';

const template = AIGC_TEMPLATES.find((item) => item.id === 'tpl-aigc-polish')!;

function session(provider: Provider) {
  return {
    providerId: 'p_test',
    provider,
    config: { apiKey: 'test' },
    model: 'test-model',
    maxOutputTokens: 1_000,
    roleModels: {},
  } as never;
}

async function setup(content = '原稿正文。'.repeat(20)) {
  const { db } = await createTestDb();
  await db.insert(works).values({ id: 'w_ag', title: '套模板', createdAt: 1, updatedAt: 1 });
  await db.insert(chapters).values({
    id: 'c_ag',
    workId: 'w_ag',
    idx: 1,
    status: 'canonical',
    currentRevisionId: 'rev_ag1',
  });
  await db.insert(chapterRevisions).values({
    id: 'rev_ag1',
    chapterId: 'c_ag',
    version: 1,
    content,
    contentHash: 'h',
    source: 'draft',
    createdAt: 1,
  });
  return db;
}

describe('整章套模板', () => {
  it('落成新修订并排队校验', async () => {
    const db = await setup();
    const provider: Provider = {
      kind: 'compatible',
      async *stream() {
        yield { type: 'text', delta: '润色后的正文。'.repeat(30) };
        yield { type: 'done', finishReason: 'stop' };
      },
    };

    const result = await applyAigcTemplate({
      db,
      chapterId: 'c_ag',
      template,
      session: session(provider),
    });
    expect(result.words).toBeGreaterThan(0);

    const revisions = await db.select().from(chapterRevisions).where(eq(chapterRevisions.chapterId, 'c_ag'));
    const created = revisions.find((row) => row.id === result.revisionId);
    expect(created?.version).toBe(2);
    expect(created?.source).toBe('aigc-template');

    const rows = await db.select().from(chapters).where(eq(chapters.id, 'c_ag'));
    expect(rows[0].currentRevisionId).toBe(result.revisionId);
    expect(rows[0].status).toBe('pending_qa');

    const jobs = await db.select().from(qaJobs).where(eq(qaJobs.chapterId, 'c_ag'));
    expect(jobs.length).toBeGreaterThanOrEqual(1);
  });

  it('模型没返回内容时拒绝且不落新修订', async () => {
    const db = await setup();
    const provider: Provider = {
      kind: 'compatible',
      async *stream() {
        yield { type: 'text', delta: '   ' };
        yield { type: 'done', finishReason: 'stop' };
      },
    };
    await expect(
      applyAigcTemplate({ db, chapterId: 'c_ag', template, session: session(provider) })
    ).rejects.toThrow('模型没有返回内容');

    const revisions = await db.select().from(chapterRevisions).where(eq(chapterRevisions.chapterId, 'c_ag'));
    expect(revisions).toHaveLength(1);
  });

  it('章节没有正文时直接拒绝', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_ag2', title: '空章', createdAt: 1, updatedAt: 1 });
    await db.insert(chapters).values({ id: 'c_ag2', workId: 'w_ag2', idx: 1, status: 'planned' });
    const provider: Provider = { kind: 'compatible', async *stream() {} } as never;
    await expect(
      applyAigcTemplate({ db, chapterId: 'c_ag2', template, session: session(provider) })
    ).rejects.toThrow('还没有正文');
  });
});