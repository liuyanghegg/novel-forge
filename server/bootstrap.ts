import { randomBytes } from 'node:crypto';
import type { DataStore } from './store';

/**
 * 首次启动引导：没有账号时自动创建一个管理员。
 *
 * - 密码来自 `ADMIN_PASSWORD`；未配置则随机生成 16 位并**只打印一次**（不落库、不写日志文件）；
 * - 之后管理员用该账号登录，在「账号」页为其他使用者建号；
 * - 不做邮件/找回密码：NAS 自用场景，管理员直接重置。
 */
export type BootstrapResult = {
  created: boolean;
  username: string;
  password?: string;
};

export function bootstrapAdmin(
  store: DataStore,
  options: { username: string; password?: string }
): BootstrapResult {
  if (store.countUsers() > 0) {
    return { created: false, username: options.username };
  }
  const password = options.password && options.password.length >= 8 ? options.password : generatePassword();
  store.createUser({ username: options.username, password, role: 'admin' });
  return {
    created: true,
    username: options.username,
    // 只有随机生成时才回显；显式配置的密码不打印（避免日志泄露）
    password: options.password ? undefined : password,
  };
}

function generatePassword(): string {
  // 去掉易混淆字符（0/O/1/l/I），方便在 NAS 屏上手动抄写
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = randomBytes(16);
  let out = '';
  for (const byte of bytes) out += alphabet[byte % alphabet.length];
  return out;
}