import * as FileSystem from 'expo-file-system/legacy';
import type { CheckpointStore } from './checkpoint';

const CHECKPOINT_DIR = 'checkpoints';

async function ensureDir(): Promise<string> {
  const root = FileSystem.documentDirectory;
  if (!root) throw new Error('文件系统不可用，无法写入检查点');
  const dir = `${root}${CHECKPOINT_DIR}/`;
  const info = await FileSystem.getInfoAsync(dir);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  }
  return dir;
}

export function createFileCheckpointStore(): CheckpointStore {
  return {
    async write(id, json) {
      const dir = await ensureDir();
      const uri = `${dir}${id}.json`;
      await FileSystem.writeAsStringAsync(uri, json);
      return { uri, size: json.length };
    },
    async read(uri) {
      return FileSystem.readAsStringAsync(uri);
    },
    async remove(uri) {
      try {
        await FileSystem.deleteAsync(uri, { idempotent: true });
      } catch {
        // 文件已不存在时无需处理
      }
    },
  };
}