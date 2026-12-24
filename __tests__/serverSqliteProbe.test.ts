import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { eq } from 'drizzle-orm';
import { MIGRATIONS } from '@/db/migrations';
import { works } from '@/db/schema';

/**
 * 验证：服务端能否用 Node 内置 node:sqlite + Drizzle sqlite-proxy
 * 复用现有 migrations 与 schema（不引入 better-sqlite3 原生编译）。
 */
function createNodeDb() {
  const sqlite = new DatabaseSync(':memory:');
  for (const migration of MIGRATIONS) {
    sqlite.exec(migration.sql);
  }
  const db = drizzle(async (sql, params, method) => {
    const statement = sqlite.prepare(sql);
    if (method === 'run') {
      statement.run(...(params as never[]));
      return { rows: [] };
    }
    if (method === 'get') {
      const row = statement.get(...(params as never[])) as Record<string, unknown> | undefined;
      return { rows: row ? [Object.values(row)] : [] };
    }
    const rows = statement.all(...(params as never[])) as Record<string, unknown>[];
    return { rows: rows.map((item) => Object.values(item)) };
  });
  return { db, sqlite };
}

describe('服务端 SQLite 驱动验证', () => {
  it('用 node:sqlite 跑通现有 migrations 与 drizzle 增删查', async () => {
    const { db, sqlite } = createNodeDb();

    await db.insert(works).values({
      id: 'w_srv',
      title: '服务端验证',
      createdAt: 1,
      updatedAt: 1,
    });

    const rows = await db.select().from(works).where(eq(works.id, 'w_srv'));
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe('服务端验证');

    // 确认表确实建在 node:sqlite 里
    const tables = sqlite
      .prepare("select name from sqlite_master where type='table' order by name")
      .all() as { name: string }[];
    const names = tables.map((item) => item.name);
    expect(names).toContain('works');
    expect(names).toContain('chapters');
    expect(names.length).toBeGreaterThan(20);
  });

  it('node:sqlite 支持事务与增量更新', async () => {
    const { db, sqlite } = createNodeDb();
    await db.insert(works).values({ id: 'w_tx', title: 'A', createdAt: 1, updatedAt: 1 });
    await db.update(works).set({ title: 'B' }).where(eq(works.id, 'w_tx'));
    const rows = await db.select().from(works).where(eq(works.id, 'w_tx'));
    expect(rows[0].title).toBe('B');

    sqlite.exec('BEGIN');
    sqlite.exec("insert into works (id, title, created_at, updated_at) values ('w_tx2','C',1,1)");
    sqlite.exec('COMMIT');
    const all = await db.select().from(works);
    expect(all.length).toBe(2);
  });
});