import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { drizzle, type SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import type { AppDb } from '@/db/client';
import { DEFAULT_TOOL_POLICIES, MIGRATIONS } from '@/db/migrations';

/**
 * 服务端 SQLite：Node 22 内置 node:sqlite + Drizzle sqlite-proxy。
 * 零新增依赖（不需要 better-sqlite3 原生编译），NAS aarch64/musl 直接可跑。
 *
 * 两个层级：
 *   1. `createPipelineDb(sqlite)` —— 把已打开的 DatabaseSync 包成 domain 层可用的 AppDb；
 *   2. `openWorkDb(path)`        —— 业务库（作品/章节/快照），每次作业一份，互相隔离。
 *
 * 账号与会话在 `store.ts` 的根库里，与业务库物理分开。
 */

export type PipelineDb = {
  db: AppDb;
  sqlite: DatabaseSync;
  path: string;
  close(): void;
};

export type OpenDbOptions = {
  /** ':memory:' 用于测试。 */
  path: string;
  onMigration?: (version: number, applied: boolean) => void;
};

function ensureMigrationsTable(sqlite: DatabaseSync): void {
  sqlite.exec(
    'CREATE TABLE IF NOT EXISTS __migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);'
  );
}

function currentVersion(sqlite: DatabaseSync): number {
  const row = sqlite.prepare('SELECT MAX(version) AS version FROM __migrations;').get() as
    | { version: number | null }
    | undefined;
  return row?.version ?? 0;
}

/** 逐版应用业务迁移；重复打开是幂等的（已应用版本跳过）。 */
export function applyMigrations(sqlite: DatabaseSync, onMigration?: OpenDbOptions['onMigration']): number {
  ensureMigrationsTable(sqlite);
  const from = currentVersion(sqlite);
  for (const migration of MIGRATIONS) {
    if (migration.version <= from) continue;
    sqlite.exec('BEGIN');
    try {
      sqlite.exec(migration.sql);
      sqlite
        .prepare('INSERT INTO __migrations (version, applied_at) VALUES (?, ?);')
        .run(migration.version, Date.now());
      sqlite.exec('COMMIT');
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw new Error(`迁移 v${migration.version} 失败：${(error as Error).message}`);
    }
    onMigration?.(migration.version, true);
  }
  return currentVersion(sqlite);
}

/** 把已打开的 DatabaseSync 包装成 domain 层可用的 AppDb（不做业务迁移）。 */
export function createPipelineDb(sqlite: DatabaseSync, path = ':memory:'): PipelineDb {
  const base = drizzle(
    async (sql, params, method) => {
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
    },
    undefined,
    {}
  ) as unknown as SqliteRemoteDatabase<Record<string, unknown>>;

  return {
    // domain 层只依赖查询接口，服务端驱动不进入 src/，因此这里做一次窄化转换。
    db: base as unknown as AppDb,
    sqlite,
    path,
    close: () => sqlite.close(),
  };
}

/** 打开（或新建）一份业务库：作品、章节、修订、快照、成本。 */
export function openWorkDb(options: OpenDbOptions): PipelineDb {
  const inMemory = options.path === ':memory:';
  if (!inMemory) mkdirSync(dirname(options.path), { recursive: true });
  const sqlite = new DatabaseSync(inMemory ? ':memory:' : options.path);
  // WAL：读写并发不互相阻塞；进程被杀后已提交事务不丢。
  sqlite.exec('PRAGMA journal_mode = WAL;');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  sqlite.exec('PRAGMA busy_timeout = 5000;');
  applyMigrations(sqlite, options.onMigration);
  seedToolPolicies(sqlite);
  return createPipelineDb(sqlite, options.path);
}

function seedToolPolicies(sqlite: DatabaseSync): void {
  const now = Date.now();
  const stmt = sqlite.prepare(
    'INSERT INTO tool_policies (tool_name, mode, scope, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(tool_name) DO NOTHING;'
  );
  for (const policy of DEFAULT_TOOL_POLICIES) {
    stmt.run(policy.toolName, policy.mode, 'global', now);
  }
}
