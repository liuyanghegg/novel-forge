import type { AppDb } from '@/db/client';
import {
  restorePayload,
  snapshotWorkTables,
  type CheckpointPayload,
  type RestoreResult,
} from './checkpoint';

/** 本地备份：把一本书相关的所有表导成一个 JSON 字符串。 */
export async function exportBackup(db: AppDb, workId: string): Promise<string> {
  const tables = await snapshotWorkTables(db, workId);
  const payload: CheckpointPayload = {
    version: 1,
    workId,
    createdAt: Date.now(),
    tables,
  };
  return JSON.stringify(payload, null, 2);
}

/** 导入备份：结构校验后整段恢复（同 workId 会被覆盖）。 */
export async function importBackup(db: AppDb, json: string): Promise<RestoreResult> {
  let payload: CheckpointPayload;
  try {
    payload = JSON.parse(json) as CheckpointPayload;
  } catch {
    throw new Error('备份文件不是合法 JSON');
  }
  if (!payload || payload.version !== 1) throw new Error('备份文件版本不支持');
  if (!payload.workId || !payload.tables) throw new Error('备份文件结构不正确');
  return restorePayload(db, payload);
}