import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CheckpointStore } from '@/domain/services/checkpoint';

/**
 * 文件系统检查点存储（唯一实现）。
 * URI 统一存「逻辑路径」`checkpoints/<id>.json`，读取时做严格路径校验，
 * 避免历史绝对路径或 `..` 越权读取数据目录外的文件。
 */
export function createFsCheckpointStore(root: string): CheckpointStore {
  const resolveCheckpoint = (uri: string): string => {
    const relative = uri.replaceAll('\\', '/').split('checkpoints/').at(-1);
    if (!relative || relative.includes('..') || relative.includes('/')) {
      throw new Error('非法的检查点文件路径');
    }
    return relative;
  };
  return {
    async write(id, json) {
      await mkdir(root, { recursive: true });
      const path = join(root, `${id}.json`);
      await writeFile(path, json, 'utf8');
      return { uri: `checkpoints/${id}.json`, size: json.length };
    },
    async read(uri) {
      return readFile(join(root, resolveCheckpoint(uri)), 'utf8');
    },
    async remove(uri) {
      await rm(join(root, resolveCheckpoint(uri)), { force: true });
    },
  };
}