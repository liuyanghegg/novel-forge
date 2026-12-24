import type { SQLiteDatabase } from 'expo-sqlite';
import { DEFAULT_TOOL_POLICIES, MIGRATIONS } from './migrations';

export type MigrateResult = { from: number; to: number; applied: number[] };

export async function migrate(sqlite: SQLiteDatabase): Promise<MigrateResult> {
  await sqlite.execAsync('PRAGMA journal_mode = WAL;');
  await sqlite.execAsync('PRAGMA foreign_keys = ON;');
  await sqlite.execAsync(
    'CREATE TABLE IF NOT EXISTS __migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);'
  );

  const row = await sqlite.getFirstAsync<{ version: number | null }>(
    'SELECT MAX(version) AS version FROM __migrations;'
  );
  const from = row?.version ?? 0;
  const applied: number[] = [];

  for (const migration of MIGRATIONS) {
    if (migration.version <= from) continue;
    await sqlite.withTransactionAsync(async () => {
      await sqlite.execAsync(migration.sql);
      await sqlite.runAsync('INSERT INTO __migrations (version, applied_at) VALUES (?, ?);', [
        migration.version,
        Date.now(),
      ]);
    });
    applied.push(migration.version);
  }

  await seedToolPolicies(sqlite);

  return { from, to: Math.max(from, ...MIGRATIONS.map((m) => m.version)), applied };
}

async function seedToolPolicies(sqlite: SQLiteDatabase): Promise<void> {
  const now = Date.now();
  for (const policy of DEFAULT_TOOL_POLICIES) {
    await sqlite.runAsync(
      'INSERT INTO tool_policies (tool_name, mode, scope, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(tool_name) DO NOTHING;',
      [policy.toolName, policy.mode, 'global', now]
    );
  }
}