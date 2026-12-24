import { describe, expect, it } from 'vitest';
import { buildChapterContext } from '@/domain/services/chapterContext';
import { chapterBlueprints, chapters, volumes, works } from '@/db/schema';
import { createTestDb } from './helpers/testDb';

async function seed(volumeIdx: number, chapterIdx: number) {
  const { db } = await createTestDb();
  await db.insert(works).values({
    id: 'w', title: '跨卷测试', protagonist: '陈默', hardRulesJson: '[]',
    targetWordsPerChapter: 300, createdAt: 1, updatedAt: 1,
  });
  for (const idx of [1, 2]) {
    await db.insert(volumes).values({ id: `v${idx}`, workId: 'w', idx, title: `第${idx}卷`, arcGoal: `卷${idx}目标`, state: 'active' });
  }
  // 每卷 2 章
  for (const idx of [1, 2, 3, 4]) {
    const v = idx <= 2 ? 1 : 2;
    await db.insert(chapters).values({ id: `ch${idx}`, workId: 'w', volumeId: `v${v}`, idx, title: `第${idx}章`, status: 'blueprint_ready' });
    await db.insert(chapterBlueprints).values({
      id: `bp${idx}`, chapterId: `ch${idx}`, version: 1, goal: `目标${idx}`,
      sceneBeatsJson: JSON.stringify([{ idx: 1, beat: '场景' }]), mustAppearJson: '[]',
      targetWords: 300, createdAt: 1, isActive: 1,
    });
  }
  return { db, chapterId: `ch${chapterIdx}`, chapterIdx };
}

describe('跨卷上下文', () => {
  it('卷首章带「本卷开篇」提示与新卷目标', async () => {
    const { db, chapterId, chapterIdx } = await seed(2, 3);
    const result = await buildChapterContext({ db, workId: 'w', chapterId, chapterIdx, targetWords: 300 });
    expect(result.text).toContain('当前卷：第2卷《第2卷》');
    expect(result.text).toContain('本卷开篇');
    expect(result.text).toContain('卷2目标');
    expect(result.text).toContain('不要延续上一卷的收束情绪');
  });

  it('卷尾章带「本卷收尾」提示', async () => {
    const { db, chapterId, chapterIdx } = await seed(1, 2);
    const result = await buildChapterContext({ db, workId: 'w', chapterId, chapterIdx, targetWords: 300 });
    expect(result.text).toContain('当前卷：第1卷');
    expect(result.text).toContain('本卷收尾');
    expect(result.text).toContain('留出下一卷的钩子');
  });

  it('卷中章不出现开篇/收尾提示', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w', title: 't', protagonist: '陈默', hardRulesJson: '[]', targetWordsPerChapter: 300, createdAt: 1, updatedAt: 1 });
    await db.insert(volumes).values({ id: 'v1', workId: 'w', idx: 1, title: '第一卷', arcGoal: '目标', state: 'active' });
    for (const idx of [1, 2, 3, 4, 5]) {
      await db.insert(chapters).values({ id: `ch${idx}`, workId: 'w', volumeId: 'v1', idx, title: `第${idx}章`, status: 'blueprint_ready' });
      await db.insert(chapterBlueprints).values({ id: `bp${idx}`, chapterId: `ch${idx}`, version: 1, goal: `目标${idx}`, sceneBeatsJson: '[]', mustAppearJson: '[]', targetWords: 300, createdAt: 1, isActive: 1 });
    }
    const result = await buildChapterContext({ db, workId: 'w', chapterId: 'ch3', chapterIdx: 3, targetWords: 300 });
    expect(result.text).not.toContain('本卷开篇');
    expect(result.text).not.toContain('本卷收尾');
  });
});
