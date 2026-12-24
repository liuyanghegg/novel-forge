import { EncodingType, Paths, writeAsStringAsync } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import type { AppDb } from '@/db/client';
import { exportChapter, exportWork, type ExportedFile, type ExportFormat } from './exportWork';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Uint8Array → base64（RN 没有 btoa，自己实现，可单测）。 */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += ALPHABET[b0 >> 2];
    out += ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
    out += i + 1 < bytes.length ? ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)] : '=';
    out += i + 2 < bytes.length ? ALPHABET[b2 & 0x3f] : '=';
  }
  return out;
}

export type ShareResult = { path: string; shared: boolean };

/** 导出并调系统分享；返回落盘路径（分享不可用时也保留文件）。 */
export async function shareExport(
  db: AppDb,
  workId: string,
  format: ExportFormat
): Promise<ShareResult> {
  return saveAndShare(await exportWork(db, workId, format));
}

export async function shareChapterExport(
  db: AppDb,
  chapterId: string,
  format: ExportFormat
): Promise<ShareResult> {
  return saveAndShare(await exportChapter(db, chapterId, format));
}

async function saveAndShare(file: ExportedFile): Promise<ShareResult> {
  const dir = Paths.cache.uri.replace(/\/$/, '');
  const path = `${dir}/${file.name}`;

  if (file.bytes) {
    await writeAsStringAsync(path, bytesToBase64(file.bytes), {
      encoding: EncodingType.Base64,
    });
  } else {
    await writeAsStringAsync(path, file.text ?? '', {
      encoding: EncodingType.UTF8,
    });
  }

  const available = await Sharing.isAvailableAsync();
  if (available) {
    await Sharing.shareAsync(path, { mimeType: file.mime, dialogTitle: '导出到' });
  }
  return { path, shared: available };
}