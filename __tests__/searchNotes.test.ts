import { describe, expect, it } from 'vitest';
import { works } from '@/db/schema';
import { registerCoreTools } from '@/agent/tools/defs';
import { getTool } from '@/agent/tools/registry';
import { createTestDb } from './helpers/testDb';

async function setup() {
  const { db } = await createTestDb();
  await db.insert(works).values({ id: 'w_sn', title: '检索', createdAt: 1, updatedAt: 1 });
  registerCoreTools();
  const save = getTool('save_note')!;
  const ctx = { db, workId: 'w_sn', role: 'writer', now: () => 7_000 } as never;
  await save.execute(
    { scope: 'chapter', level: 'brief', content: '本章沈舟认下父债，把船撑向沉船处。', tags: ['渡口'] },
    ctx
  );
  await save.execute(
    { scope: 'book', level: 'structured', content: '设定：玉佩裂纹每章加深一次。', tags: ['设定'] },
    ctx
  );
  return { db, ctx };
}

describe('search_notes', () => {
  it('关键词命中摘要', async () => {
    const { db, ctx } = await setup();
    const tool = getTool('search_notes')!;
    const result = (await tool.execute({ query: '父债' }, ctx)) as {
      notes: { content: string }[];
    };
    expect(result.notes.length).toBeGreaterThanOrEqual(1);
    expect(result.notes[0].content).toContain('父债');
  });

  it('无命中返回空数组', async () => {
    const { ctx } = await setup();
    const tool = getTool('search_notes')!;
    const result = (await tool.execute({ query: '不存在的词' }, ctx)) as { notes: unknown[] };
    expect(result.notes).toHaveLength(0);
  });

  it('limit 生效', async () => {
    const { ctx } = await setup();
    const tool = getTool('search_notes')!;
    const result = (await tool.execute({ query: '沈舟', limit: 1 }, ctx)) as { notes: unknown[] };
    expect(result.notes.length).toBeLessThanOrEqual(1);
  });
});