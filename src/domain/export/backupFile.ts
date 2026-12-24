import * as DocumentPicker from 'expo-document-picker';
import { EncodingType, Paths, readAsStringAsync, writeAsStringAsync } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import type { AppDb } from '@/db/client';
import { exportBackup, importBackup } from '@/domain/services/backup';
import { exportFileName } from './text';
import type { RestoreResult } from '@/domain/services/checkpoint';

export type BackupShareResult = { path: string; shared: boolean };

/** 导出本书 JSON 备份并打开分享面板。 */
export async function shareBackup(db: AppDb, workId: string, title: string): Promise<BackupShareResult> {
  const json = await exportBackup(db, workId);
  const dir = Paths.cache.uri.replace(/\/$/, '');
  const path = `${dir}/${exportFileName(`${title}-备份`, 'json')}`;
  await writeAsStringAsync(path, json, { encoding: EncodingType.UTF8 });
  const available = await Sharing.isAvailableAsync();
  if (available) {
    await Sharing.shareAsync(path, { mimeType: 'application/json', dialogTitle: '备份到' });
  }
  return { path, shared: available };
}

/** 选一个 JSON 备份文件并恢复；用户取消返回 null。 */
export async function pickAndImportBackup(db: AppDb): Promise<RestoreResult | null> {
  const picked = await DocumentPicker.getDocumentAsync({ type: 'application/json' });
  if (picked.canceled || !picked.assets[0]) return null;
  const json = await readAsStringAsync(picked.assets[0].uri, {
    encoding: EncodingType.UTF8,
  });
  return importBackup(db, json);
}