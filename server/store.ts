import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ROOT_MIGRATIONS, USER_MIGRATIONS } from './migrations';
import { hashPassword, hashToken, newId, verifyPassword } from './accounts';

/**
 * 根库（账号与会话）+ 每用户库（作品与作业）。
 *
 * 隔离方式：每个用户一个独立 SQLite 文件，跨用户查询在代码层面不存在。
 * 所有 `getUser*` 方法都要求传入 userId，且只打开 `<root>/users/<userId>/novel.db`。
 */

export type UserRole = 'admin' | 'user';

export type UserRecord = {
  id: string;
  username: string;
  role: UserRole;
  disabled: number;
  createdAt: number;
  updatedAt: number;
};

export type SessionRecord = {
  tokenHash: string;
  userId: string;
  expiresAt: number;
  lastSeenAt: number;
};

export class DataStore {
  readonly root: string;
  private readonly rootDb: DatabaseSync;

  constructor(root: string) {
    this.root = root;
    mkdirSync(join(root, 'users'), { recursive: true });
    this.rootDb = new DatabaseSync(join(root, 'root.db'));
    this.rootDb.exec('PRAGMA journal_mode = WAL;');
    this.rootDb.exec('PRAGMA foreign_keys = ON;');
    this.rootDb.exec('PRAGMA busy_timeout = 5000;');
    this.migrateRoot();
  }

  get rawRoot(): DatabaseSync {
    return this.rootDb;
  }

  close(): void {
    this.rootDb.close();
  }

  private migrateRoot(): void {
    this.rootDb.exec(
      'CREATE TABLE IF NOT EXISTS __root_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);'
    );
    const row = this.rootDb.prepare('SELECT MAX(version) AS version FROM __root_migrations;').get() as
      | { version: number | null }
      | undefined;
    const from = row?.version ?? 0;
    for (const migration of ROOT_MIGRATIONS) {
      if (migration.version <= from) continue;
      this.rootDb.exec('BEGIN');
      try {
        this.rootDb.exec(migration.sql);
        this.rootDb
          .prepare('INSERT INTO __root_migrations (version, applied_at) VALUES (?, ?);')
          .run(migration.version, Date.now());
        this.rootDb.exec('COMMIT');
      } catch (error) {
        this.rootDb.exec('ROLLBACK');
        throw new Error(`根库迁移 v${migration.version} 失败：${(error as Error).message}`);
      }
    }
  }

  // ---------- 账号 ----------

  countUsers(): number {
    const row = this.rootDb.prepare('SELECT COUNT(*) AS n FROM users;').get() as { n: number };
    return row.n;
  }

  createUser(input: { username: string; password: string; role?: UserRole }): UserRecord {
    const username = input.username.trim().toLowerCase();
    const exists = this.rootDb.prepare('SELECT id FROM users WHERE username = ?;').get(username);
    if (exists) throw new Error(`用户名已存在：${username}`);
    const id = newId('u');
    const now = Date.now();
    this.rootDb
      .prepare(
        'INSERT INTO users (id, username, password_hash, role, disabled, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?);'
      )
      .run(id, username, hashPassword(input.password), input.role ?? 'user', now, now);
    // 立刻建该用户的库目录与库文件，避免首次请求时才初始化（也便于备份脚本遍历）
    this.openUserDb(id).close();
    return { id, username, role: input.role ?? 'user', disabled: 0, createdAt: now, updatedAt: now };
  }

  getUserById(id: string): UserRecord | null {
    const row = this.rootDb
      .prepare('SELECT id, username, role, disabled, created_at, updated_at FROM users WHERE id = ?;')
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapUser(row) : null;
  }

  getUserByUsername(username: string): UserRecord | null {
    const row = this.rootDb
      .prepare(
        'SELECT id, username, role, disabled, created_at, updated_at FROM users WHERE username = ?;'
      )
      .get(username.trim().toLowerCase()) as Record<string, unknown> | undefined;
    return row ? mapUser(row) : null;
  }

  listUsers(): UserRecord[] {
    const rows = this.rootDb
      .prepare('SELECT id, username, role, disabled, created_at, updated_at FROM users ORDER BY created_at ASC;')
      .all() as Record<string, unknown>[];
    return rows.map(mapUser);
  }

  /** 校验密码；成功返回用户，失败返回 null（不区分「用户不存在」与「密码错」，防枚举）。 */
  authenticate(username: string, password: string): UserRecord | null {
    const row = this.rootDb
      .prepare('SELECT id, username, password_hash, role, disabled, created_at, updated_at FROM users WHERE username = ?;')
      .get(username.trim().toLowerCase()) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (Number(row.disabled) === 1) return null;
    if (!verifyPassword(password, String(row.password_hash))) return null;
    return mapUser(row);
  }

  setPassword(userId: string, password: string): void {
    this.rootDb
      .prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?;')
      .run(hashPassword(password), Date.now(), userId);
    // 改密后踢掉所有会话
    this.rootDb.prepare('DELETE FROM sessions WHERE user_id = ?;').run(userId);
  }

  setDisabled(userId: string, disabled: boolean): void {
    this.rootDb
      .prepare('UPDATE users SET disabled = ?, updated_at = ? WHERE id = ?;')
      .run(disabled ? 1 : 0, Date.now(), userId);
    if (disabled) this.rootDb.prepare('DELETE FROM sessions WHERE user_id = ?;').run(userId);
  }

  deleteUser(userId: string): void {
    this.rootDb.prepare('DELETE FROM sessions WHERE user_id = ?;').run(userId);
    this.rootDb.prepare('DELETE FROM users WHERE id = ?;').run(userId);
    // 库文件保留（防误删），由运维脚本清理；这里只解除账号
  }

  // ---------- 用户模型配置 ----------

  listUserProviders(userId: string): {
    id: string; name: string; kind: string; baseUrl: string | null; model: string;
    contextWindow: number | null; maxOutputTokens: number | null; isActive: number;
    apiKeyMasked: string; roleModels: Record<string, string>;
  }[] {
    const sqlite = this.openUserDb(userId);
    try {
      const rows = sqlite.prepare('SELECT * FROM user_providers ORDER BY updated_at DESC;').all() as Record<string, unknown>[];
      return rows.map((row) => ({
        id: String(row.id),
        name: String(row.name),
        kind: String(row.kind),
        baseUrl: row.base_url === null ? null : String(row.base_url),
        model: String(row.model),
        contextWindow: row.context_window === null ? null : Number(row.context_window),
        maxOutputTokens: row.max_output_tokens === null ? null : Number(row.max_output_tokens),
        isActive: Number(row.is_active),
        apiKeyMasked: maskKey(String(row.api_key)),
        roleModels: parseRoleModels(row.role_models_json),
      }));
    } finally {
      sqlite.close();
    }
  }

  /** 取用户生效的 provider 的完整信息（含明文 Key，仅供内部构造 session 用，绝不返回给前端）。 */
  getActiveUserProvider(userId: string): {
    id: string; name: string; kind: string; baseUrl: string | null; model: string; apiKey: string;
    contextWindow: number | null; maxOutputTokens: number | null; roleModels: Record<string, string>;
  } | null {
    const sqlite = this.openUserDb(userId);
    try {
      const row = sqlite.prepare('SELECT * FROM user_providers WHERE is_active = 1 ORDER BY updated_at DESC LIMIT 1;').get() as
        | Record<string, unknown> | undefined;
      if (!row) return null;
      return {
        id: String(row.id),
        name: String(row.name),
        kind: String(row.kind),
        baseUrl: row.base_url === null ? null : String(row.base_url),
        model: String(row.model),
        apiKey: String(row.api_key),
        contextWindow: row.context_window === null ? null : Number(row.context_window),
        maxOutputTokens: row.max_output_tokens === null ? null : Number(row.max_output_tokens),
        roleModels: parseRoleModels(row.role_models_json),
      };
    } finally {
      sqlite.close();
    }
  }

  saveUserProvider(
    userId: string,
    input: {
      name: string; kind: string; baseUrl?: string; model: string; apiKey: string;
      contextWindow?: number; maxOutputTokens?: number; roleModels?: Record<string, string>;
    }
  ): { id: string } {
    const sqlite = this.openUserDb(userId);
    const id = newId('up');
    const now = Date.now();
    try {
      sqlite.exec('BEGIN');
      try {
        // 新配置即激活，旧的都置为非激活
        sqlite.prepare('UPDATE user_providers SET is_active = 0, updated_at = ?').run(now);
        sqlite
          .prepare(
            `INSERT INTO user_providers (id, name, kind, base_url, model, api_key, context_window, max_output_tokens, role_models_json, is_active, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?);`
          )
          .run(
            id,
            input.name.trim(),
            input.kind,
            input.baseUrl?.trim() || null,
            input.model.trim(),
            input.apiKey.trim(),
            input.contextWindow ?? null,
            input.maxOutputTokens ?? null,
            input.roleModels && Object.keys(input.roleModels).length > 0
              ? JSON.stringify(input.roleModels)
              : null,
            now,
            now
          );
        sqlite.exec('COMMIT');
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
      return { id };
    } finally {
      sqlite.close();
    }
  }

  deleteUserProvider(userId: string, providerId: string): void {
    const sqlite = this.openUserDb(userId);
    try {
      sqlite.prepare('DELETE FROM user_providers WHERE id = ?').run(providerId);
    } finally {
      sqlite.close();
    }
  }

  // ---------- 会话 ----------

  createSession(userId: string, tokenHash: string, expiresAt: number, userAgent?: string): void {
    const now = Date.now();
    this.rootDb
      .prepare(
        'INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at, user_agent) VALUES (?, ?, ?, ?, ?, ?);'
      )
      .run(tokenHash, userId, now, expiresAt, now, userAgent ?? null);
  }

  getSession(token: string): SessionRecord | null {
    const tokenHash = hashToken(token);
    const row = this.rootDb
      .prepare('SELECT token_hash, user_id, expires_at, last_seen_at FROM sessions WHERE token_hash = ?;')
      .get(tokenHash) as Record<string, unknown> | undefined;
    if (!row) return null;
    const expiresAt = Number(row.expires_at);
    if (expiresAt <= Date.now()) {
      this.rootDb.prepare('DELETE FROM sessions WHERE token_hash = ?;').run(tokenHash);
      return null;
    }
    this.rootDb
      .prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?;')
      .run(Date.now(), tokenHash);
    return {
      tokenHash,
      userId: String(row.user_id),
      expiresAt,
      lastSeenAt: Number(row.last_seen_at),
    };
  }

  deleteSession(token: string): void {
    this.rootDb.prepare('DELETE FROM sessions WHERE token_hash = ?;').run(hashToken(token));
  }

  deleteUserSessions(userId: string): void {
    this.rootDb.prepare('DELETE FROM sessions WHERE user_id = ?;').run(userId);
  }

  purgeExpiredSessions(now = Date.now()): number {
    const result = this.rootDb.prepare('DELETE FROM sessions WHERE expires_at <= ?;').run(now);
    return Number(result.changes ?? 0);
  }

  // ---------- 每用户库 ----------

  userDbPath(userId: string): string {
    if (!/^u_[a-z0-9]+$/i.test(userId)) throw new Error('非法 userId');
    return join(this.root, 'users', userId, 'novel.db');
  }

  /** 用户根目录：data/users/<userId>/ */
  userRoot(userId: string): string {
    if (!/^u_[a-z0-9]+$/i.test(userId)) throw new Error('非法 userId');
    return join(this.root, 'users', userId);
  }

  userJobsDir(userId: string): string {
    return join(this.userRoot(userId), 'jobs');
  }

  openUserDb(userId: string): DatabaseSync {
    const path = this.userDbPath(userId);
    mkdirSync(dirname(path), { recursive: true });
    const sqlite = new DatabaseSync(path);
    sqlite.exec('PRAGMA journal_mode = WAL;');
    sqlite.exec('PRAGMA foreign_keys = ON;');
    sqlite.exec('PRAGMA busy_timeout = 5000;');
    this.migrateUser(sqlite);
    return sqlite;
  }

  private migrateUser(sqlite: DatabaseSync): void {
    sqlite.exec(
      'CREATE TABLE IF NOT EXISTS __user_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);'
    );
    const row = sqlite.prepare('SELECT MAX(version) AS version FROM __user_migrations;').get() as
      | { version: number | null }
      | undefined;
    const from = row?.version ?? 0;
    for (const migration of USER_MIGRATIONS) {
      if (migration.version <= from) continue;
      sqlite.exec('BEGIN');
      try {
        sqlite.exec(migration.sql);
        sqlite
          .prepare('INSERT INTO __user_migrations (version, applied_at) VALUES (?, ?);')
          .run(migration.version, Date.now());
        sqlite.exec('COMMIT');
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw new Error(`用户库迁移 v${migration.version} 失败：${(error as Error).message}`);
      }
    }
  }
}

function maskKey(key: string): string {
  if (key.length <= 8) return '****';
  return `${key.slice(0, 3)}…${key.slice(-4)}`;
}

function mapUser(row: Record<string, unknown>): UserRecord {
  return {
    id: String(row.id),
    username: String(row.username),
    role: String(row.role) as UserRole,
    disabled: Number(row.disabled),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function parseRoleModels(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'string') return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [role, model] of Object.entries(parsed || {})) {
      if (typeof model === 'string' && model.trim()) out[role] = model.trim();
    }
    return out;
  } catch {
    return {};
  }
}
