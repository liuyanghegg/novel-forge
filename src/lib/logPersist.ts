import * as FileSystem from 'expo-file-system/legacy';
import type { LogEntry } from './logger';

const MAX_BYTES = 256 * 1024;

function logsDir(): string | null {
  const root = FileSystem.documentDirectory;
  return root ? `${root}logs/` : null;
}

async function ensureDir(dir: string): Promise<void> {
  const info = await FileSystem.getInfoAsync(dir);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  }
}

/** warn/error 级别同步落盘，崩溃后仍能查到原因。 */
export function createFileLogSink(): (entry: LogEntry) => void {
  let queue: LogEntry[] = [];
  let flushing = false;

  const flush = async (): Promise<void> => {
    if (flushing || queue.length === 0) return;
    flushing = true;
    const batch = queue;
    queue = [];

    try {
      const dir = logsDir();
      if (!dir) return;
      await ensureDir(dir);
      const uri = `${dir}app.log`;
      let existing = '';
      try {
        existing = await FileSystem.readAsStringAsync(uri);
      } catch {
        existing = '';
      }
      const appended = `${batch.map((entry) => JSON.stringify(entry)).join('\n')}\n`;
      const next = (existing + appended).slice(-MAX_BYTES);
      await FileSystem.writeAsStringAsync(uri, next);
    } catch {
      // 日志落盘失败时静默，避免影响写作流程
    } finally {
      flushing = false;
      if (queue.length > 0) void flush();
    }
  };

  return (entry) => {
    queue.push(entry);
    void flush();
  };
}

export async function readLogFile(): Promise<string> {
  const dir = logsDir();
  if (!dir) return '';
  try {
    return await FileSystem.readAsStringAsync(`${dir}app.log`);
  } catch {
    return '';
  }
}

export async function exportLogsToFile(
  content: string
): Promise<{ uri: string; bytes: number; shared: boolean } | null> {
  const name = `novelforge-logs-${Date.now()}.log`;
  try {
    const permission = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
    if (permission.granted) {
      const fileUri = await FileSystem.StorageAccessFramework.createFileAsync(
        permission.directoryUri,
        name,
        'text/plain'
      );
      await FileSystem.StorageAccessFramework.writeAsStringAsync(fileUri, content);
      return { uri: permission.directoryUri + name, bytes: content.length, shared: true };
    }
  } catch {
    // 用户拒绝或设备不支持 SAF 时回退到应用目录
  }
  const root = FileSystem.documentDirectory;
  if (!root) return null;
  const dir = `${root}exports/`;
  await ensureDir(dir);
  const uri = `${dir}${name}`;
  await FileSystem.writeAsStringAsync(uri, content);
  return { uri, bytes: content.length, shared: false };
}