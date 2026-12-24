import { randomBytes, scryptSync, timingSafeEqual, createHash, randomUUID } from 'node:crypto';

/**
 * 账号密码与会话 token。
 *
 * - 密码用 scrypt（内存硬，抗 GPU 爆破），每用户独立 salt，格式 `scrypt$N$r$p$salt$hash`；
 * - 会话 token 只存**哈希**（sha256），库泄露也拿不到可用 token；
 * - token 格式 `nf_<32 字节 base64url>`，`__Host-` 前缀由 Web 层加；
 * - 所有比较走 timingSafeEqual，避免侧信道。
 *
 * 自用 NAS 场景：不做邮件验证、不做找回密码，管理员直接重置。
 */

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 32;

export function hashPassword(password: string): string {
  if (password.length < 8) throw new Error('密码至少 8 位');
  const salt = randomBytes(16);
  const derived = scryptSync(password.normalize('NFKC'), salt, KEY_LEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, nRaw, rRaw, pRaw, saltRaw, hashRaw] = parts;
  const salt = Buffer.from(saltRaw, 'base64');
  const expected = Buffer.from(hashRaw, 'base64');
  const derived = scryptSync(password.normalize('NFKC'), salt, expected.length, {
    N: Number(nRaw),
    r: Number(rRaw),
    p: Number(pRaw),
  });
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

export type SessionToken = { token: string; tokenHash: string; expiresAt: number };

export function issueSessionToken(ttlDays = 30, now = Date.now()): SessionToken {
  const token = `nf_${randomBytes(32).toString('base64url')}`;
  return {
    token,
    tokenHash: hashToken(token),
    expiresAt: now + ttlDays * 24 * 60 * 60 * 1000,
  };
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${randomUUID().replace(/-/g, '').slice(0, 8)}`;
}

/** 用户名规则：3–32 位，字母数字下划线连字符；不允许纯数字（避免与 id 混淆）。 */
export function validateUsername(username: string): string | null {
  if (!/^[a-zA-Z0-9_-]{3,32}$/.test(username)) return '用户名需 3–32 位，仅字母数字下划线连字符';
  if (/^\d+$/.test(username)) return '用户名不能是纯数字';
  return null;
}

