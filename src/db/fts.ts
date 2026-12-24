import { logger } from '@/lib/logger';

/**
 * notes 的 FTS5 索引。expo-sqlite 在 Android 上默认编译了 SQLITE_ENABLE_FTS5，
 * 但 Web/sql.js 没有，所以这里全部 try/catch，失败只降级不阻断启动。
 * 中文用 trigram 分词，查询至少 3 个字符。
 */
export type FtsCapableSqlite = {
  execAsync: (sql: string) => Promise<unknown>;
  getFirstAsync: <T>(sql: string) => Promise<T | null>;
};

export const NOTES_FTS_TABLE = 'notes_fts';
export const NOTES_FTS_MIN_QUERY = 3;

export async function ensureNotesFts(sqlite: FtsCapableSqlite): Promise<boolean> {
  try {
    await sqlite.execAsync(
      `CREATE VIRTUAL TABLE IF NOT EXISTS ${NOTES_FTS_TABLE} USING fts5(note_id UNINDEXED, work_id UNINDEXED, content, tokenize='trigram')`
    );
    await sqlite.execAsync(
      `CREATE TRIGGER IF NOT EXISTS notes_fts_ai AFTER INSERT ON notes BEGIN
         INSERT INTO ${NOTES_FTS_TABLE}(note_id, work_id, content) VALUES (new.id, new.work_id, new.content);
       END;`
    );
    await sqlite.execAsync(
      `CREATE TRIGGER IF NOT EXISTS notes_fts_ad AFTER DELETE ON notes BEGIN
         DELETE FROM ${NOTES_FTS_TABLE} WHERE note_id = old.id;
       END;`
    );
    await sqlite.execAsync(
      `CREATE TRIGGER IF NOT EXISTS notes_fts_au AFTER UPDATE ON notes BEGIN
         DELETE FROM ${NOTES_FTS_TABLE} WHERE note_id = old.id;
         INSERT INTO ${NOTES_FTS_TABLE}(note_id, work_id, content) VALUES (new.id, new.work_id, new.content);
       END;`
    );

    const row = await sqlite.getFirstAsync<{ c: number }>(`SELECT count(*) AS c FROM ${NOTES_FTS_TABLE}`);
    if ((row?.c ?? 0) === 0) {
      await sqlite.execAsync(
        `INSERT INTO ${NOTES_FTS_TABLE}(note_id, work_id, content) SELECT id, work_id, content FROM notes`
      );
    }
    return true;
  } catch (error) {
    logger.warn('db', 'FTS5 不可用，检索回退 LIKE', {
      message: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}