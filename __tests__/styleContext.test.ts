import { describe, expect, it } from 'vitest';
import { chapterBlueprints, chapters, volumes, works } from '@/db/schema';
import { buildChapterContext } from '@/domain/services/chapterContext';
import { createTestDb } from './helpers/testDb';

async function setup(styleJson: string | null) {
  const { db } = await createTestDb();
  await db.insert(works).values({
    id: 'w_style',
    title: '渡口夜航',
    premise: '少年替亡父摆渡',
    protagonist: '沈舟',
    narrativePerson: 'first',
    narrativeVoice: 'limited',
    styleJson,
    hardRulesJson: '["夜里不摆渡无名客"]',
    targetWordsPerChapter: 800,
    createdAt: 1,
    updatedAt: 1,
  });
  await db.insert(volumes).values({ id: 'v_1', workId: 'w_style', idx: 1, state: 'active' });
  await db.insert(chapters).values({
    id: 'ch_1',
    workId: 'w_style',
    volumeId: 'v_1',
    idx: 1,
    title: '第1章',
    status: 'blueprint_ready',
  });
  await db.insert(chapterBlueprints).values({
    id: 'bp_1',
    chapterId: 'ch_1',
    version: 1,
    goal: '开场',
    sceneBeatsJson: JSON.stringify([{ idx: 1, beat: '雨夜摆渡' }]),
    mustAppearJson: '[]',
    targetWords: 800,
    createdAt: 1,
    isActive: 1,
  });
  const context = await buildChapterContext({
    db,
    workId: 'w_style',
    chapterId: 'ch_1',
    chapterIdx: 1,
    targetWords: 800,
  });
  return context.text;
}

describe('文风进入写作上下文', () => {
  it('有文风时写入 protected 段', async () => {
    const text = await setup(
      JSON.stringify({
        tone: '冷峻克制',
        sentence: '短句为主',
        dialogue: '对话靠动作承接',
        imagery: '雨、石阶',
        taboos: ['不要排比'],
        summary: '冷静白描',
      })
    );
    expect(text).toContain('叙事约定');
    expect(text).toContain('第一人称');
    expect(text).toContain('文风');
    expect(text).toContain('冷峻克制');
    expect(text).toContain('不要排比');
  });

  it('没有文风时不出现空的文风行', async () => {
    const text = await setup(null);
    expect(text).toContain('叙事约定');
    expect(text).not.toContain('文风：');
  });
});