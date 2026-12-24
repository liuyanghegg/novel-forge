import initSqlJs from 'sql.js';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS } from '@/db/migrations';

/** 用 sql.js 复现「旧版本数据库 → 逐版升级」的路径，断言结构与数据都不丢。 */
describe('数据库迁移 v1 → 最新', () => {
  it('逐版升级后旧数据保留、新列齐全', async () => {
    const SQL = await initSqlJs();
    const sqlite = new SQL.Database();
    const clean = (sql: string) => sql.replace(/CREATE VIRTUAL TABLE[\s\S]*?;/g, '');

    const first = MIGRATIONS.find((m) => m.version === 1);
    expect(first).toBeTruthy();
    sqlite.exec(clean(first!.sql));
    sqlite.exec(
      "INSERT INTO works (id, title, created_at, updated_at) VALUES ('w_old', '旧稿', 1, 1);"
    );

    for (const migration of MIGRATIONS) {
      if (migration.version <= 1) continue;
      sqlite.exec(clean(migration.sql));
    }

    const rows = sqlite.exec("SELECT id, title FROM works WHERE id = 'w_old';");
    expect(rows[0].values[0][1]).toBe('旧稿');

    const columns = sqlite.exec('PRAGMA table_info(works);')[0].values.map((row) => row[1]);
    for (const column of [
      'protagonist',
      'style_sample',
      'genre_pack_id',
      'goal',
      'goal_paused',
      'is_short',
    ]) {
      expect(columns).toContain(column);
    }

    const blueprintColumns = sqlite
      .exec('PRAGMA table_info(chapter_blueprints);')[0]
      .values.map((row) => row[1]);
    expect(blueprintColumns).toContain('entities_json');

    const maxVersion = Math.max(...MIGRATIONS.map((m) => m.version));
    expect(maxVersion).toBeGreaterThanOrEqual(14);
  });
});