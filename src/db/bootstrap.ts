import { getDb, getSQLite } from './client';
import { registerCoreTools } from '@/agent/tools/defs';
import { seedPrompts } from '@/domain/prompts/loader';
import { logger } from '@/lib/logger';
import { migrate, type MigrateResult } from './migrate';
import { ensureNotesFts } from './fts';

let ready: Promise<MigrateResult> | null = null;

export function ensureDb(): Promise<MigrateResult> {
  if (!ready) {
    registerCoreTools();
    ready = migrate(getSQLite())
      .then(async (result) => {
        await seedPrompts(getDb());
        const ftsReady = await ensureNotesFts(getSQLite());
        logger.info('db', '数据库就绪', {
          from: result.from,
          to: result.to,
          applied: result.applied,
          fts: ftsReady,
        });
        return result;
      })
      .catch((error: unknown) => {
        logger.error('db', '数据库迁移失败', {
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack?.slice(0, 1200) : undefined,
        });
        ready = null;
        throw error;
      });
  }
  return ready;
}
