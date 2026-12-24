import { randomBytes } from 'node:crypto';

/** 服务端 ID：前缀 + 时间戳 + 随机，可读且不易撞。 */
export function newServerId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${randomBytes(4).toString('hex')}`;
}