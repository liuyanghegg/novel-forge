import { timingSafeEqual } from 'node:crypto';

/**
 * 单 token 鉴权（自用场景足够）。
 * - 未配置 SERVER_TOKEN → 服务拒绝启动（不裸奔），由 index.ts 保证；
 * - 常量时间比较，避免长度/前缀侧信道；
 * - 探活 `/api/health` 需要 token，`/api/ping` 不需要（只回 ok，不含任何库信息）。
 */
export type AuthResult = { ok: true } | { ok: false; reason: string };

export function checkAuth(
  header: string | undefined,
  expected: string | undefined
): AuthResult {
  if (!expected) return { ok: false, reason: 'server token 未配置' };
  if (!header) return { ok: false, reason: '缺少 Authorization 头' };
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return { ok: false, reason: 'Authorization 必须是 Bearer <token>' };
  const provided = Buffer.from(match[1]);
  const wanted = Buffer.from(expected);
  if (provided.length !== wanted.length) return { ok: false, reason: 'token 不匹配' };
  if (!timingSafeEqual(provided, wanted)) return { ok: false, reason: 'token 不匹配' };
  return { ok: true };
}