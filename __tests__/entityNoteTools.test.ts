import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { entities, notes, works } from '@/db/schema';
import { registerCoreTools } from '@/agent/tools/defs';
import { getTool } from '@/agent/tools/registry';
import { createTestDb } from './helpers/testDb';

async function setup() {
  const { db } = await createTestDb();
  await db.insert(works).values({ id: 'w_nt', title: '实体与笔记', createdAt: 1, updatedAt: 1 });
  registerCoreTools();
  return db;
}

const ctx = (db: unknown) => ({ db, workId: 'w_nt', role: 'writer', now: () => 6_000 }) as never;

describe('实体与笔记工具', () => {
  it('upsert_entity 同名同类型复用原 id，不重复创建', async () => {
    const db = await setup();
    const tool = getTool('upsert_entity')!;
    const first = (await tool.execute(
      { kind: 'character', name: '沈舟' },
      ctx(db)
    )) as { entity_id: string };
    const second = (await tool.execute(
      { kind: 'character', name: '沈舟', aliases: ['舟哥'] },
      ctx(db)
    )) as { entity_id: string };

    expect(second.entity_id).toBe(first.entity_id);
    const rows = await db.select().from(entities).where(eq(entities.workId, 'w_nt'));
    expect(rows).toHaveLength(1);
  });

  it('save_note 落库并带作用域与层级', async () => {
    const db = await setup();
    const tool = getTool('save_note')!;
    await tool.execute(
      { scope: 'chapter', level: 'brief', content: '本章渡口遇袭，沈舟认下父债。', tags: ['渡口'] },
      ctx(db)
    );
    const rows = await db.select().from(notes).where(eq(notes.workId, 'w_nt'));
    expect(rows).toHaveLength(1);
    expect(rows[0].level).toBe('brief');
    expect(rows[0].content).toContain('父债');
  });
});