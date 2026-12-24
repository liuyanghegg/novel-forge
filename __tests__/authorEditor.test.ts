import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { chapterBlueprints, chapterRevisions, chapters, works } from '@/db/schema';
import { getEditorBlueprint, replaceTextSelection, saveChapterEdit, saveEditorBlueprint } from '@/domain/services/authorEditor';
import { buildCandidateDocument, generateLocalCandidate } from '@/domain/services/localEdit';
import { createTestDb } from './helpers/testDb';
import type { ProviderSession } from '@/agent/runtime/session';

async function seed() {
  const { db } = await createTestDb();
  await db.insert(works).values({ id: 'w_edit', title: '测试作品', createdAt: 1, updatedAt: 1 });
  await db.insert(chapters).values({ id: 'c_edit', workId: 'w_edit', idx: 1, title: '第一章', status: 'draft_ready' });
  await db.insert(chapterBlueprints).values({
    id: 'bp_1', chapterId: 'c_edit', version: 1, goal: '旧目标', sceneBeatsJson: '[{"beat":"旧节拍"}]', createdAt: 1, isActive: 1,
  });
  return db;
}

describe('作者编辑器', () => {
  it('手工保存产生新修订，不覆盖旧正文', async () => {
    const db = await seed();
    const first = await saveChapterEdit(db, { chapterId: 'c_edit', content: '原始正文' });
    const second = await saveChapterEdit(db, { chapterId: 'c_edit', content: '作者修改后的正文' });
    expect(second.version).toBe(2);
    expect(second.revisionId).not.toBe(first.revisionId);
    const revisions = await db.select().from(chapterRevisions).where(eq(chapterRevisions.chapterId, 'c_edit'));
    expect(revisions.map((row) => row.content)).toEqual(['原始正文', '作者修改后的正文']);
    expect(revisions[1].source).toBe('manual-edit');
  });

  it('蓝图编辑产生新版本，旧版本失活但保留', async () => {
    const db = await seed();
    const version = await saveEditorBlueprint(db, {
      chapterId: 'c_edit', goal: '新目标', beats: ['相遇', '选择'], entities: [{ name: '沈舟', kind: 'character', role: 'main', change: '决定离港' }],
    });
    expect(version).toBe(2);
    const rows = await db.select().from(chapterBlueprints).where(eq(chapterBlueprints.chapterId, 'c_edit'));
    expect(rows).toHaveLength(2);
    const current = await getEditorBlueprint(db, 'c_edit');
    expect(current?.goal).toBe('新目标');
    expect(current?.beats).toEqual(['相遇', '选择']);
    expect(current?.entities[0]?.change).toBe('决定离港');
  });

  it('局部候选只替换选区，其余正文不动', () => {
    const original = '开头。需要修改的一句。结尾。';
    expect(replaceTextSelection(original, 3, 10, '改写')).toBe('开头。改写。结尾。');
    const full = buildCandidateDocument({ original, start: 3, end: 10, action: 'rewrite', candidate: '改写' });
    expect(full).toBe('开头。改写。结尾。');
    const appended = buildCandidateDocument({ original, start: 3, end: 10, action: 'continue', candidate: `${original}\n新的续写` });
    expect(appended.endsWith('新的续写')).toBe(true);
  });

  it('AI 局部改稿只返回候选，不写数据库', async () => {
    const db = await seed();
    const session = {
      model: 'fake', config: { apiKey: 'fake' },
      provider: { kind: 'compatible' as const, async *stream() {
        yield { type: 'text' as const, delta: '更自然的表达' };
        yield { type: 'done' as const, finishReason: 'stop' as const };
      } },
    } as unknown as ProviderSession;
    const candidate = await generateLocalCandidate({ session, original: '开头。原文。结尾。', selectionStart: 3, selectionEnd: 5, action: 'polish' });
    expect(candidate).toBe('更自然的表达');
    expect(await db.select().from(chapterRevisions)).toHaveLength(0);
    expect(await db.select().from(chapterBlueprints).where(eq(chapterBlueprints.isActive, 1))).toHaveLength(1);
  });
});
