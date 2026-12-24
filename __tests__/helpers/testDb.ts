import initSqlJs from 'sql.js';
import { drizzle } from 'drizzle-orm/sql-js';
import type { AppDb } from '@/db/client';
import { MIGRATIONS } from '@/db/migrations';

/**
 * 内存 SQLite 用于流水线集成测试。sql.js 不带 FTS5，建表时跳过虚拟表。
 * 事务在 sql.js 上是同步 API，这里包成异步以匹配 expo-sqlite 的调用方式。
 */
export async function createTestDb(): Promise<{ db: AppDb; raw: unknown }> {
  const SQL = await initSqlJs();
  const sqlite = new SQL.Database();

  for (const migration of MIGRATIONS) {
    const ddl = migration.sql.replace(/CREATE VIRTUAL TABLE[\s\S]*?;/g, '');
    sqlite.exec(ddl);
  }

  const base = drizzle(sqlite);

  const db = new Proxy(base, {
    get(target, property) {
      if (property === 'transaction') {
        return async (callback: (tx: unknown) => Promise<unknown>) => callback(target);
      }
      const value = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as unknown as AppDb;

  return { db, raw: sqlite };
}