import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DataStore } from './store';

/**
 * 反馈系统：用户提交意见 → 自动巡检判定 → 可采纳的修复并回复，不可采纳的给理由驳回。
 *
 * 状态机：
 *   open ──triaged──> accepted ──fixed──> (closed)
 *     │                  └────────rejected
 *     ├──duplicate（指向已有条目）
 *     └──rejected（理由明确）
 *
 * 存储放在根库（root.db）：反馈是**跨账号**的运营数据，管理员要看全部；
 * 反馈页是公共板块，列表默认返回全部条目；只有显式按 user_id 查询时才过滤个人列表。
 */

export type FeedbackCategory = 'bug' | 'ux' | 'content' | 'feature' | 'other';
export type FeedbackStatus = 'open' | 'triaged' | 'accepted' | 'fixed' | 'rejected' | 'duplicate';
export type FeedbackSeverity = 'low' | 'medium' | 'high' | 'critical';

export type FeedbackRecord = {
  id: string;
  userId: string;
  username: string;
  category: FeedbackCategory;
  title: string;
  body: string;
  workId: string | null;
  chapterIdx: number | null;
  jobId: string | null;
  page: string | null;
  fingerprint: string;
  status: FeedbackStatus;
  severity: FeedbackSeverity | null;
  /** 巡检结论：可采纳与否 + 理由 + 证据 */
  verdict: FeedbackVerdict | null;
  reply: string | null;
  duplicateOf: string | null;
  createdAt: number;
  updatedAt: number;
  triagedAt: number | null;
  resolvedAt: number | null;
  /** 修复派发：'' | pending | dispatched | no_channel | claimed | done */
  fixState: string;
  fixRef: string;
  fixUrl: string;
  fixOwner: string;
  fixDispatchedAt: number | null;
  fixClaimedAt: number | null;
  fixError: string;
  fixAttempts: number;
  fixSummary: string;
  fixWorker: string;
  fixLeaseUntil: number | null;
};

export type FeedbackVerdict = {
  actionable: boolean;
  severity: FeedbackSeverity;
  /** 判定理由（要能说服人） */
  reason: string;
  /** 支撑证据：命中的规则、复现步骤、相关代码位置 */
  evidence: string[];
  /** 建议的处理方式 */
  suggestion?: string;
  /** 判定来源：model / fallback：模型不可用时的规则兜底 */
  note?: string;
  /** 模型认为「需要用户补充信息」（比 directly rejected 更友好） */
  needMoreInfo?: boolean;
  /** 模型认为与已有条目标题重复 */
  duplicateOfTitle?: string;
  /** 标记需要人工复核（模型不可用时的兜底） */
  needsHumanReview?: boolean;
  /**
   * 滥用分类：none / spam / injection / harassment / illegal。
   * 非 none 时说明这条不是真实需求，属于垃圾或攻击，不应进入修复队列。
   */
  abuse?: AbuseKind;
};

export type AbuseKind = 'none' | 'spam' | 'injection' | 'harassment' | 'illegal';

export type FeedbackEvent = {
  actor: string;
  action: string;
  message: string | null;
  payload: Record<string, unknown> | null;
  createdAt: number;
};

const CATEGORIES: FeedbackCategory[] = ['bug', 'ux', 'content', 'feature', 'other'];
const SEVERITIES: FeedbackSeverity[] = ['low', 'medium', 'high', 'critical'];

/** 标题归一化后指纹：同一用户反复提同一件事只记一次（记 duplicate）。 */
export function fingerprintOf(input: { userId: string; category: string; title: string }): string {
  const normalized = input.title
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[，。！？、；：,.!?;:]/g, '');
  return createHash('sha256').update(`${input.userId}|${input.category}|${normalized}`).digest('hex').slice(0, 32);
}

/**
 * 用户名脱敏：不完整显示、不暴露真实长度。
 * 采用固定宽度掩码（首字符 + 3 个星号），无论原名多长都只输出 4 个字符。
 */
export function maskUsername(name: string): string {
  const s = String(name || '').trim();
  if (!s) return '***';
  return `${s.slice(0, 1)}***`;
}

function rowToRecord(row: Record<string, unknown>): FeedbackRecord {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    username: maskUsername(String(row.username)),
    category: String(row.category) as FeedbackCategory,
    title: String(row.title),
    body: String(row.body),
    workId: row.work_id === null ? null : String(row.work_id),
    chapterIdx: row.chapter_idx === null ? null : Number(row.chapter_idx),
    jobId: row.job_id === null ? null : String(row.job_id),
    page: row.page === null ? null : String(row.page),
    fingerprint: String(row.fingerprint),
    status: String(row.status) as FeedbackStatus,
    severity: row.severity === null ? null : (String(row.severity) as FeedbackSeverity),
    verdict: row.verdict === null ? null : (JSON.parse(String(row.verdict)) as FeedbackVerdict),
    reply: row.reply === null ? null : String(row.reply),
    duplicateOf: row.duplicate_of === null ? null : String(row.duplicate_of),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    triagedAt: row.triaged_at === null ? null : Number(row.triaged_at),
    resolvedAt: row.resolved_at === null ? null : Number(row.resolved_at),
    fixState: String(row.fix_state ?? ''),
    fixRef: String(row.fix_ref ?? ''),
    fixUrl: String(row.fix_url ?? ''),
    fixOwner: String(row.fix_owner ?? ''),
    fixDispatchedAt: row.fix_dispatched_at === null || row.fix_dispatched_at === undefined ? null : Number(row.fix_dispatched_at),
    fixClaimedAt: row.fix_claimed_at === null || row.fix_claimed_at === undefined ? null : Number(row.fix_claimed_at),
    fixError: String(row.fix_error ?? ''),
    fixAttempts: Number(row.fix_attempts ?? 0),
    fixSummary: String(row.fix_summary ?? ''),
    fixWorker: String(row.fix_worker ?? ''),
    fixLeaseUntil: row.fix_lease_until === null || row.fix_lease_until === undefined ? null : Number(row.fix_lease_until),
  };
}

export type FeedbackAttachment = {
  id: string;
  filename: string;
  mime: string;
  sizeBytes: number;
  createdAt: number;
};

/** 允许的图片类型与大小上限：反馈截图够用，也不至于被当网盘。 */
export const ATTACHMENT_ALLOWED = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
export const ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;

export class FeedbackStore {
  constructor(
    private readonly store: DataStore,
    /** 附件落在 <attachmentRoot>/<feedbackId>/ 下；不传则用 <dataDir>/feedback */
    private readonly attachmentRoot?: string
  ) {}

  private attachmentsDir(feedbackId: string): string {
    const root = this.attachmentRoot ?? join(this.store.root, 'feedback');
    return join(root, feedbackId);
  }

  private get db() {
    return this.store.rawRoot;
  }

  private now(): number {
    return Date.now();
  }

  submit(input: {
    userId: string;
    username: string;
    category: string;
    title: string;
    body: string;
    workId?: string | null;
    chapterIdx?: number | null;
    jobId?: string | null;
    page?: string | null;
  }): { record: FeedbackRecord; duplicateOf: string | null } {
    const title = input.title.trim();
    const body = input.body.trim();
    if (title.length < 4) throw new FeedbackError('标题至少 4 个字');
    if (title.length > 120) throw new FeedbackError('标题最多 120 个字');
    // 不因为「描述短」直接拒绝：短反馈本身也是信号（说明用户懒得写或入口太绕），
    // 交给巡检模型判是否需要补充信息，比前端硬拦更友好。
    if (body.length === 0) throw new FeedbackError('描述不能为空');
    if (body.length > 4000) throw new FeedbackError('描述最多 4000 个字');
    const category = (CATEGORIES.includes(input.category as FeedbackCategory)
      ? input.category
      : 'other') as FeedbackCategory;

    const fingerprint = fingerprintOf({ userId: input.userId, category, title });
    // 同指纹且未关闭的旧条目 → 记为 duplicate，不重复开单
    const existing = this.db
      .prepare(
        "SELECT id FROM feedback WHERE fingerprint = ? AND status NOT IN ('fixed','rejected','duplicate') ORDER BY created_at DESC LIMIT 1;"
      )
      .get(fingerprint) as { id: string } | undefined;

    const id = `fb_${this.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const now = this.now();
    this.db
      .prepare(
        `INSERT INTO feedback
         (id, user_id, username, category, title, body, work_id, chapter_idx, job_id, page,
          fingerprint, status, created_at, updated_at, duplicate_of)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        id,
        input.userId,
        input.username,
        category,
        title,
        body,
        input.workId ?? null,
        input.chapterIdx ?? null,
        input.jobId ?? null,
        input.page ?? null,
        fingerprint,
        existing ? 'duplicate' : 'open',
        now,
        now,
        existing?.id ?? null
      );
    this.addEvent(id, 'user', 'created', `提交反馈：${title}`, { category });
    if (existing) {
      this.addEvent(id, 'auto', 'duplicate', `与已有反馈 ${existing.id} 重复`, { duplicateOf: existing.id });
    }
    return { record: this.get(id) as FeedbackRecord, duplicateOf: existing?.id ?? null };
  }

  get(id: string): FeedbackRecord | null {
    const row = this.db.prepare('SELECT * FROM feedback WHERE id = ?;').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToRecord(row) : null;
  }

  /** 不传 userId 返回全部（公共板块）；传 userId 且非 admin 时只看该用户。 */
  list(options: {
    userId?: string;
    status?: FeedbackStatus;
    category?: FeedbackCategory;
    limit?: number;
    admin?: boolean;
  } = {}): FeedbackRecord[] {
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (!options.admin && options.userId) {
      clauses.push('user_id = ?');
      params.push(options.userId);
    }
    if (options.status) {
      clauses.push('status = ?');
      params.push(options.status);
    }
    if (options.category) {
      clauses.push('category = ?');
      params.push(options.category);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(options.limit ?? 50);
    const rows = this.db
      .prepare(`SELECT * FROM feedback ${where} ORDER BY created_at DESC LIMIT ?;`)
      .all(...params) as Record<string, unknown>[];
    return rows.map(rowToRecord);
  }

  /**
   * 修复队列：所有 accepted 的反馈，按「严重度 → 等待时长」排序。
   * 这是目标里「可采纳的进入修复队列」的实际载体——不是写死的一句承诺。
   */
  repairQueue(limit = 100): (FeedbackRecord & { waitingHours: number })[] {
    const weight: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
    const rows = this.db
      .prepare("SELECT * FROM feedback WHERE status = 'accepted' ORDER BY created_at ASC;")
      .all() as Record<string, unknown>[];
    const now = this.now();
    return rows
      .map(rowToRecord)
      .map((record) => ({ ...record, waitingHours: Math.floor((now - record.createdAt) / 3_600_000) }))
      .sort((a, b) => {
        const bySeverity = (weight[a.severity ?? 'medium'] ?? 2) - (weight[b.severity ?? 'medium'] ?? 2);
        return bySeverity !== 0 ? bySeverity : b.createdAt - a.createdAt;
      })
      .slice(0, limit);
  }

  /** 人工复核队列：模型判不了、标了 needsHumanReview 的条目。 */
  reviewQueue(limit = 100): FeedbackRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM feedback WHERE status = 'triaged' ORDER BY created_at ASC LIMIT ?;")
      .all(limit) as Record<string, unknown>[];
    return rows.map(rowToRecord);
  }

  /** 管理员人工改判：把 triaged 转成 accepted 或 rejected。 */
  review(
    id: string,
    input: { decision: 'accepted' | 'rejected'; reply: string; actor: string; severity?: FeedbackSeverity }
  ): FeedbackRecord {
    const record = this.get(id);
    if (!record) throw new FeedbackError('反馈不存在');
    if (record.status !== 'triaged') throw new FeedbackError(`当前状态 ${record.status} 不在待复核队列`);
    const now = this.now();
    const verdict: FeedbackVerdict = {
      ...(record.verdict ?? { actionable: false, severity: 'medium', reason: '', evidence: [] }),
      actionable: input.decision === 'accepted',
      severity: input.severity ?? record.verdict?.severity ?? 'medium',
      note: `人工复核：${input.actor}`,
      needsHumanReview: false,
    };
    this.db
      .prepare(
        `UPDATE feedback SET status = ?, severity = ?, verdict = ?, reply = ?, updated_at = ?,
         resolved_at = ? WHERE id = ?;`
      )
      .run(
        input.decision,
        verdict.severity,
        JSON.stringify(verdict),
        input.reply,
        now,
        input.decision === 'accepted' ? null : now,
        id
      );
    this.addEvent(id, input.actor, input.decision, input.reply, { by: 'human' });
    return this.get(id) as FeedbackRecord;
  }

  /** 巡检用：取待处理（open / triaged 且未被再处理）。 */
  pending(limit = 10): FeedbackRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM feedback WHERE status IN ('open','triaged') ORDER BY created_at ASC LIMIT ?;")
      .all(limit) as Record<string, unknown>[];
    return rows.map(rowToRecord);
  }

  /** 记录巡检结论：接受 / 驳回 / 重复。 */
  triage(
    id: string,
    input: {
      verdict: FeedbackVerdict;
      /** triaged = 已判定但需人工复核（不直接驳回用户） */
      status: 'accepted' | 'rejected' | 'duplicate' | 'triaged';
      reply: string;
      actor?: string;
      duplicateOf?: string;
    }
  ): FeedbackRecord {
    const record = this.get(id);
    if (!record) throw new FeedbackError('反馈不存在');
    const now = this.now();
    // accepted / triaged 都还没解决；rejected / duplicate 直接算关闭
    const resolved = input.status === 'accepted' || input.status === 'triaged' ? null : now;
    this.db
      .prepare(
        `UPDATE feedback
         SET status = ?, severity = ?, verdict = ?, reply = ?, duplicate_of = COALESCE(?, duplicate_of),
             updated_at = ?, triaged_at = COALESCE(triaged_at, ?), resolved_at = ?
         WHERE id = ?;`
      )
      .run(
        input.status,
        input.verdict.severity,
        JSON.stringify(input.verdict),
        input.reply,
        input.duplicateOf ?? null,
        now,
        now,
        resolved,
        id
      );
    this.addEvent(id, input.actor ?? 'auto', input.status, input.reply, {
      actionable: input.verdict.actionable,
      severity: input.verdict.severity,
      evidence: input.verdict.evidence,
    });
    return this.get(id) as FeedbackRecord;
  }

  /** 租约抢占：定时任务用，避免多实例同时修同一条。 */
  claimForAutofix(id: string, input: { worker: string; leaseMs?: number }): FeedbackRecord | null {
    const now = this.now();
    const lease = now + (input.leaseMs ?? 10 * 60 * 1000);
    const res = this.db
      .prepare(
        `UPDATE feedback SET fix_state = 'fixing', fix_worker = ?, fix_lease_until = ?, updated_at = ?
         WHERE id = ? AND status = 'accepted'
           AND (fix_lease_until IS NULL OR fix_lease_until < ?)`
      )
      .run(input.worker, lease, now, id, now);
    if (Number(res.changes ?? 0) === 0) return null;
    this.addEvent(id, input.worker, 'autofix_claim', null, { leaseUntil: lease });
    return this.get(id);
  }

  /** 自动修复结果回写：成功 -> fixed；失败 -> 记录次数并退回可重试状态。 */
  recordAutofix(
    id: string,
    input: { status: 'fixed' | 'failed' | 'skipped'; summary: string; files?: string[]; error?: string; worker: string }
  ): FeedbackRecord {
    const record = this.get(id);
    if (!record) throw new FeedbackError('反馈不存在');
    const now = this.now();
    if (input.status === 'fixed') {
      this.db
        .prepare(
          `UPDATE feedback SET status = 'fixed', fix_state = 'done', fix_summary = ?, reply = ?, updated_at = ?,
             resolved_at = ?, triaged_at = COALESCE(triaged_at, ?), fix_lease_until = NULL WHERE id = ?;`
        )
        .run(
          input.summary,
          `已自动修复：${input.summary}${input.files?.length ? `（改动 ${input.files.join('、')}）` : ''}`,
          now,
          now,
          now,
          id
        );
      this.addEvent(id, input.worker, 'autofix_fixed', input.summary, { files: input.files ?? [] });
      return this.get(id) as FeedbackRecord;
    }
    const attempts = record.fixAttempts + 1;
    this.db
      .prepare(
        `UPDATE feedback SET fix_state = ?, fix_attempts = ?, fix_summary = ?, fix_error = ?,
           fix_lease_until = NULL, updated_at = ? WHERE id = ?;`
      )
      .run('pending', attempts, input.summary, input.error ?? '', now, id);
    this.addEvent(id, input.worker, `autofix_${input.status}`, input.summary, { attempts, error: input.error ?? null });
    return this.get(id) as FeedbackRecord;
  }

  /** 定时任务用：取可自动修复的条目（accepted 且租约已过期/未设置）。 */
  listAutofixCandidates(limit = 5, maxAttempts = 3): FeedbackRecord[] {
    const now = this.now();
    const rows = this.db
      .prepare(
        `SELECT * FROM feedback
         WHERE status = 'accepted'
           AND fix_state NOT IN ('done','no_channel','claimed')
           AND fix_attempts < ?
           AND (fix_lease_until IS NULL OR fix_lease_until < ?)
         ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
                  created_at ASC
         LIMIT ?;`
      )
      .all(maxAttempts, now, limit) as Record<string, unknown>[];
    return rows.map(rowToRecord);
  }

  /** 删除反馈及其事件/附件记录（滥用内容清理用）。 */
  remove(id: string): boolean {
    const record = this.get(id);
    if (!record) return false;
    this.db.prepare('DELETE FROM feedback_events WHERE feedback_id = ?;').run(id);
    try {
      this.db.prepare('DELETE FROM feedback_attachments WHERE feedback_id = ?;').run(id);
    } catch {
      /* 旧库可能没有附件表 */
    }
    const res = this.db.prepare('DELETE FROM feedback WHERE id = ?;').run(id);
    return Number(res.changes ?? 0) > 0;
  }

  /** 修复完成：写回复并关闭。 */
  markFixed(id: string, input: { reply: string; actor?: string; fixRef?: string }): FeedbackRecord {
    const record = this.get(id);
    if (!record) throw new FeedbackError('反馈不存在');
    if (record.status !== 'accepted' && record.status !== 'triaged') {
      throw new FeedbackError(`当前状态 ${record.status} 不能标记为已修复`);
    }
    const now = this.now();
    this.db
      .prepare("UPDATE feedback SET status = ?, reply = ?, updated_at = ?, resolved_at = ?, fix_state = 'done' WHERE id = ?;")
      .run('fixed', input.reply, now, now, id);
    this.addEvent(id, input.actor ?? 'auto', 'fixed', input.reply, { fixRef: input.fixRef ?? null });
    return this.get(id) as FeedbackRecord;
  }

  /** 人工补充回复（不改变状态）。 */
  reply(id: string, input: { reply: string; actor: string }): FeedbackRecord {
    const record = this.get(id);
    if (!record) throw new FeedbackError('反馈不存在');
    this.db
      .prepare('UPDATE feedback SET reply = ?, updated_at = ? WHERE id = ?;')
      .run(input.reply, this.now(), id);
    this.addEvent(id, input.actor, 'replied', input.reply, null);
    return this.get(id) as FeedbackRecord;
  }

  /** 保存一个截图附件（已校验类型与大小）。 */
  async addAttachment(
    feedbackId: string,
    input: { filename: string; mime: string; data: Buffer }
  ): Promise<FeedbackAttachment> {
    const record = this.get(feedbackId);
    if (!record) throw new FeedbackError('反馈不存在');
    if (!ATTACHMENT_ALLOWED.includes(input.mime)) {
      throw new FeedbackError(`不支持的图片类型：${input.mime}（支持 png/jpeg/webp/gif）`);
    }
    if (input.data.byteLength > ATTACHMENT_MAX_BYTES) {
      throw new FeedbackError(`图片过大：${(input.data.byteLength / 1024 / 1024).toFixed(1)}MB，上限 5MB`);
    }
    const dir = this.attachmentsDir(feedbackId);
    await mkdir(dir, { recursive: true });
    // 文件名只保留安全字符，并彻底去掉 `..`（纵深防御：即使不去掉，join 也不会穿越，
    // 但留一个干净的文件名更利于排查）
    const safe =
      input.filename
        .replace(/\.\./g, '')
        .replace(/[^a-zA-Z0-9._-]/g, '_')
        .slice(-80) || 'screenshot.png';
    const id = `att_${this.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const storage = join(dir, `${id}-${safe}`);
    await writeFile(storage, input.data);
    this.db
      .prepare(
        'INSERT INTO feedback_attachments (id, feedback_id, filename, mime, size_bytes, storage_path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?);'
      )
      .run(id, feedbackId, safe, input.mime, input.data.byteLength, storage, this.now());
    this.addEvent(feedbackId, 'user', 'attachment', `上传截图 ${safe}`, { size: input.data.byteLength });
    return { id, filename: safe, mime: input.mime, sizeBytes: input.data.byteLength, createdAt: this.now() };
  }

  listAttachments(feedbackId: string): FeedbackAttachment[] {
    const rows = this.db
      .prepare(
        'SELECT id, filename, mime, size_bytes, created_at FROM feedback_attachments WHERE feedback_id = ? ORDER BY created_at;'
      )
      .all(feedbackId) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: String(row.id),
      filename: String(row.filename),
      mime: String(row.mime),
      sizeBytes: Number(row.size_bytes),
      createdAt: Number(row.created_at),
    }));
  }

  /** 读附件文件（供 HTTP 下载）；返回 null 表示不存在或不属于该反馈。 */
  async readAttachment(feedbackId: string, attachmentId: string): Promise<{ mime: string; data: Buffer } | null> {
    const row = this.db
      .prepare('SELECT mime, storage_path FROM feedback_attachments WHERE id = ? AND feedback_id = ?;')
      .get(attachmentId, feedbackId) as { mime: string; storage_path: string } | undefined;
    if (!row) return null;
    try {
      return { mime: row.mime, data: await readFile(row.storage_path) };
    } catch {
      return null;
    }
  }

  events(id: string): FeedbackEvent[] {
    const rows = this.db
      .prepare('SELECT actor, action, message, payload_json, created_at FROM feedback_events WHERE feedback_id = ? ORDER BY created_at ASC;')
      .all(id) as Record<string, unknown>[];
    return rows.map((row) => ({
      actor: String(row.actor),
      action: String(row.action),
      message: row.message === null ? null : String(row.message),
      payload: row.payload_json ? (JSON.parse(String(row.payload_json)) as Record<string, unknown>) : null,
      createdAt: Number(row.created_at),
    }));
  }

  /** 统计：给管理员看板用。 */
  stats(): { total: number; open: number; accepted: number; fixed: number; rejected: number; byCategory: Record<string, number> } {
    const rows = this.db.prepare('SELECT status, category, COUNT(*) AS n FROM feedback GROUP BY status, category;').all() as {
      status: string;
      category: string;
      n: number;
    }[];
    const byStatus: Record<string, number> = {};
    const byCategory: Record<string, number> = {};
    for (const row of rows) {
      byStatus[row.status] = (byStatus[row.status] ?? 0) + row.n;
      byCategory[row.category] = (byCategory[row.category] ?? 0) + row.n;
    }
    return {
      total: rows.reduce((sum, row) => sum + row.n, 0),
      open: byStatus.open ?? 0,
      accepted: byStatus.accepted ?? 0,
      fixed: byStatus.fixed ?? 0,
      rejected: byStatus.rejected ?? 0,
      byCategory,
    };
  }

  private addEvent(
    feedbackId: string,
    actor: string,
    action: string,
    message: string | null,
    payload: Record<string, unknown> | null
  ): void {
    this.db
      .prepare(
        'INSERT INTO feedback_events (feedback_id, actor, action, message, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?);'
      )
      .run(feedbackId, actor, action, message, payload ? JSON.stringify(payload) : null, this.now());
  }
}

export class FeedbackError extends Error {
  readonly code = 400;
  constructor(message: string) {
    super(message);
    this.name = 'FeedbackError';
  }
}

export { CATEGORIES, SEVERITIES };