// 服务端文件引用：数据库存可移植的逻辑路径，实际读写按当前数据目录解析。
// 兼容历史绝对路径，但绝不信任它们；避免从 A 恢复到 B 后仍读 A 的旧产物。
import { isAbsolute, resolve } from 'node:path';

export function resolveDataFile(root: string, stored: string): string {
  // 新数据只存 POSIX 逻辑路径。历史绝对路径只取与当前用户根匹配的尾部。
  const normalized = stored.replaceAll('\\', '/');
  const relativeToRoot = normalized.startsWith('./') ? normalized.slice(2) : normalized;
  const marker = '/users/';
  const index = relativeToRoot.indexOf(marker);
  const rel = index >= 0 ? `users/${relativeToRoot.slice(index + marker.length)}` : relativeToRoot;
  if (!rel || isAbsolute(rel) || rel.split('/').includes('..')) {
    throw new Error('非法的数据文件路径');
  }
  return resolve(root, rel);
}
