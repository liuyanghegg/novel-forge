import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { BUILTIN_PROMPT_VERSION, seedPrompts } from '@/domain/prompts/loader';
import { promptFiles } from '@/db/schema';
import { createTestDb } from './helpers/testDb';

describe('seedPrompts 版本升级', () => {
  it('空库首次写入内置版本', async () => {
    const { db } = await createTestDb();
    await seedPrompts(db);

    const rows = await db.select().from(promptFiles);
    expect(rows.length).toBeGreaterThanOrEqual(5);
    expect(rows.every((row) => row.version === BUILTIN_PROMPT_VERSION)).toBe(true);
    expect(rows.every((row) => row.isActive === 1)).toBe(true);
  });

  it('重复 seed 不会重复插入', async () => {
    const { db } = await createTestDb();
    await seedPrompts(db);
    const before = (await db.select().from(promptFiles)).length;
    await seedPrompts(db);
    expect((await db.select().from(promptFiles)).length).toBe(before);
  });

  it('旧版内置提示词会被升级并为旧版置 inactive', async () => {
    const { db } = await createTestDb();
    await db.insert(promptFiles).values({
      role: 'writer',
      version: 1,
      content: '旧版提示词',
      isActive: 1,
      updatedAt: 1,
    });

    await seedPrompts(db);

    const active = await db
      .select()
      .from(promptFiles)
      .where(and(eq(promptFiles.role, 'writer'), eq(promptFiles.isActive, 1)));
    expect(active).toHaveLength(1);
    expect(active[0].version).toBe(BUILTIN_PROMPT_VERSION);
    expect(active[0].content).not.toBe('旧版提示词');

    const legacy = await db
      .select()
      .from(promptFiles)
      .where(and(eq(promptFiles.role, 'writer'), eq(promptFiles.version, 1)));
    expect(legacy[0].isActive).toBe(0);
  });

  it('用户改过的更高版本不会被覆盖', async () => {
    const { db } = await createTestDb();
    await db.insert(promptFiles).values({
      role: 'writer',
      version: BUILTIN_PROMPT_VERSION + 1,
      content: '用户自定义',
      isActive: 1,
      updatedAt: 1,
    });

    await seedPrompts(db);

    const active = await db
      .select()
      .from(promptFiles)
      .where(and(eq(promptFiles.role, 'writer'), eq(promptFiles.isActive, 1)));
    expect(active).toHaveLength(1);
    expect(active[0].content).toBe('用户自定义');
  });
});