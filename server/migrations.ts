/**
 * 服务端数据分层：
 *
 * ```
 * data/
 *   root.db                 # 账号与会话（仅服务端知道）
 *   users/<userId>/novel.db # 该用户的作品、作业、事件（按用户物理隔离）
 *   users/<userId>/jobs/<jobId>/  # 每次作业流水线的独立库 + 检查点 + 导出
 * ```
 *
 * 隔离策略：**一个用户一个库文件**。跨用户查询在代码里根本不存在，
 * 不依赖 WHERE user_id = ? 这种容易漏写的软隔离。
 */
export type RootMigration = { version: number; name: string; sql: string };

export const ROOT_MIGRATIONS: RootMigration[] = [
  {
    version: 1,
    name: 'users + sessions',
    sql: `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  user_agent TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
`,
  },
  {
    version: 2,
    name: 'feedback',
    sql: `
-- 反馈：用户在控制台里提交的意见。跨账号可见（管理员处理），因此放在根库而不是用户库。
CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  username TEXT NOT NULL,
  category TEXT NOT NULL,          -- bug / ux / content / feature / other
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  -- 关联对象（可选）：哪本书、哪一章、哪个作业
  work_id TEXT,
  chapter_idx INTEGER,
  job_id TEXT,
  page TEXT,                       -- 提交时所在页面
  -- 去重指纹：同用户 + 同分类 + 标题归一化后的 hash
  fingerprint TEXT NOT NULL,
  status TEXT NOT NULL,            -- open / triaged / accepted / fixed / rejected / duplicate
  severity TEXT,                   -- low / medium / high / critical（巡检判定）
  verdict TEXT,                    -- 巡检结论（JSON：可采纳/不可采纳 + 理由 + 证据）
  reply TEXT,                      -- 给用户的回复
  duplicate_of TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  triaged_at INTEGER,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_feedback_status ON feedback(status, created_at);
CREATE INDEX IF NOT EXISTS idx_feedback_fp ON feedback(fingerprint);
CREATE INDEX IF NOT EXISTS idx_feedback_user ON feedback(user_id, created_at);

-- 反馈的处理轨迹：谁在什么时候做了什么（自动巡检 / 人工）
CREATE TABLE IF NOT EXISTS feedback_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  feedback_id TEXT NOT NULL,
  actor TEXT NOT NULL,             -- auto / admin:<username>
  action TEXT NOT NULL,            -- created / triaged / accepted / fixed / rejected / duplicate / replied
  message TEXT,
  payload_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_feedback_events_fb ON feedback_events(feedback_id, created_at);
`,
  },
  {
    version: 3,
    name: 'feedback attachments',
    sql: `
-- 反馈附件（截图）：只存元数据，文件落在 <dataDir>/feedback/<feedbackId>/<file>
CREATE TABLE IF NOT EXISTS feedback_attachments (
  id TEXT PRIMARY KEY,
  feedback_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  storage_path TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_feedback_attachments_fb ON feedback_attachments(feedback_id);
`,
  },
  {
    version: 4,
    name: 'feedback repair dispatch',
    sql: `
-- 修复派发：accepted 之后要有人真的接手，而不是停在队列里。
-- 状态机：pending -> dispatched（已建外部工单）/ no_channel（未配置派发通道）
--          -> claimed（有人认领）/ done（已修复回写）
ALTER TABLE feedback ADD COLUMN fix_state TEXT NOT NULL DEFAULT '';
ALTER TABLE feedback ADD COLUMN fix_ref TEXT NOT NULL DEFAULT '';
ALTER TABLE feedback ADD COLUMN fix_url TEXT NOT NULL DEFAULT '';
ALTER TABLE feedback ADD COLUMN fix_owner TEXT NOT NULL DEFAULT '';
ALTER TABLE feedback ADD COLUMN fix_dispatched_at INTEGER;
ALTER TABLE feedback ADD COLUMN fix_claimed_at INTEGER;
ALTER TABLE feedback ADD COLUMN fix_error TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_feedback_fix_state ON feedback(fix_state);
`,
  },
  {
    version: 5,
    name: 'feedback autofix attempts',
    sql: `
-- 项目内 AI 自动修复：记录尝试次数与修复摘要。
ALTER TABLE feedback ADD COLUMN fix_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE feedback ADD COLUMN fix_summary TEXT NOT NULL DEFAULT '';
`,
  },
  {
    version: 6,
    name: 'feedback autofix claim lease',
    sql: `
-- 定时任务消费时用租约防并发：claimed_by_worker + lease_until。
ALTER TABLE feedback ADD COLUMN fix_lease_until INTEGER;
ALTER TABLE feedback ADD COLUMN fix_worker TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_feedback_fix_lease ON feedback(fix_state, fix_lease_until);
`,
  },
  {
    version: 7,
    name: 'feedback autofix assessment',
    sql: `
-- 两阶段自动修复：先由模型读代码评估（是否能改/是否该改/怎么改），
-- 评估结论反馈给用户后，再决定是否调用 opencode 实际修改。
ALTER TABLE feedback ADD COLUMN fix_plan TEXT NOT NULL DEFAULT '';
ALTER TABLE feedback ADD COLUMN fix_feasible INTEGER;
`,
  },
];

/** 每个用户库里的表（作品 + 作业）。 */
export type UserMigration = { version: number; name: string; sql: string };

export const USER_MIGRATIONS: UserMigration[] = [
  {
    version: 1,
    name: 'works',
    sql: `
CREATE TABLE IF NOT EXISTS user_works (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  genre TEXT,
  premise TEXT,
  model TEXT NOT NULL,
  target_words INTEGER NOT NULL DEFAULT 1000,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
`,
  },
  {
    version: 2,
    name: 'jobs',
    sql: `
CREATE TABLE IF NOT EXISTS server_jobs (
  id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL,
  work_title TEXT NOT NULL,
  genre TEXT,
  premise TEXT,
  target_words INTEGER NOT NULL DEFAULT 1000,
  chapters INTEGER NOT NULL DEFAULT 1,
  plan_first INTEGER NOT NULL DEFAULT 0,
  model TEXT NOT NULL,
  status TEXT NOT NULL,
  stop_reason TEXT,
  error TEXT,
  total_output_tokens INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  heartbeat_at INTEGER,
  base_dir TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_server_jobs_status ON server_jobs(status, created_at);
CREATE INDEX IF NOT EXISTS idx_server_jobs_work ON server_jobs(work_id, created_at);

CREATE TABLE IF NOT EXISTS server_job_chapters (
  job_id TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  status TEXT NOT NULL,
  words INTEGER,
  attempts INTEGER,
  duration_ms INTEGER,
  output_tokens INTEGER,
  failure TEXT,
  revision_id TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (job_id, chapter_id)
);

CREATE TABLE IF NOT EXISTS server_job_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  message TEXT,
  payload_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_server_job_events_job ON server_job_events(job_id, seq);
`,
  },
  {
    version: 3,
    name: 'user_providers',
    sql: `
-- 每个用户的模型配置：端点 / 协议 / 模型 / Key / 上下文 / 输出上限。
-- Key 单独存一次，脱敏返回，不写日志。
CREATE TABLE IF NOT EXISTS user_providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,                -- openai / compatible / anthropic / gemini
  base_url TEXT,
  model TEXT NOT NULL,
  api_key TEXT NOT NULL,
  context_window INTEGER,
  max_output_tokens INTEGER,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
`,
  },
  {
    version: 4,
    name: 'job_step_mode',
    sql: `
ALTER TABLE server_jobs ADD COLUMN step_mode INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    version: 5,
    name: 'work_trash',
    sql: `
ALTER TABLE user_works ADD COLUMN trashed_at INTEGER;
`,
  },
  {
    version: 6,
    name: 'provider_role_models',
    sql: `
ALTER TABLE user_providers ADD COLUMN role_models_json TEXT;
`,
  },
  {
    version: 7,
    name: 'parallel_planning',
    sql: `
ALTER TABLE server_jobs ADD COLUMN parallel_planning INTEGER NOT NULL DEFAULT 0;
ALTER TABLE server_jobs ADD COLUMN plan_buffer INTEGER NOT NULL DEFAULT 5;
`,
  },
];
