import { describe, expect, it } from 'vitest';
import { acceptanceReport } from '@/domain/services/acceptance';
import { chapterBlueprints, chapterRevisions, chapters, entities, works } from '@/db/schema';
import { createTestDb } from './helpers/testDb';

async function seed(goalOverrides: Record<number, string>, protagonist = '陈默', body?: string) {
  const { db } = await createTestDb();
  await db.insert(works).values({ id: 'w', title: '命名测试', protagonist, hardRulesJson: '[]', targetWordsPerChapter: 300, createdAt: 1, updatedAt: 1 });
  await db.insert(entities).values({ id: 'ent_zm', workId: 'w', kind: 'character', name: protagonist, isCanonical: 1 });
  for (let idx = 1; idx <= 6; idx += 1) {
    // body 存在时把章设为 canonical 并写入正文，用于验证「正文真的用了这个名字」
    const hasBody = Boolean(body);
    const revId = `rev${idx}`;
    await db.insert(chapters).values({
      id: `ch${idx}`, workId: 'w', idx, title: `第${idx}章`,
      status: hasBody ? 'canonical' : 'blueprint_ready',
      canonicalRevisionId: hasBody ? revId : null,
      currentRevisionId: hasBody ? revId : null,
      wordCount: hasBody ? (body as string).length : 0,
    });
    if (hasBody) {
      await db.insert(chapterRevisions).values({
        id: revId, chapterId: `ch${idx}`, version: 1, content: body as string,
        contentHash: `h${idx}`, source: 'writer', createdAt: 1,
      });
    }
    await db.insert(chapterBlueprints).values({
      id: `bp${idx}`, chapterId: `ch${idx}`, version: 1,
      goal: goalOverrides[idx] ?? `${protagonist}在学校门口等母亲下班，拿到本月生活费`,
      sceneBeatsJson: JSON.stringify([{ idx: 1, beat: 'a' }]), mustAppearJson: '[]', targetWords: 300, createdAt: 1, isActive: 1,
    });
  }
  return db;
}

describe('L0 命名防幻觉', () => {
  it('主角名一致、配角都已登记 → pass', async () => {
    const db = await seed({});
    const report = await acceptanceReport(db, 'w', { minWords: 100 });
    const metric = report.metrics.find((m) => m.id === 'L0-命名')!;
    expect(metric.status).toBe('pass');
  });

  it('目标里反复出现未登记人名，且正文也用了 → 报警', async () => {
    const db = await seed(
      {
        2: '林昭在学校门口拦住陈默，问他借钱',
        3: '林昭把借来的钱交给母亲做学费',
        4: '林昭夜里翻看账本，发现少了一笔',
      },
      '陈默',
      '林昭走进教室，林昭把书包放下，林昭没有说话。'
    );
    const report = await acceptanceReport(db, 'w', { minWords: 100 });
    const metric = report.metrics.find((m) => m.id === 'L0-命名')!;
    expect(metric.status).not.toBe('pass');
    expect(metric.samples?.join(' ')).toContain('林昭');
  });

  it('含主角名的跨词片段不算幻觉（向陈默/与陈默）', async () => {
    const db = await seed({
      2: '周主任向陈默交代查账的事，陈默应下',
      3: '王老师与陈默在办公室谈了很久',
    });
    const report = await acceptanceReport(db, 'w', { minWords: 100 });
    const metric = report.metrics.find((m) => m.id === 'L0-命名')!;
    expect(metric.samples?.join(' ') ?? '').not.toContain('向陈默');
  });
});
