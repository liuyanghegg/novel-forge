import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { BadRequest, NotFound } from './errors';
export { BadRequest, NotFound };
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { resolveDataFile } from './dataFiles';
import type { DatabaseSync } from 'node:sqlite';
import { and, eq } from 'drizzle-orm';
import type { Provider, ProviderConfig, ProviderKind } from '@/agent/providers/types';
import { registerCoreTools } from '@/agent/tools/defs';
import { providerForKind } from './session';
import { classifyProgress, mapWork, mapJob, mapChapter } from './jobsHelpers';
import { importChaptersFn } from './workImport';
import { listReferenceFn, listGateReportsFn, getChapterContextSourcesFn, analyzeChapterImpactFn, analyzeSubmissionFn, exportWorkFn, storyGraphFn } from './workInsights';
import { createCheckpoint, restoreCheckpoint } from '@/domain/services/checkpoint';
import { createFsCheckpointStore } from './checkpointStore';
import { autoWriteChapters, type AutoWriteResult } from '@/domain/services/autoWrite';
import { estimateCost } from '@/domain/services/cost';
import {
  acceptanceReport,
  formatAcceptanceReport,
  type AcceptanceOptions,
  type AcceptanceReport,
} from '@/domain/services/acceptance';
import { driftReport, type DriftOptions, type DriftReport } from '@/domain/services/drift';
import {
  getEditorBlueprint,
  saveChapterEdit,
  saveEditorBlueprint,
} from '@/domain/services/authorEditor';
import { listLibraryEntries } from '@/domain/services/library';
import { countWords as countTextWords } from '@/lib/text';
import type { BlueprintEntity } from '@/db/repos/blueprints';
import { RULEBOOK } from '@/domain/rules/rulebook';
import { scoreAntiAi } from '@/domain/rules/antiAi';
import { runTurn } from '@/agent/runtime/turnLoop';
import { listVisibleToolSpecs } from '@/agent/tools/permissionGateway';
import { describeToolActivity } from '@/agent/tools/activity';
import { getOrCreateSession, listHistory, appendHistory } from '@/db/repos/chatHistory';
import { loadPrompt, BUILTIN_PROMPTS, BUILTIN_PROMPT_VERSION } from '@/domain/prompts/loader';
import { ROLES } from '@/agent/roles/roleToolsets';
import { analyzeImpact, describeImpact } from '@/domain/services/impact';
import { rebuildSnapshots } from '@/domain/services/rebuild';
import { processQueue } from '@/domain/gates/qaQueue';
import { runChapterPipeline } from '@/domain/pipeline/chapterPipeline';
import { runPlanner } from '@/domain/pipeline/planner';
import { getLatestChapter, getWork as getDomainWork } from '@/db/repos/works';
import type { RoleName } from '@/agent/roles/roleToolsets';
import { chapters, chapterRevisions, entities, volumes, workStates, works } from '@/db/schema';
import type { AppDb } from '@/db/client';
import type { ProviderSession } from '@/agent/runtime/session';
import { openWorkDb, type PipelineDb } from './db';
import { newServerId } from './ids';
import { newId } from '@/db/ids';
import type { DataStore } from './store';
import {
  getLifecycle,
  listRecentProposals,
  setLifecycleStage,
  updatePromiseStatus,
  upsertPromise,
  type CreationStage,
  type StoryPromiseInput,
  type StoryPromiseStatus,
} from '@/domain/creation/lifecycle';
import {
  decideProposal,
  getProposal,
  listDecisionPolicies,
  processExpiredProposals,
  saveDecisionPolicy,
  type DecisionMode,
  type DecisionStep,
} from '@/domain/creation/proposals';
import { generateCreationPlan } from '@/domain/creation/planning';
import { generateReaderReview } from '@/domain/creation/readerReview';
import { evaluateCompletion } from '@/domain/creation/completion';
import {
  importReferenceSource,
  listReferenceSources,
  updateReferenceInsight,
  type ReferenceDimension,
  type ReferenceRights,
} from '@/domain/references/analysis';
import {
  clearWorkSemanticIndex,
  rebuildWorkSemanticIndex,
} from '@/domain/retrieval/semanticIndex';

/**
 * 多账号作业模型（NAS 自用版）。
 *
 * ```
 * data/users/<userId>/
 *   novel.db                  # 账号侧：作品列表 + 作业 + 事件
 *   works/<workId>/novel.db   # 正文库：章节/修订/快照/成本（跨作业持续，续写连续）
 *   jobs/<jobId>/             # 单次作业：checkpoints/ + exports/
 * ```
 *
 * 隔离规则：所有方法第一个参数是 `userId`，且只打开该用户目录下的库；
 * 接口层没有「按 jobId 全局查找」的路径，越权在类型层面就写不出来。
 *
 * 队列：全局串行（同一时刻只跑一个作业，避免上游限流），每个作业只碰自己作品的库。
 */

export type JobStatus = 'queued' | 'running' | 'paused' | 'done' | 'failed' | 'interrupted' | 'cancelled';

export type WorkRecord = {
  id: string;
  name: string;
  genre: string | null;
  premise: string | null;
  model: string;
  targetWords: number;
  createdAt: number;
  updatedAt: number;
};

export type JobRecord = {
  id: string;
  workId: string;
  workTitle: string;
  status: JobStatus;
  stopReason: string | null;
  error: string | null;
  chapters: number;
  totalOutputTokens: number;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  baseDir: string;
  /** 旧记录可能是绝对 base_dir；所有读写都应使用这个当前数据目录下的路径。 */
  storageDir?: string;
  /** 按阶段确认（每章完成后暂停等待用户确认）。 */
  stepMode?: boolean;
  planFirst?: boolean;
  parallelPlanning?: boolean;
  planBuffer?: number;
};

export type JobChapterResult = {
  chapterId: string;
  idx: number;
  status: string;
  words: number | null;
  attempts: number | null;
  durationMs: number | null;
  outputTokens: number | null;
  failure: string | null;
  revisionId: string | null;
};

export type JobEvent = {
  seq: number;
  type: string;
  message: string | null;
  payload: Record<string, unknown> | null;
  createdAt: number;
};

export type WorkCreateInput = {
  name: string;
  genre?: string | null;
  premise?: string | null;
  model: string;
  targetWords?: number;
  /** 计划章节数（体量）。 */
  planChapters?: number;
  /** 主角设定。 */
  protagonist?: string | null;
  /** 一句话灵感。 */
  inspiration?: string | null;
  /** 叙事人称：third / first。 */
  narrativePerson?: string;
  /** 叙事视角：limited / omniscient。 */
  narrativeVoice?: string;
  /** 世界硬规则（每行一条）。 */
  hardRules?: string[];
  /** 参考文风原文。 */
  styleSample?: string | null;
  /** AI 提取的文风结构。 */
  styleJson?: unknown;
  /** 生成数量设置：人物/地点/势力/道具/秘密/事件/伏笔。 */
  entityCounts?: Record<string, number> | null;
  /** AI 建书产出的初始资料，建库时一并写入。 */
  entities?: { name: string; kind: string; role?: string; summary?: string }[];
};

export type JobCreateInput = {
  workId: string;
  chapters?: number;
  planFirst?: boolean;
  parallelPlanning?: boolean;
  planBuffer?: number;
  mode?: 'auto' | 'step';
};

export type ChapterOutput = {
  chapterId: string;
  idx: number;
  status: string;
  revisionId: string;
  content: string;
  changes: Record<string, unknown>;
  words: number | null;
};

export type RunnerDeps = {
  store: DataStore;
  provider: Provider;
  providerConfig: ProviderConfig;
  chapterTimeoutMs?: number;
  maxOutputTokens?: number;
  contextWindow?: number;
  onEvent?: (userId: string, jobId: string, event: JobEvent) => void;
  now?: () => number;
};

const TERMINAL: JobStatus[] = ['done', 'failed', 'interrupted', 'cancelled'];
const STEP_CONFIRM_TIMEOUT_MS = 10 * 60 * 1000;

export function isTerminal(status: JobStatus): boolean {
  return TERMINAL.includes(status);
}

let toolsReady = false;
function ensureTools(): void {
  if (toolsReady) return;
  registerCoreTools();
  toolsReady = true;
}

export class JobRunner {
  private readonly deps: RunnerDeps;
  private readonly controllers = new Map<string, AbortController>();
  private readonly stepWaiters = new Map<string, { resolve: (go: boolean) => void }>();
  private readonly autoRetryAttempts = new Map<string, number>();
  private readonly autoRetryAfter = new Map<string, number>();
  private runningKey: string | null = null;
  private lastTickError: string | null = null;

  constructor(deps: RunnerDeps) {
    this.deps = deps;
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  /** 按用户解析 provider：用户自配优先，否则回退全局 env 兜底。 */
  private resolveProvider(userId: string): { provider: Provider; config: ProviderConfig; contextWindow: number; maxOutputTokens: number; roleModels: Record<string, string> } {
    const fetchImpl = fetch as unknown as import('@/agent/providers/types').FetchLike;
    const userProvider = this.deps.store.getActiveUserProvider(userId);
    if (userProvider) {
      return {
        provider: providerForKind(userProvider.kind as ProviderKind),
        config: { apiKey: userProvider.apiKey, baseUrl: userProvider.baseUrl ?? undefined, fetchImpl },
        contextWindow: userProvider.contextWindow ?? this.deps.contextWindow ?? 64_000,
        maxOutputTokens: userProvider.maxOutputTokens ?? this.deps.maxOutputTokens ?? 16_384,
        roleModels: userProvider.roleModels ?? {},
      };
    }
    if (!this.deps.providerConfig.apiKey) {
      throw new Error('还没有配置模型：请在「模型设置」里填入你的端点与 Key');
    }
    return {
      provider: this.deps.provider,
      config: { ...this.deps.providerConfig, fetchImpl: this.deps.providerConfig.fetchImpl ?? fetchImpl },
      contextWindow: this.deps.contextWindow ?? 64_000,
      maxOutputTokens: this.deps.maxOutputTokens ?? 16_384,
      roleModels: {},
    };
  }

  /** 按用户解析 provider session（Agent 对话 / 局部改稿 / 建书用）。 */
  resolveProviderSession(userId: string, model?: string): ProviderSession {
    const userProvider = this.deps.store.getActiveUserProvider(userId);
    const fetchImpl = fetch as unknown as import('@/agent/providers/types').FetchLike;
    if (userProvider) {
      return {
        providerId: userProvider.id,
        provider: providerForKind(userProvider.kind as ProviderKind),
        config: { apiKey: userProvider.apiKey, baseUrl: userProvider.baseUrl ?? undefined, fetchImpl },
        model: userProvider.model,
        contextWindow: userProvider.contextWindow ?? this.deps.contextWindow ?? 64_000,
        maxOutputTokens: userProvider.maxOutputTokens ?? this.deps.maxOutputTokens ?? 16_384,
        roleModels: userProvider.roleModels ?? {},
      };
    }
    if (!this.deps.providerConfig.apiKey) {
      throw new Error('还没有配置模型：请在「模型设置」里填入你的端点与 Key');
    }
    return {
      providerId: 'server:default',
      provider: this.deps.provider,
      config: { ...this.deps.providerConfig, fetchImpl: this.deps.providerConfig.fetchImpl ?? fetchImpl },
      model: model ?? 'default',
      contextWindow: this.deps.contextWindow ?? 64_000,
      maxOutputTokens: this.deps.maxOutputTokens ?? 16_384,
      roleModels: {},
    };
  }

  // ---------------- 用户库 ----------------

  private userDb(userId: string): DatabaseSync {
    return this.deps.store.openUserDb(userId);
  }

  private withUserDb<T>(userId: string, fn: (sqlite: DatabaseSync) => T): T {
    const sqlite = this.userDb(userId);
    try {
      return fn(sqlite);
    } finally {
      sqlite.close();
    }
  }

  private workDbPath(userId: string, workId: string): string {
    if (!/^w_[a-z0-9]+$/i.test(workId)) throw new BadRequest('非法 workId');
    return join(this.deps.store.userRoot(userId), 'works', workId, 'novel.db');
  }

  private workPipelineDb(userId: string, workId: string): PipelineDb {
    return openWorkDb({ path: this.workDbPath(userId, workId) });
  }

  // ---------------- 作品 ----------------

  listWorks(userId: string): WorkRecord[] {
    return this.withUserDb(userId, (sqlite) => {
      const rows = sqlite
        .prepare('SELECT * FROM user_works WHERE trashed_at IS NULL ORDER BY updated_at DESC;')
        .all() as Record<string, unknown>[];
      return rows.map(mapWork);
    });
  }

  /**
   * 修改作品设置：同时更新用户库（列表侧）与作品库（生成侧）。
   * 只写入实际传入的字段，未传字段保持原值。
   */
  async updateWork(
    userId: string,
    workId: string,
    input: {
      name?: string;
      genre?: string | null;
      premise?: string | null;
      model?: string;
      targetWords?: number;
      planChapters?: number;
      protagonist?: string | null;
      inspiration?: string | null;
      narrativePerson?: string;
      narrativeVoice?: string;
      hardRules?: string[];
      locks?: string[];
      styleSample?: string | null;
      styleJson?: unknown;
      entityCounts?: Record<string, number> | null;
    }
  ): Promise<WorkRecord> {
    const existing = this.getWork(userId, workId);
    if (!existing) throw new NotFound('作品不存在');
    if (input.name !== undefined && !input.name.trim()) throw new BadRequest('作品名不能为空');
    if (input.model !== undefined && !input.model.trim()) throw new BadRequest('model 不能为空');
    if (input.targetWords !== undefined && (!Number.isFinite(input.targetWords) || input.targetWords < 200)) {
      throw new BadRequest('targetWords 必须 ≥ 200');
    }

    const now = this.now();
    const name = input.name !== undefined ? input.name.trim() : existing.name;
    const targetWords = input.targetWords !== undefined ? Math.round(input.targetWords) : existing.targetWords;

    // 用户库：列表侧字段
    const sets: string[] = ['name = ?', 'updated_at = ?'];
    const params: (string | number | null)[] = [name, now];
    if (input.genre !== undefined) { sets.push('genre = ?'); params.push(input.genre); }
    if (input.premise !== undefined) { sets.push('premise = ?'); params.push(input.premise); }
    if (input.model !== undefined) { sets.push('model = ?'); params.push(input.model.trim()); }
    if (input.targetWords !== undefined) { sets.push('target_words = ?'); params.push(targetWords); }
    params.push(workId);
    this.withUserDb(userId, (sqlite) => {
      sqlite.prepare(`UPDATE user_works SET ${sets.join(', ')} WHERE id = ?;`).run(...params);
    });

    // 作品库：生成侧字段
    const pipeline = this.workPipelineDb(userId, workId);
    try {
      const patch: Record<string, unknown> = { title: name, targetWordsPerChapter: targetWords, updatedAt: now };
      if (input.genre !== undefined) patch.genre = input.genre;
      if (input.premise !== undefined) patch.premise = input.premise;
      if (input.protagonist !== undefined) patch.protagonist = input.protagonist;
      if (input.inspiration !== undefined) patch.inspiration = input.inspiration;
      if (input.planChapters !== undefined) patch.planChapters = input.planChapters;
      if (input.narrativePerson !== undefined) patch.narrativePerson = input.narrativePerson;
      if (input.narrativeVoice !== undefined) patch.narrativeVoice = input.narrativeVoice;
      if (input.hardRules !== undefined) patch.hardRulesJson = JSON.stringify(input.hardRules);
      if (input.styleSample !== undefined) patch.styleSample = input.styleSample;
      if (input.styleJson !== undefined) patch.styleJson = input.styleJson ? JSON.stringify(input.styleJson) : null;
      await pipeline.db.update(works).set(patch).where(eq(works.id, workId));
      if (input.locks !== undefined) {
        const valueJson = JSON.stringify(input.locks.map(String).filter(Boolean));
        const existing = pipeline.sqlite
          .prepare('SELECT id FROM work_states WHERE work_id = ? AND key = ? LIMIT 1;')
          .get(workId, 'locks') as { id?: string } | undefined;
        if (existing?.id) {
          pipeline.sqlite
            .prepare('UPDATE work_states SET value_json = ?, updated_at = ? WHERE id = ?;')
            .run(valueJson, now, existing.id);
        } else {
          pipeline.sqlite
            .prepare(
              'INSERT INTO work_states (id, work_id, key, value_json, chapter_idx, updated_at) VALUES (?, ?, ?, ?, ?, ?);'
            )
            .run(newServerId('ws'), workId, 'locks', valueJson, 0, now);
        }
      }
    } finally {
      pipeline.close();
    }

    return this.getWork(userId, workId) as WorkRecord;
  }

  /** 作品库里的完整设置（planChapters / hardRules / protagonist / 叙事约定 / 文风）。 */
  async getWorkSettings(userId: string, workId: string): Promise<{
    id: string; name: string; genre: string | null; premise: string | null;
    protagonist: string | null; inspiration: string | null; planChapters: number | null;
    narrativePerson: string; narrativeVoice: string; hardRules: string[]; locks: string[];
    styleSample: string | null; styleJson: unknown; targetWords: number;
    stageNotes: Record<string, string>;
  } | null> {
    if (!this.getWork(userId, workId)) return null;
    const pipeline = this.workPipelineDb(userId, workId);
    try {
      const rows = await pipeline.db.select().from(works).where(eq(works.id, workId)).limit(1);
      const row = rows[0];
      if (!row) return null;
      let hardRules: string[] = [];
      try {
        const parsed = JSON.parse(row.hardRulesJson ?? '[]');
        if (Array.isArray(parsed)) hardRules = parsed.map(String);
      } catch { hardRules = []; }
      let styleJson: unknown = null;
      try { styleJson = row.styleJson ? JSON.parse(row.styleJson) : null; } catch { styleJson = null; }
      let locks: string[] = [];
      const lockRow = pipeline.sqlite
        .prepare('SELECT value_json FROM work_states WHERE work_id = ? AND key = ? LIMIT 1;')
        .get(workId, 'locks') as { value_json?: string } | undefined;
      try {
        const parsed = JSON.parse(lockRow?.value_json ?? '[]');
        if (Array.isArray(parsed)) locks = parsed.map(String);
      } catch { locks = []; }
      let stageNotes: Record<string, string> = {};
      const stageNoteRow = pipeline.sqlite
        .prepare('SELECT value_json FROM work_states WHERE work_id = ? AND key = ? LIMIT 1;')
        .get(workId, 'outline_stage_notes') as { value_json?: string } | undefined;
      try {
        const parsed = JSON.parse(stageNoteRow?.value_json ?? '{}');
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          stageNotes = Object.fromEntries(
            Object.entries(parsed).map(([key, value]) => [key, String(value ?? '')])
          );
        }
      } catch {
        stageNotes = {};
      }
      return {
        id: row.id,
        name: row.title,
        genre: row.genre ?? null,
        premise: row.premise ?? null,
        protagonist: row.protagonist ?? null,
        inspiration: row.inspiration ?? null,
        planChapters: row.planChapters ?? null,
        narrativePerson: row.narrativePerson ?? 'third',
        narrativeVoice: row.narrativeVoice ?? 'limited',
        hardRules,
        locks,
        styleSample: row.styleSample ?? null,
        styleJson,
        targetWords: row.targetWordsPerChapter ?? 3000,
        stageNotes,
      };
    } finally {
      pipeline.close();
    }
  }

  async saveWorkStageNotes(
    userId: string,
    workId: string,
    stageNotes: Record<string, string>
  ): Promise<Record<string, string>> {
    if (!this.getWork(userId, workId)) throw new NotFound('作品不存在');
    const pipeline = this.workPipelineDb(userId, workId);
    try {
      const clean = Object.fromEntries(
        Object.entries(stageNotes || {})
          .filter(([key]) => typeof key === 'string' && key.trim())
          .map(([key, value]) => [key.trim(), String(value ?? '').slice(0, 4000)])
      );
      const existing = await pipeline.db
        .select({ id: workStates.id })
        .from(workStates)
        .where(and(eq(workStates.workId, workId), eq(workStates.key, 'outline_stage_notes')))
        .limit(1);
      const now = this.now();
      if (existing[0]) {
        await pipeline.db
          .update(workStates)
          .set({ valueJson: JSON.stringify(clean), updatedAt: now })
          .where(eq(workStates.id, existing[0].id));
      } else {
        await pipeline.db.insert(workStates).values({
          id: newId('ws'),
          workId,
          key: 'outline_stage_notes',
          valueJson: JSON.stringify(clean),
          chapterIdx: 0,
          updatedAt: now,
        });
      }
      return clean;
    } finally {
      pipeline.close();
    }
  }

  getWork(userId: string, workId: string): WorkRecord | null {
    return this.withUserDb(userId, (sqlite) => {
      const row = sqlite.prepare('SELECT * FROM user_works WHERE id = ? AND trashed_at IS NULL;').get(workId) as
        | Record<string, unknown>
        | undefined;
      return row ? mapWork(row) : null;
    });
  }

  async createWork(userId: string, input: WorkCreateInput): Promise<WorkRecord> {
    const name = input.name.trim();
    if (!name) throw new BadRequest('作品名不能为空');
    if (!input.model.trim()) throw new BadRequest('model 不能为空');
    const targetWords = input.targetWords ?? 1000;
    if (!Number.isFinite(targetWords) || targetWords < 200) {
      throw new BadRequest('targetWords 必须 ≥ 200');
    }
    const id = newServerId('w');
    const now = this.now();
    this.withUserDb(userId, (sqlite) => {
      sqlite
        .prepare(
          'INSERT INTO user_works (id, name, genre, premise, model, target_words, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?);'
        )
        .run(
          id,
          name,
          input.genre ?? null,
          input.premise ?? null,
          input.model.trim(),
          Math.round(targetWords),
          now,
          now
        );
    });
    // 立即建作品库：先写 works 行（volumes/chapters 都外键指向它），再建首卷。
    // 章节必须挂在卷上，否则分卷维度是空的。
    // 若建库失败，回滚用户库里的那行，避免「列表看得到、点进去库不存在」的半成品。
    let pipeline: PipelineDb | null = null;
    try {
      pipeline = this.workPipelineDb(userId, id);
    } catch (error) {
      this.withUserDb(userId, (sqlite) => {
        sqlite.prepare('DELETE FROM user_works WHERE id = ?;').run(id);
      });
      throw error;
    }
    await pipeline.db.insert(works).values({
      id,
      title: name,
      genre: input.genre ?? null,
      premise: input.premise ?? null,
      protagonist: input.protagonist ?? null,
      inspiration: input.inspiration ?? null,
      planChapters: input.planChapters ?? null,
      hardRulesJson: JSON.stringify(input.hardRules ?? []),
      targetWordsPerChapter: Math.round(targetWords),
      narrativePerson: input.narrativePerson ?? 'third',
      narrativeVoice: input.narrativeVoice ?? 'limited',
      styleSample: input.styleSample ?? null,
      styleJson: input.styleJson ? JSON.stringify(input.styleJson) : null,
      createdAt: now,
      updatedAt: now,
    });

    // AI 建书产出的初始资料：写入实体表，后续写章节可直接引用
    if (input.entities && input.entities.length > 0) {
      const seen = new Set<string>();
      for (const item of input.entities) {
        const name = item.name?.trim();
        if (!name) continue;
        const kind = item.kind || 'character';
        const dedupeKey = `${kind}:${name}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        const profile: Record<string, string> = {};
        if (item.role) profile.role = item.role;
        if (item.summary) profile.summary = item.summary;
        await pipeline.db.insert(entities).values({
          id: newId('ent'),
          workId: id,
          kind,
          name,
          aliasesJson: '[]',
          profileJson: Object.keys(profile).length > 0 ? JSON.stringify(profile) : null,
          status: 'active',
          isCanonical: 1,
        });
      }
    }
    await pipeline.db.insert(volumes).values({
      id: newId('vol'),
      workId: id,
      idx: 1,
      title: '第一卷',
      arcGoal: '建立主角处境与第一个悬念',
      state: 'active',
    });
    pipeline.close();
    return {
      id,
      name,
      genre: input.genre ?? null,
      premise: input.premise ?? null,
      model: input.model.trim(),
      targetWords: Math.round(targetWords),
      createdAt: now,
      updatedAt: now,
    };
  }

  /**
   * 删除作品：清掉作品行、该作品所有作业及其章节/事件子表。
   * 正文库目录保留在磁盘（防误删），由运维脚本清理；接口层不再可见。
   */
  deleteWork(userId: string, workId: string): void {
    const work = this.getWork(userId, workId);
    if (!work) throw new NotFound('作品不存在');
    const now = this.now();
    this.withUserDb(userId, (sqlite) => {
      sqlite.prepare('UPDATE user_works SET trashed_at = ?, updated_at = ? WHERE id = ?;').run(now, now, workId);
    });
  }

  listTrashedWorks(userId: string): WorkRecord[] {
    return this.withUserDb(userId, (sqlite) => {
      const rows = sqlite
        .prepare('SELECT * FROM user_works WHERE trashed_at IS NOT NULL ORDER BY trashed_at DESC;')
        .all() as Record<string, unknown>[];
      return rows.map(mapWork);
    });
  }

  restoreWork(userId: string, workId: string): void {
    const now = this.now();
    this.withUserDb(userId, (sqlite) => {
      sqlite.prepare('UPDATE user_works SET trashed_at = NULL, updated_at = ? WHERE id = ?;').run(now, workId);
    });
  }

  purgeWork(userId: string, workId: string): void {
    this.withUserDb(userId, (sqlite) => {
      sqlite.exec('BEGIN');
      try {
        const jobRows = sqlite.prepare('SELECT id FROM server_jobs WHERE work_id = ?;').all(workId) as { id: string }[];
        for (const job of jobRows) {
          sqlite.prepare('DELETE FROM server_job_chapters WHERE job_id = ?;').run(job.id);
          sqlite.prepare('DELETE FROM server_job_events WHERE job_id = ?;').run(job.id);
        }
        sqlite.prepare('DELETE FROM server_jobs WHERE work_id = ?;').run(workId);
        sqlite.prepare('DELETE FROM user_works WHERE id = ?;').run(workId);
        sqlite.exec('COMMIT');
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    });
  }

  listWorkChapters(
    userId: string,
    workId: string
  ): { chapterId: string; idx: number; title: string | null; status: string; words: number; revisionId: string | null }[] {
    const db = this.workPipelineDb(userId, workId);
    try {
      const rows = db.sqlite
        .prepare(
          'SELECT id, idx, title, status, word_count, canonical_revision_id FROM chapters WHERE work_id = ? ORDER BY idx ASC;'
        )
        .all(workId) as Record<string, unknown>[];
      return rows.map((row) => ({
        chapterId: String(row.id),
        idx: Number(row.idx),
        title: row.title === null ? null : String(row.title),
        status: String(row.status),
        words: Number(row.word_count ?? 0),
        revisionId: row.canonical_revision_id === null ? null : String(row.canonical_revision_id),
      }));
    } finally {
      db.close();
    }
  }

  /** 角色/地点/势力等实体档案（含最新状态）。 */
  listEntities(userId: string, workId: string): {
    id: string;
    kind: string;
    name: string;
    aliases: string[];
    profile: Record<string, unknown>;
    firstChapterIdx: number | null;
    state: Record<string, string>;
  }[] {
    const db = this.workPipelineDb(userId, workId);
    try {
      const entities = db.sqlite
        .prepare('SELECT id, kind, name, aliases_json, profile_json, first_chapter_idx FROM entities ORDER BY first_chapter_idx, name;')
        .all() as Record<string, unknown>[];
      // 每个实体的最新状态（按 chapter_idx 最大）
      const states = db.sqlite
        .prepare(
          `SELECT entity_id, field, value_json, chapter_idx FROM entity_states
           WHERE (entity_id, chapter_idx) IN (
             SELECT entity_id, MAX(chapter_idx) FROM entity_states GROUP BY entity_id, field
           );`
        )
        .all() as Record<string, unknown>[];
      const byEntity = new Map<string, Record<string, string>>();
      for (const row of states) {
        const bag = byEntity.get(String(row.entity_id)) ?? {};
        try {
          const value = JSON.parse(String(row.value_json));
          bag[String(row.field)] = typeof value === 'string' ? value : JSON.stringify(value);
        } catch {
          bag[String(row.field)] = String(row.value_json);
        }
        byEntity.set(String(row.entity_id), bag);
      }
      return entities.map((row) => ({
        id: String(row.id),
        kind: String(row.kind),
        name: String(row.name),
        aliases: row.aliases_json ? (JSON.parse(String(row.aliases_json)) as string[]) : [],
        profile: row.profile_json ? (JSON.parse(String(row.profile_json)) as Record<string, unknown>) : {},
        firstChapterIdx: row.first_chapter_idx === null ? null : Number(row.first_chapter_idx),
        state: byEntity.get(String(row.id)) ?? {},
      }));
    } finally {
      db.close();
    }
  }

  /** 伏笔账本 + 摘要链（事实面板）。 */
  listFacts(userId: string, workId: string): {
    foreshadows: {
      code: string;
      tier: number;
      status: string;
      setupAt: number | null;
      payoffAt: number | null;
      setupDescription: string | null;
      payoffDescription: string | null;
      note: string | null;
      age: number | null;
    }[];
    digests: { chapterIdx: number; content: string }[];
    timeline: { chapterIdx: number; day: number | null; slot: string | null }[];
    lastChapterIdx: number;
  } {
    const db = this.workPipelineDb(userId, workId);
    try {
      const last = db.sqlite
        .prepare("SELECT MAX(idx) AS idx FROM chapters WHERE work_id = ? AND status = 'canonical';")
        .get(workId) as { idx: number | null };
      const lastIdx = last.idx ?? 0;
      const foreshadowRows = db.sqlite
        .prepare('SELECT code, tier, status, setup_chapter_idx, payoff_chapter_idx, note FROM foreshadows ORDER BY setup_chapter_idx, code;')
        .all() as Record<string, unknown>[];
      const digestRows = db.sqlite
        .prepare("SELECT chapter_idx, content FROM notes WHERE work_id = ? AND level = 'chapter' ORDER BY chapter_idx;")
        .all(workId) as Record<string, unknown>[];
      const timelineRows = db.sqlite
        .prepare("SELECT chapter_idx, value_json FROM work_states WHERE work_id = ? AND key = 'timeline' ORDER BY chapter_idx;")
        .all(workId) as Record<string, unknown>[];
      const changeRows = db.sqlite
        .prepare(
          "SELECT c.idx AS chapter_idx, cs.payload_json FROM change_sets cs JOIN chapters c ON c.id = cs.chapter_id WHERE c.work_id = ? AND cs.status = 'applied' AND (cs.payload_json LIKE '%\"setup\"%' OR cs.payload_json LIKE '%\"payoff\"%') ORDER BY c.idx;"
        )
        .all(workId) as Record<string, unknown>[];
      const digestByChapter = new Map(
        digestRows.map((row) => [Number(row.chapter_idx), String(row.content)])
      );
      const setupByCode = new Map<string, { chapterIdx: number; note: string }>();
      const payoffByCode = new Map<string, { chapterIdx: number; note: string }>();
      for (const row of changeRows) {
        const chapterIdx = Number(row.chapter_idx);
        let payload: { foreshadow_actions?: { code?: string; action?: string; note?: string }[] } = {};
        try {
          payload = JSON.parse(String(row.payload_json ?? '{}')) as typeof payload;
        } catch {
          continue;
        }
        for (const action of payload.foreshadow_actions ?? []) {
          const code = String(action.code ?? '').trim();
          if (!code) continue;
          const item = { chapterIdx, note: String(action.note ?? '').trim() };
          if (action.action === 'setup' && !setupByCode.has(code)) setupByCode.set(code, item);
          if (action.action === 'payoff' && !payoffByCode.has(code)) payoffByCode.set(code, item);
        }
      }
      const describeAction = (
        action: 'setup' | 'payoff',
        item: { chapterIdx: number; note: string } | undefined
      ): string | null => {
        if (!item) return null;
        if (item.note) return item.note;
        const digest = (digestByChapter.get(item.chapterIdx) ?? '').slice(0, 120);
        if (digest) return `本章摘要：${digest}`;
        const label = action === 'setup' ? '埋设' : '回收';
        return `第 ${item.chapterIdx} 章${label}`;
      };
      return {
        foreshadows: foreshadowRows.map((row) => {
          const setupAt = row.setup_chapter_idx === null ? null : Number(row.setup_chapter_idx);
          const code = String(row.code);
          const setup = setupByCode.get(code);
          const payoff = payoffByCode.get(code);
          return {
            code,
            tier: Number(row.tier ?? 2),
            status: String(row.status),
            setupAt,
            payoffAt: row.payoff_chapter_idx === null ? null : Number(row.payoff_chapter_idx),
            setupDescription: describeAction('setup', setup),
            payoffDescription: describeAction('payoff', payoff),
            note: row.note === null ? null : String(row.note),
            age: setupAt === null ? null : lastIdx - setupAt,
          };
        }),
        digests: digestRows.map((row) => ({ chapterIdx: Number(row.chapter_idx), content: String(row.content) })),
        timeline: timelineRows.map((row) => {
          try {
            const value = JSON.parse(String(row.value_json)) as { day?: number; slot?: string };
            return { chapterIdx: Number(row.chapter_idx), day: value.day ?? null, slot: value.slot ?? null };
          } catch {
            return { chapterIdx: Number(row.chapter_idx), day: null, slot: null };
          }
        }),
        lastChapterIdx: lastIdx,
      };
    } finally {
      db.close();
    }
  }

  /**
   * 天命 15 维：按天命原文的维度清单输出，每维有数就报数、没数标"暂无"。
   */
  listDimensions(userId: string, workId: string): {
    key: string;
    label: string;
    count: number;
    summary: string;
    target: { tab: string; filter?: string };
  }[] {
    const db = this.workPipelineDb(userId, workId);
    try {
      const entityRows = db.sqlite
        .prepare('SELECT kind, name, profile_json FROM entities WHERE work_id = ?;')
        .all(workId) as { kind: string; name: string; profile_json: string | null }[];
      const kindCount = new Map<string, number>();
      const appearanceCount = { n: 0 };
      const locationFeatureCount = { n: 0 };
      for (const row of entityRows) {
        kindCount.set(row.kind, (kindCount.get(row.kind) ?? 0) + 1);
        let profile: Record<string, unknown> = {};
        try { profile = row.profile_json ? (JSON.parse(row.profile_json) as Record<string, unknown>) : {}; } catch { profile = {}; }
        if (row.kind === 'character' && typeof profile.appearance === 'string' && profile.appearance) appearanceCount.n += 1;
        if (row.kind === 'location') {
          const featureKeys = ['appearance', 'feature', 'features', 'atmosphere', 'landmark'];
          if (featureKeys.some((k) => typeof profile[k] === 'string' && profile[k])) locationFeatureCount.n += 1;
        }
      }

      const stateRows = db.sqlite
        .prepare("SELECT dim, COUNT(*) AS c FROM entity_states WHERE dim IN ('state','location','position') GROUP BY dim;")
        .all() as { dim: string; c: number }[];
      const dimCount = new Map(stateRows.map((r) => [String(r.dim), Number(r.c)]));
      const stateTotal = Number(dimCount.get('state') ?? 0);
      const positionTotal = Number(dimCount.get('location') ?? 0) + Number(dimCount.get('position') ?? 0);

      const fsRows = db.sqlite
        .prepare('SELECT status, COUNT(*) AS c FROM foreshadows WHERE work_id = ? GROUP BY status;')
        .all(workId) as { status: string; c: number }[];
      const fsOpen = fsRows.filter((r) => r.status === 'open' || r.status === 'setup').reduce((a, r) => a + Number(r.c), 0);
      const fsPaid = fsRows.filter((r) => r.status === 'paid').reduce((a, r) => a + Number(r.c), 0);
      const fsTotal = fsRows.reduce((a, r) => a + Number(r.c), 0);

      const secretStateCount = Number(
        (db.sqlite.prepare("SELECT COUNT(*) AS c FROM entity_states WHERE dim = 'secret';").get() as { c: number }).c
      );

      const timelineRow = db.sqlite
        .prepare("SELECT value_json FROM work_states WHERE work_id = ? AND key = 'timeline' ORDER BY chapter_idx DESC LIMIT 1;")
        .get(workId) as { value_json: string } | undefined;
      let timeline: { day?: number; slot?: string } = {};
      try { timeline = timelineRow ? JSON.parse(timelineRow.value_json) : {}; } catch { timeline = {}; }

      const rulesRow = db.sqlite.prepare('SELECT hard_rules_json FROM works WHERE id = ? LIMIT 1;').get(workId) as
        | { hard_rules_json: string | null }
        | undefined;
      let rules: string[] = [];
      try { rules = rulesRow?.hard_rules_json ? (JSON.parse(rulesRow.hard_rules_json) as string[]) : []; } catch { rules = []; }

      const blueprintCount = Number(
        (db.sqlite.prepare('SELECT COUNT(*) AS c FROM chapter_blueprints WHERE is_active = 1;').get() as { c: number }).c
      );

      const k = (kind: string) => kindCount.get(kind) ?? 0;
      const dims: { key: string; label: string; count: number; summary: string; target: { tab: string; filter?: string } }[] = [
        { key: 'character_state', label: '角色状态', count: stateTotal, summary: stateTotal ? `${stateTotal} 条` : '暂无', target: { tab: 'library' } },
        { key: 'character_position', label: '角色位置', count: positionTotal, summary: positionTotal ? `${positionTotal} 条` : '暂无', target: { tab: 'library' } },
        { key: 'character_appearance', label: '角色外貌', count: appearanceCount.n, summary: appearanceCount.n ? `${appearanceCount.n} 人有档案` : '暂无', target: { tab: 'library', filter: 'character' } },
        { key: 'conflict', label: '冲突进度', count: k('conflict'), summary: k('conflict') ? `${k('conflict')} 项` : '暂无', target: { tab: 'library', filter: 'conflict' } },
        { key: 'foreshadow', label: '伏笔状态', count: fsOpen, summary: fsTotal ? `${fsOpen} 未收 / ${fsPaid} 已收` : '暂无', target: { tab: 'library', filter: 'foreshadow' } },
        { key: 'event', label: '剧情节点', count: k('event'), summary: k('event') ? `${k('event')} 项` : '暂无', target: { tab: 'library', filter: 'event' } },
        { key: 'location', label: '地点状态', count: k('location'), summary: k('location') ? `${k('location')} 处` : '暂无', target: { tab: 'library', filter: 'location' } },
        { key: 'faction', label: '势力状态', count: k('faction'), summary: k('faction') ? `${k('faction')} 个` : '暂无', target: { tab: 'library', filter: 'faction' } },
        { key: 'timeline', label: '时间线', count: timeline.day ? 1 : 0, summary: timeline.day ? `第 ${timeline.day} 天${timeline.slot ? ` · ${timeline.slot}` : ''}` : '暂无', target: { tab: 'library' } },
        { key: 'item', label: '物品状态', count: k('item'), summary: k('item') ? `${k('item')} 件` : '暂无', target: { tab: 'library', filter: 'item' } },
        { key: 'rule', label: '世界观硬约束', count: rules.length, summary: rules.length ? `${rules.length} 条` : '暂无', target: { tab: 'tasks' } },
        { key: 'location_feature', label: '地点特征', count: locationFeatureCount.n, summary: locationFeatureCount.n ? `${locationFeatureCount.n} 处有特征` : '暂无', target: { tab: 'library', filter: 'location' } },
        { key: 'secret', label: '秘密状态', count: k('secret') + secretStateCount, summary: (k('secret') + secretStateCount) ? `${k('secret')} 项实体 / ${secretStateCount} 条状态` : '暂无', target: { tab: 'library', filter: 'secret' } },
        { key: 'oath', label: '誓约约束', count: k('oath'), summary: k('oath') ? `${k('oath')} 条` : '暂无', target: { tab: 'library', filter: 'oath' } },
        { key: 'deadline', label: '截止约束', count: 0, summary: '暂无', target: { tab: 'tasks' } },
      ];
      // 蓝图与快照不属于天命 15 维，单独作为“结构”附加项返回给前端展示
      dims.push({ key: 'blueprint', label: '章蓝图', count: blueprintCount, summary: blueprintCount ? `${blueprintCount} 章` : '暂无', target: { tab: 'outline' } });
      return dims;
    } finally {
      db.close();
    }
  }

  /** 检查点列表（回滚入口）。 */
  listCheckpoints(userId: string, workId: string): {
    id: string;
    kind: string;
    label: string | null;
    chapterIdx: number | null;
    createdAt: number;
    sizeBytes: number | null;
  }[] {
    const db = this.workPipelineDb(userId, workId);
    try {
      const rows = db.sqlite
        .prepare('SELECT id, kind, label, chapter_idx, created_at, size_bytes FROM checkpoints ORDER BY created_at DESC;')
        .all() as Record<string, unknown>[];
      return rows.map((row) => ({
        id: String(row.id),
        kind: String(row.kind),
        label: row.label === null ? null : String(row.label),
        chapterIdx: row.chapter_idx === null ? null : Number(row.chapter_idx),
        createdAt: Number(row.created_at),
        sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
      }));
    } finally {
      db.close();
    }
  }

  /**
   * 回滚到某个检查点。
   * 危险操作：会改写该作品库的章节/修订/快照，所以调用方必须先做二次确认，
   * 并且这里会先把当前状态另存一个 manual 检查点（回滚的回滚）。
   */
  async restoreCheckpoint(userId: string, workId: string, checkpointId: string): Promise<{
    restored: { chapters: number; revisions: number; snapshots: number };
    safetyCheckpointId: string;
    semanticIndex: 'rebuilt' | 'cleared';
  }> {
    const work = this.getWork(userId, workId);
    if (!work) throw new NotFound('作品不存在');
    const db = this.workPipelineDb(userId, workId);
    const store = createFsCheckpointStore(join(this.deps.store.userRoot(userId), 'works', workId, 'checkpoints'));
    try {
      const target = db.sqlite
        .prepare('SELECT id, work_id FROM checkpoints WHERE id = ?;')
        .get(checkpointId) as { id: string; work_id: string } | undefined;
      if (!target) throw new NotFound('检查点不存在');
      if (target.work_id !== workId) throw new NotFound('检查点不属于该作品');

      // 先存一个安全点，避免「回滚完发现不想回滚」
      const safety = await createCheckpoint(db.db, store, {
        workId,
        kind: 'manual',
        label: `回滚前 · ${new Date().toISOString()}`,
        now: Date.now(),
      });

      const result = await restoreCheckpoint(db.db, store, checkpointId);
      let semanticIndex: 'rebuilt' | 'cleared' = 'cleared';
      try {
        await clearWorkSemanticIndex(db.db, workId);
        await rebuildWorkSemanticIndex(db.db, workId, { timeoutMs: 1500 });
        semanticIndex = 'rebuilt';
      } catch {
        semanticIndex = 'cleared';
      }
      return {
        restored: {
          chapters: result.restored.chapters ?? 0,
          revisions: result.restored.chapterRevisions ?? 0,
          snapshots: result.restored.factSnapshots ?? 0,
        },
        safetyCheckpointId: safety.checkpointId,
        semanticIndex,
      };
    } finally {
      db.close();
    }
  }

  /** 只读：当前生效的提示词（六个角色；DB 未覆盖的回落到内置默认）。 */
  listPrompts(userId: string, workId: string): {
    role: string;
    version: number;
    content: string;
    updatedAt: number;
    source: 'db' | 'builtin';
  }[] {
    const db = this.workPipelineDb(userId, workId);
    try {
      const rows = db.sqlite
        .prepare('SELECT role, version, content, updated_at FROM prompt_files WHERE is_active = 1;')
        .all() as Record<string, unknown>[];
      const byRole = new Map<string, Record<string, unknown>>();
      for (const row of rows) byRole.set(String(row.role), row);
      return ROLES.map((role) => {
        const row = byRole.get(role);
        if (row) {
          return {
            role,
            version: Number(row.version),
            content: String(row.content),
            updatedAt: Number(row.updated_at),
            source: 'db' as const,
          };
        }
        return {
          role,
          version: 0,
          content: BUILTIN_PROMPTS[role],
          updatedAt: 0,
          source: 'builtin' as const,
        };
      });
    } finally {
      db.close();
    }
  }

  /** 保存某角色提示词的新版本（内容校验在路由层完成）。 */
  saveWorkPrompt(userId: string, workId: string, role: string, content: string): { role: string; version: number } {
    const db = this.workPipelineDb(userId, workId);
    try {
      const row = db.sqlite
        .prepare('SELECT COALESCE(MAX(version), 0) AS v FROM prompt_files WHERE role = ?;')
        .get(role) as { v?: number } | undefined;
      const nextVersion = Number(row?.v ?? 0) + 1;
      db.sqlite.prepare('UPDATE prompt_files SET is_active = 0 WHERE role = ?;').run(role);
      db.sqlite
        .prepare('INSERT INTO prompt_files (role, version, content, is_active, updated_at) VALUES (?, ?, ?, 1, ?);')
        .run(role, nextVersion, content, Date.now());
      return { role, version: nextVersion };
    } finally {
      db.close();
    }
  }

  /** 恢复某角色为内置默认提示词。 */
  resetWorkPrompt(userId: string, workId: string, role: string): { role: string; version: number } {
    const builtin = (BUILTIN_PROMPTS as Record<string, string>)[role] ?? '';
    const db = this.workPipelineDb(userId, workId);
    try {
      const row = db.sqlite
        .prepare('SELECT COALESCE(MAX(version), 0) AS v FROM prompt_files WHERE role = ?;')
        .get(role) as { v?: number } | undefined;
      const nextVersion = Math.max(Number(row?.v ?? 0) + 1, BUILTIN_PROMPT_VERSION);
      db.sqlite.prepare('UPDATE prompt_files SET is_active = 0 WHERE role = ?;').run(role);
      db.sqlite
        .prepare('INSERT INTO prompt_files (role, version, content, is_active, updated_at) VALUES (?, ?, ?, 1, ?);')
        .run(role, nextVersion, builtin, Date.now());
      return { role, version: nextVersion };
    } finally {
      db.close();
    }
  }

  // ---------------- 写作 Skill（按阶段绑定，追加到该阶段提示词） ----------------

  async importChapters(
    userId: string,
    workId: string,
    input: { mode: 'reference' | 'manuscript'; content: string }
  ): Promise<{ imported: number; mode: string }> {
    const db = this.workPipelineDb(userId, workId);
    try { return await importChaptersFn(db, workId, input); } finally { db.close(); }
  }

  /** 重新生成某一章：走完整流水线（校验 + 润色），用于 blocked/failed 后恢复。 */
  async regenerateChapter(userId: string, workId: string, chapterId: string): Promise<{ status: string; words?: number }> {
    const work = this.getWork(userId, workId);
    if (!work) throw new NotFound('作品不存在');
    const session = this.resolveProviderSession(userId, work.model);
    const db = this.workPipelineDb(userId, workId);
    try {
      const outcome = await runChapterPipeline({
        db: db.db,
        workId,
        chapterId,
        provider: session.provider,
        providerConfig: session.config,
        model: session.model,
        roleModels: session.roleModels,
        contextWindow: session.contextWindow,
        maxOutputTokens: session.maxOutputTokens,
        ask: async () => true,
        maxAttempts: 2,
        checkpointStore: createFsCheckpointStore(join(this.deps.store.userRoot(userId), 'works', workId, 'checkpoints')),
        enableCritic: true,
        enablePolisher: true,
        bannedWords: [...RULEBOOK.banned_words],
        deferHeavy: true,
      });
      if (outcome.status === 'pending_qa') {
        await processQueue(db.db, { workId, rulebook: RULEBOOK, limit: 1 });
      }
      await rebuildSnapshots(db.db, workId);
      return {
        status: outcome.status,
        words: 'words' in outcome ? outcome.words : undefined,
      };
    } finally {
      db.close();
    }
  }

  /** 章节创作日志：每次流水线运行的阶段、尝试、耗时与上下文装配结果。 */
  listChapterRuns(userId: string, workId: string, chapterId: string) {
    const db = this.workPipelineDb(userId, workId);
    try {
      const rows = db.sqlite
        .prepare(
          'SELECT id, stage, attempt, status, input_manifest_json, error_json, started_at, finished_at FROM pipeline_runs WHERE chapter_id = ? ORDER BY started_at DESC LIMIT 20;'
        )
        .all(chapterId) as Record<string, unknown>[];
      return rows.map((row) => {
        let manifest: Record<string, unknown> = {};
        try { manifest = JSON.parse(String(row.input_manifest_json ?? '{}')) as Record<string, unknown>; }
        catch { manifest = {}; }
        let error: string | null = null;
        if (row.error_json) {
          try { error = String((JSON.parse(String(row.error_json)) as { message?: string }).message ?? row.error_json); }
          catch { error = String(row.error_json); }
        }
        return {
          id: String(row.id),
          stage: String(row.stage),
          attempt: Number(row.attempt ?? 0),
          status: String(row.status),
          startedAt: Number(row.started_at ?? 0),
          finishedAt: Number(row.finished_at ?? 0),
          contextTokens: manifest.contextTokens === undefined ? null : Number(manifest.contextTokens),
          overBudget: Boolean(manifest.contextOverBudget),
          dropped: Array.isArray(manifest.contextDropped) ? (manifest.contextDropped as string[]) : [],
          snapshotTrimmed: Boolean(manifest.snapshotTrimmed),
          sections: Array.isArray(manifest.contextSections) ? manifest.contextSections : [],
          error,
        };
      });
    } finally {
      db.close();
    }
  }

  listReference(userId: string, workId: string) {
    const db = this.workPipelineDb(userId, workId);
    try { return listReferenceFn(db, workId); } finally { db.close(); }
  }

  listGateReports(userId: string, workId: string, chapterId: string) {
    const db = this.workPipelineDb(userId, workId);
    try { return listGateReportsFn(db, workId, chapterId); } finally { db.close(); }
  }

  getChapterContextSources(userId: string, workId: string, chapterId: string) {
    const db = this.workPipelineDb(userId, workId);
    try { return getChapterContextSourcesFn(db, workId, chapterId); } finally { db.close(); }
  }

  async analyzeChapterImpact(userId: string, workId: string, chapterId: string) {
    const db = this.workPipelineDb(userId, workId);
    try { return await analyzeChapterImpactFn(db, workId, chapterId); } finally { db.close(); }
  }

  analyzeSubmission(userId: string, workId: string) {
    const db = this.workPipelineDb(userId, workId);
    try { return analyzeSubmissionFn(db, workId); } finally { db.close(); }
  }

  exportWork(
    userId: string,
    workId: string,
    opts: { format?: string; fromIdx?: number; toIdx?: number; onlyCanonical?: boolean; includeOutline?: boolean } = {}
  ) {
    const db = this.workPipelineDb(userId, workId);
    try { return exportWorkFn(db, workId, opts); } finally { db.close(); }
  }

  storyGraph(userId: string, workId: string) {
    const db = this.workPipelineDb(userId, workId);
    try { return storyGraphFn(db, workId); } finally { db.close(); }
  }

  private workChapterExists(userId: string, workId: string, chapterId: string): boolean {
    const db = this.workPipelineDb(userId, workId);
    try {
      const row = db.sqlite.prepare('SELECT id FROM chapters WHERE id = ? AND work_id = ?;').get(chapterId, workId) as
        | { id: string }
        | undefined;
      return Boolean(row);
    } finally {
      db.close();
    }
  }

  private workChapterContent(userId: string, workId: string, chapterId: string): string | null {
    const db = this.workPipelineDb(userId, workId);
    try {
      const row = db.sqlite
        .prepare('SELECT content FROM chapter_revisions WHERE chapter_id = ? ORDER BY version DESC LIMIT 1;')
        .get(chapterId) as { content: string } | undefined;
      return row?.content ?? null;
    } finally {
      db.close();
    }
  }

  /** 正文版本化保存：手工编辑或 AI 候选采用都产生新修订，不覆盖旧版。 */
  async saveChapterContent(
    userId: string,
    workId: string,
    chapterId: string,
    content: string,
    source: 'manual-edit' | 'ai-candidate',
    baseContent?: string
  ): Promise<{ revisionId: string; version: number; words: number }> {
    if (!this.workChapterExists(userId, workId, chapterId)) throw new NotFound('章节不存在');
    const db = this.workPipelineDb(userId, workId);
    try {
      // 候选采纳过期保护：候选基于的正文与当前正文不一致时拒绝，避免覆盖新编辑。
      if (baseContent !== undefined) {
        const cur = db.sqlite
          .prepare('SELECT r.content AS c FROM chapters ch JOIN chapter_revisions r ON r.id = ch.current_revision_id WHERE ch.id = ?;')
          .get(chapterId) as { c?: string } | undefined;
        if ((cur?.c ?? '').trim() !== String(baseContent).trim()) {
          throw new BadRequest('正文已被更新，候选基于旧版本，请重新生成后再采纳');
        }
      }
      return await saveChapterEdit(db.db, { chapterId, content, source });
    } finally {
      db.close();
    }
  }

  /** 章修订历史（供版本对比 / 回退）。 */
  listChapterRevisions(
    userId: string,
    workId: string,
    chapterId: string
  ): { revisionId: string; version: number; source: string; words: number; createdAt: number }[] {
    if (!this.workChapterExists(userId, workId, chapterId)) throw new NotFound('章节不存在');
    const db = this.workPipelineDb(userId, workId);
    try {
      const rows = db.sqlite
        .prepare('SELECT id, version, source, content, created_at FROM chapter_revisions WHERE chapter_id = ? ORDER BY version DESC;')
        .all(chapterId) as Record<string, unknown>[];
      return rows.map((row) => ({
        revisionId: String(row.id),
        version: Number(row.version),
        source: String(row.source),
        words: countTextWords(String(row.content)),
        createdAt: Number(row.created_at),
      }));
    } finally {
      db.close();
    }
  }

  /** 读取指定版本文本（回退候选）。 */
  getChapterRevisionContent(userId: string, workId: string, chapterId: string, revisionId: string): string | null {
    if (!this.workChapterExists(userId, workId, chapterId)) throw new NotFound('章节不存在');
    const db = this.workPipelineDb(userId, workId);
    try {
      const row = db.sqlite
        .prepare('SELECT content FROM chapter_revisions WHERE id = ? AND chapter_id = ?;')
        .get(revisionId, chapterId) as { content: string } | undefined;
      return row?.content ?? null;
    } finally {
      db.close();
    }
  }

  /** 当前生效蓝图。 */
  async getChapterBlueprint(userId: string, workId: string, chapterId: string) {
    if (!this.workChapterExists(userId, workId, chapterId)) throw new NotFound('章节不存在');
    const db = this.workPipelineDb(userId, workId);
    try {
      return await getEditorBlueprint(db.db, chapterId);
    } finally {
      db.close();
    }
  }

  /** 蓝图版本化保存。 */
  async saveChapterBlueprint(
    userId: string,
    workId: string,
    chapterId: string,
    input: { goal: string; beats: string[]; entities: BlueprintEntity[]; targetWords?: number; baseVersion?: number }
  ): Promise<number> {
    if (!this.workChapterExists(userId, workId, chapterId)) throw new NotFound('章节不存在');
    const db = this.workPipelineDb(userId, workId);
    try {
      if (input.baseVersion !== undefined) {
        const row = db.sqlite
          .prepare('SELECT MAX(version) AS v FROM chapter_blueprints WHERE chapter_id = ? AND is_active = 1;')
          .get(chapterId) as { v?: number } | undefined;
        if (Number(row?.v ?? 0) !== Number(input.baseVersion)) {
          throw new BadRequest('蓝图已被更新，请刷新后重试');
        }
      }
      const { baseVersion, ...rest } = input;
      void baseVersion;
      return await saveEditorBlueprint(db.db, { chapterId, ...rest });
    } finally {
      db.close();
    }
  }

  /** 统一资料库（人物/伏笔/地点等聚合 + 章节关联）。 */
  async listLibrary(userId: string, workId: string) {
    const db = this.workPipelineDb(userId, workId);
    try {
      return await listLibraryEntries(db.db, workId);
    } finally {
      db.close();
    }
  }

  /** Agent 对话改稿：自然语言改设定/伏笔/蓝图/重写章节，含影响分析。 */
  async runAssistantTurn(
    userId: string,
    workId: string,
    text: string,
    options: {
      signal?: AbortSignal;
      onEvent?: (event: {
        type: 'text' | 'tool_start' | 'tool_end' | 'done' | 'error';
        delta?: string;
        name?: string;
        args?: string;
        ok?: boolean;
        error?: string;
      }) => void;
    } = {}
  ): Promise<{
    reply: string;
    tools: { name: string; ok: boolean; args: string }[];
    impact: string[];
  }> {
    const work = this.getWork(userId, workId);
    if (!work) throw new NotFound('作品不存在');
    ensureTools();
    const session = this.resolveProviderSession(userId, work.model);
    const db = this.workPipelineDb(userId, workId);
    try {
      const domainWork = await getDomainWork(db.db, workId);
      if (!domainWork) throw new NotFound('作品库不存在');
      const sid = await getOrCreateSession(db.db, workId, 'assistant');
      const history = await listHistory(db.db, sid, 60);
      await appendHistory(db.db, sid, 'user', text);

      const chapter = await getLatestChapter(db.db, workId);
      const chapterRows = Array.from(
        await db.db
          .select({ id: chapters.id, idx: chapters.idx, title: chapters.title, status: chapters.status })
          .from(chapters)
          .where(eq(chapters.workId, workId))
          .orderBy(chapters.idx)
      ).slice(-5);

      const prompt = await loadPrompt(db.db, 'assistant' as RoleName);
      const tools = await listVisibleToolSpecs(db.db, 'assistant' as RoleName);

      // rewriteChapter 注入：工具里 write_blueprint / commit_chapter 需要
      const rewriteChapter = async (input: { chapterIdx?: number; chapterId?: string; replanBlueprint?: boolean }) => {
        const target = input.chapterId ?? (input.chapterIdx ? await this.findChapterByIndex(userId, workId, input.chapterIdx) : undefined);
        if (!target) throw new Error('章节不存在');
        if (input.replanBlueprint) {
          await runPlanner({ db: db.db, workId, chapterId: target, provider: session.provider, providerConfig: session.config, model: session.model, contextWindow: session.contextWindow, maxOutputTokens: session.maxOutputTokens, ask: async () => true });
        }
        const outcome = await runChapterPipeline({
          db: db.db, workId, chapterId: target,
          provider: session.provider, providerConfig: session.config, model: session.model,
          roleModels: session.roleModels, contextWindow: session.contextWindow, maxOutputTokens: session.maxOutputTokens,
          ask: async () => true, maxAttempts: 2, checkpointStore: createFsCheckpointStore(join(this.deps.store.userRoot(userId), 'works', workId, 'checkpoints')),
          enableCritic: true, enablePolisher: true,
          bannedWords: [...RULEBOOK.banned_words], deferHeavy: true,
        });
        if (outcome.status === 'pending_qa') await processQueue(db.db, { workId, rulebook: RULEBOOK, limit: 1 });
        await rebuildSnapshots(db.db, workId);
        const idx = await this.getChapterIndex(userId, workId, target);
        return { chapterId: target, idx, status: outcome.status, words: 'words' in outcome ? outcome.words : undefined };
      };

      const system = [
        prompt.content,
        '',
        '# CONTEXT',
        `work_id: ${workId}`,
        `书名: ${work.name}`,
        `章节: ${chapter ? `第${chapter.idx}章 ${chapter.title ?? ''}（${chapter.status}）` : '（还没有章节）'}`,
        chapter ? `chapter_id: ${chapter.id}` : 'chapter_id: （无，写状态类工具会失败）',
        '',
        '# 最近章节',
        ...chapterRows.map((row) => `- 第${row.idx}章 ${row.title ?? ''} · ${row.status} · id=${row.id}`),
        '',
        '用户会用自然语言让你查看或修改作品数据，请先读后写。写操作默认放行，但先读相关数据确认。',
      ].join('\n');

      const turn = await runTurn({
        provider: session.provider,
        config: session.config,
        request: {
          model: session.model,
          system,
          messages: [...history.map((m) => (m.role === 'user' ? { role: 'user' as const, content: m.content } : { role: 'assistant' as const, content: m.content })), { role: 'user' as const, content: text }],
          tools,
          temperature: 0.5,
          maxTokens: 2048,
          signal: options.signal,
        },
        ctx: { db: db.db, workId, chapterId: chapter?.id, role: 'assistant' as RoleName, now: Date.now, rewriteChapter },
        ask: async () => true,
        maxRounds: 6,
        signal: options.signal,
        contextWindow: session.contextWindow,
        reservedForOutput: 2048,
        onEvent: (event) => {
          if (event.type === 'text' && event.delta) {
            options.onEvent?.({ type: 'text', delta: event.delta });
          }
        },
        onToolStart: (call) => {
          options.onEvent?.({
            type: 'tool_start',
            name: describeToolActivity(call.name, ''),
            args: JSON.stringify(call.args ?? {}).slice(0, 200),
          });
        },
        onToolEnd: (call) => {
          options.onEvent?.({
            type: 'tool_end',
            name: describeToolActivity(call.name, ''),
            args: JSON.stringify(call.args ?? {}).slice(0, 200),
            ok: call.ok,
            error: call.error,
          });
        },
      });

      const reply = turn.text.trim() || `（已调用 ${turn.toolTrace.length} 个工具）`;
      const toolSummary = turn.toolTrace.map((call) => ({
        name: describeToolActivity(call.name, ''),
        ok: call.ok,
        args: JSON.stringify(call.args ?? {}).slice(0, 200),
      }));
      await appendHistory(db.db, sid, 'assistant', reply, toolSummary);

      const entityIds: string[] = [];
      const entityNames: string[] = [];
      const foreshadowCodes: string[] = [];
      let blueprintChapterId: string | undefined;
      let stateChangedAtChapterIdx: number | undefined;
      for (const call of turn.toolTrace) {
        if (!call.ok) continue;
        const args = (call.args ?? {}) as Record<string, unknown>;
        if (call.name === 'update_fact' && typeof args.entity_id === 'string') { entityIds.push(args.entity_id); if (chapter) stateChangedAtChapterIdx = chapter.idx; }
        // 改人物档案同样会改变后续章节的人设，需要参与影响分析
        if (call.name === 'update_entity_profile' && typeof args.entity_id === 'string') { entityIds.push(args.entity_id); if (chapter) stateChangedAtChapterIdx = chapter.idx; }
        if (call.name === 'upsert_entity' && typeof args.name === 'string') entityNames.push(args.name);
        if (call.name === 'set_foreshadow' && typeof args.code === 'string') foreshadowCodes.push(args.code);
        if (call.name === 'write_blueprint' && chapter) blueprintChapterId = chapter.id;
      }
      const findings = await analyzeImpact(db.db, workId, { entityIds, entityNames, foreshadowCodes, blueprintChapterId, stateChangedAtChapterIdx });

      options.onEvent?.({ type: 'done' });
      return { reply, tools: toolSummary, impact: findings.map(describeImpact) };
    } finally {
      db.close();
    }
  }

  /** 读取某作品的 Agent 对话历史。 */
  async listChatHistory(
    userId: string,
    workId: string
  ): Promise<{ role: 'user' | 'assistant'; content: string; tools?: { name: string; ok: boolean }[] }[]> {
    const db = this.workPipelineDb(userId, workId);
    try {
      const sid = await getOrCreateSession(db.db, workId, 'assistant');
      return await listHistory(db.db, sid, 100);
    } finally {
      db.close();
    }
  }

  private async findChapterByIndex(userId: string, workId: string, idx: number): Promise<string | undefined> {
    const db = this.workPipelineDb(userId, workId);
    try {
      const row = db.sqlite.prepare('SELECT id FROM chapters WHERE work_id = ? AND idx = ?').get(workId, idx) as { id: string } | undefined;
      return row?.id;
    } finally { db.close(); }
  }

  private async getChapterIndex(userId: string, workId: string, chapterId: string): Promise<number> {
    const db = this.workPipelineDb(userId, workId);
    try {
      const row = db.sqlite.prepare('SELECT idx FROM chapters WHERE id = ?').get(chapterId) as { idx: number } | undefined;
      return row?.idx ?? 0;
    } finally { db.close(); }
  }

  // ---------------- 作业 ----------------

  createJob(userId: string, input: JobCreateInput): JobRecord {
    const work = this.getWork(userId, input.workId);
    if (!work) throw new NotFound('作品不存在');
    const lifecycle = this.withUserDb(userId, (sqlite) => {
      const pipeline = this.workPipelineDb(userId, input.workId);
      try {
        return pipeline.sqlite
          .prepare('SELECT stage FROM workflow_instances WHERE work_id = ? LIMIT 1;')
          .get(input.workId) as { stage?: string } | undefined;
      } finally {
        pipeline.close();
      }
    });
    if (lifecycle?.stage === 'completed') {
      throw new BadRequest('作品已完本冻结；修订、番外或新卷需先显式切换创作阶段');
    }
    if (
      lifecycle?.stage &&
      ['idea', 'story_design', 'book_route'].includes(lifecycle.stage)
    ) {
      throw new BadRequest('当前创作阶段尚未形成可写章节，请先完成故事设计和开篇计划');
    }
    const chapters = input.chapters ?? 1;
    if (!Number.isFinite(chapters) || chapters < 1 || chapters > 100) {
      throw new BadRequest('chapters 必须在 1–100 之间');
    }
    const id = newServerId('job');
    const now = this.now();
    const baseDir = join(this.deps.store.userJobsDir(userId), id);
    this.withUserDb(userId, (sqlite) => {
      sqlite
        .prepare(
          `INSERT INTO server_jobs
           (id, work_id, work_title, genre, premise, target_words, chapters, plan_first, model, status, created_at, base_dir, step_mode, parallel_planning, plan_buffer)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?);`
        )
        .run(
          id,
          work.id,
          work.name,
          work.genre,
          work.premise,
          work.targetWords,
          Math.round(chapters),
          input.planFirst ? 1 : 0,
          work.model,
          now,
          `users/${userId}/jobs/${id}`,
          input.mode === 'step' ? 1 : 0,
          input.parallelPlanning ? 1 : 0,
          Math.max(1, Math.min(10, Math.round(input.planBuffer ?? 5)))
        );
    });
    this.insertEvent(userId, id, 'created', `作业已创建：${Math.round(chapters)} 章`);
    return this.getJob(userId, id) as JobRecord;
  }

  getJob(userId: string, jobId: string): JobRecord | null {
    return this.withUserDb(userId, (sqlite) => {
      const row = sqlite.prepare('SELECT * FROM server_jobs WHERE id = ?;').get(jobId) as
        | Record<string, unknown>
        | undefined;
      return row ? mapJob(row, this.deps.store.userJobsDir(userId)) : null;
    });
  }

  listJobs(userId: string, limit = 20): JobRecord[] {
    return this.withUserDb(userId, (sqlite) => {
      const activeWorkIds = new Set(
        (sqlite.prepare('SELECT id FROM user_works WHERE trashed_at IS NULL;').all() as { id: string }[]).map(
          (row) => row.id
        )
      );
      const rows = sqlite
        .prepare('SELECT * FROM server_jobs ORDER BY created_at DESC LIMIT ?;')
        .all(limit) as Record<string, unknown>[];
      return rows
        .filter((row) => activeWorkIds.has(String(row.work_id)))
        .map((row) => mapJob(row, this.deps.store.userJobsDir(userId)));
    });
  }

  listChapters(userId: string, jobId: string): JobChapterResult[] {
    return this.withUserDb(userId, (sqlite) => {
      const rows = sqlite
        .prepare('SELECT * FROM server_job_chapters WHERE job_id = ? ORDER BY idx ASC;')
        .all(jobId) as Record<string, unknown>[];
      return rows.map(mapChapter);
    });
  }

  listEvents(userId: string, jobId: string, after = 0): JobEvent[] {
    return this.withUserDb(userId, (sqlite) => {
      const rows = sqlite
        .prepare(
          'SELECT seq, type, message, payload_json, created_at FROM server_job_events WHERE job_id = ? AND seq > ? ORDER BY seq ASC;'
        )
        .all(jobId, after) as Record<string, unknown>[];
      return rows.map((row) => ({
        seq: Number(row.seq),
        type: String(row.type),
        message: row.message === null ? null : String(row.message),
        payload: row.payload_json ? (JSON.parse(String(row.payload_json)) as Record<string, unknown>) : null,
        createdAt: Number(row.created_at),
      }));
    });
  }

  getChapterOutput(userId: string, jobId: string, chapterId: string): ChapterOutput | null {
    const job = this.getJob(userId, jobId);
    if (!job) return null;
    const db = this.workPipelineDb(userId, job.workId);
    try {
      const revision = db.sqlite
        .prepare(
          'SELECT id, content, changes_json FROM chapter_revisions WHERE chapter_id = ? ORDER BY version DESC LIMIT 1;'
        )
        .get(chapterId) as { id: string; content: string; changes_json: string | null } | undefined;
      if (!revision) return null;
      const chapter = db.sqlite
        .prepare('SELECT idx, status, word_count FROM chapters WHERE id = ?;')
        .get(chapterId) as { idx: number; status: string; word_count: number | null } | undefined;
      return {
        chapterId,
        idx: chapter ? Number(chapter.idx) : 0,
        status: chapter ? String(chapter.status) : 'unknown',
        revisionId: revision.id,
        content: revision.content,
        changes: revision.changes_json
          ? (JSON.parse(revision.changes_json) as Record<string, unknown>)
          : {},
        words: chapter?.word_count ?? null,
      };
    } finally {
      db.close();
    }
  }

  /** 长篇验收：对某作品跑一次全纬度指标（只读，成本 0）。 */
  async getAcceptance(
    userId: string,
    workId: string,
    options: AcceptanceOptions = {}
  ): Promise<AcceptanceReport | null> {
    const work = this.getWork(userId, workId);
    if (!work) return null;
    const db = this.workPipelineDb(userId, workId);
    try {
      return await acceptanceReport(db.db, workId, options);
    } finally {
      db.close();
    }
  }

  async getCreationLifecycle(userId: string, workId: string) {
    if (!this.getWork(userId, workId)) throw new NotFound('作品不存在');
    const db = this.workPipelineDb(userId, workId);
    try {
      return await getLifecycle(db.db, workId);
    } finally {
      db.close();
    }
  }

  async generateCreationPlan(
    userId: string,
    workId: string,
    input: { stage: CreationStage; authorInput?: string; chapterIdx?: number }
  ) {
    const work = this.getWork(userId, workId);
    if (!work) throw new NotFound('作品不存在');
    const session = this.resolveProviderSession(userId, work.model);
    const db = this.workPipelineDb(userId, workId);
    try {
      return await generateCreationPlan({
        db: db.db,
        workId,
        stage: input.stage,
        session,
        authorInput: input.authorInput,
        chapterIdx: input.chapterIdx,
      });
    } finally {
      db.close();
    }
  }

  async listCreationProposals(userId: string, workId: string) {
    if (!this.getWork(userId, workId)) throw new NotFound('作品不存在');
    const db = this.workPipelineDb(userId, workId);
    try {
      return await listRecentProposals(db.db, workId);
    } finally {
      db.close();
    }
  }

  async getCreationProposal(userId: string, workId: string, proposalId: string) {
    if (!this.getWork(userId, workId)) throw new NotFound('作品不存在');
    const db = this.workPipelineDb(userId, workId);
    try {
      return await getProposal(db.db, workId, proposalId);
    } finally {
      db.close();
    }
  }

  async decideCreationProposal(
    userId: string,
    workId: string,
    proposalId: string,
    accept: boolean
  ) {
    if (!this.getWork(userId, workId)) throw new NotFound('作品不存在');
    const db = this.workPipelineDb(userId, workId);
    try {
      return await decideProposal(db.db, { workId, proposalId, accept, source: 'user' });
    } finally {
      db.close();
    }
  }

  async getDecisionPolicies(userId: string, workId: string) {
    if (!this.getWork(userId, workId)) throw new NotFound('作品不存在');
    const db = this.workPipelineDb(userId, workId);
    try {
      return await listDecisionPolicies(db.db, workId);
    } finally {
      db.close();
    }
  }

  async saveDecisionPolicy(
    userId: string,
    workId: string,
    input: { step: DecisionStep; mode: DecisionMode; timeoutMs?: number }
  ) {
    if (!this.getWork(userId, workId)) throw new NotFound('作品不存在');
    const db = this.workPipelineDb(userId, workId);
    try {
      return await saveDecisionPolicy(db.db, workId, input);
    } finally {
      db.close();
    }
  }

  async setCreationStage(
    userId: string,
    workId: string,
    stage: CreationStage,
    input?: { status?: string; blockers?: string[]; nextAction?: string }
  ) {
    if (!this.getWork(userId, workId)) throw new NotFound('作品不存在');
    const db = this.workPipelineDb(userId, workId);
    try {
      return await setLifecycleStage(db.db, workId, stage, input);
    } finally {
      db.close();
    }
  }

  async importReference(
    userId: string,
    workId: string,
    input: {
      title: string;
      text: string;
      rights: ReferenceRights;
      format: 'txt' | 'md';
      dimensions?: ReferenceDimension[];
    }
  ) {
    if (!this.getWork(userId, workId)) throw new NotFound('作品不存在');
    let session: ProviderSession | null = null;
    try {
      session = this.resolveProviderSession(userId);
    } catch {
      session = null;
    }
    const db = this.workPipelineDb(userId, workId);
    try {
      return await importReferenceSource(db.db, {
        ...input,
        workId,
        session,
      });
    } finally {
      db.close();
    }
  }

  async listReferences(userId: string, workId: string) {
    if (!this.getWork(userId, workId)) throw new NotFound('作品不存在');
    const db = this.workPipelineDb(userId, workId);
    try {
      return await listReferenceSources(db.db, workId);
    } finally {
      db.close();
    }
  }

  async updateReferenceInsight(
    userId: string,
    workId: string,
    insightId: string,
    input: { enabled?: boolean; weight?: number }
  ) {
    if (!this.getWork(userId, workId)) throw new NotFound('作品不存在');
    const db = this.workPipelineDb(userId, workId);
    try {
      await updateReferenceInsight(db.db, {
        workId,
        insightId,
        enabled: input.enabled,
        weight: input.weight,
      });
      return { ok: true };
    } finally {
      db.close();
    }
  }

  async rebuildSemanticIndex(userId: string, workId: string) {
    if (!this.getWork(userId, workId)) throw new NotFound('作品不存在');
    const db = this.workPipelineDb(userId, workId);
    try {
      return await rebuildWorkSemanticIndex(db.db, workId);
    } finally {
      db.close();
    }
  }

  async getCompletionReport(userId: string, workId: string) {
    if (!this.getWork(userId, workId)) throw new NotFound('作品不存在');
    const db = this.workPipelineDb(userId, workId);
    try {
      return await evaluateCompletion(db.db, workId);
    } finally {
      db.close();
    }
  }

  async reviewReaderExperience(
    userId: string,
    workId: string,
    input: { fromIdx?: number; toIdx?: number; authorFocus?: string }
  ) {
    if (!this.getWork(userId, workId)) throw new NotFound('作品不存在');
    const session = this.resolveProviderSession(userId);
    const db = this.workPipelineDb(userId, workId);
    try {
      return await generateReaderReview({
        db: db.db,
        workId,
        session,
        fromIdx: input.fromIdx,
        toIdx: input.toIdx,
        authorFocus: input.authorFocus,
      });
    } finally {
      db.close();
    }
  }

  async addStoryPromise(userId: string, workId: string, input: StoryPromiseInput) {
    if (!this.getWork(userId, workId)) throw new NotFound('作品不存在');
    const db = this.workPipelineDb(userId, workId);
    try {
      return await upsertPromise(db.db, workId, input);
    } finally {
      db.close();
    }
  }

  async updateStoryPromise(
    userId: string,
    workId: string,
    promiseId: string,
    input: { status: StoryPromiseStatus; evidence?: unknown }
  ) {
    if (!this.getWork(userId, workId)) throw new NotFound('作品不存在');
    const db = this.workPipelineDb(userId, workId);
    try {
      await updatePromiseStatus(db.db, {
        workId,
        promiseId,
        status: input.status,
        evidence: input.evidence,
      });
      return { ok: true };
    } finally {
      db.close();
    }
  }

  async adoptCompletion(userId: string, workId: string) {
    if (!this.getWork(userId, workId)) throw new NotFound('作品不存在');
    const db = this.workPipelineDb(userId, workId);
    try {
      const report = await evaluateCompletion(db.db, workId);
      if (!report.ready) {
        throw new BadRequest(
          `完本检查未通过：${report.blockers.map((item) => item.message).join('；')}`
        );
      }
      const lifecycle = await setLifecycleStage(db.db, workId, 'completed', {
        status: 'completed',
        blockers: [],
        nextAction: '作品已冻结；修订、番外或新卷需显式切换阶段',
      });
      return { report, lifecycle };
    } finally {
      db.close();
    }
  }

  /** 漂移报告：写偏 / AI 味趋势（只读）。 */
  async getDriftReport(
    userId: string,
    workId: string,
    options: DriftOptions = {}
  ): Promise<DriftReport | null> {
    const work = this.getWork(userId, workId);
    if (!work) return null;
    const db = this.workPipelineDb(userId, workId);
    try {
      return await driftReport(db.db, workId, options);
    } finally {
      db.close();
    }
  }

  /** 验收报告的 Markdown 版本，供「导出报告」用。 */
  async getAcceptanceMarkdown(
    userId: string,
    workId: string,
    options: AcceptanceOptions = {}
  ): Promise<string | null> {
    const report = await this.getAcceptance(userId, workId, options);
    return report ? formatAcceptanceReport(report) : null;
  }

  async getArtifactAsync(userId: string, jobId: string, name: string): Promise<string | null> {
    const job = this.getJob(userId, jobId);
    if (!job) return null;
    if (!/^[a-zA-Z0-9_.-]+$/.test(name)) return null;
    const file = resolveDataFile(this.deps.store.root, job.storageDir ?? job.baseDir);
    const artifact = join(file, 'exports', name);
    if (!existsSync(artifact)) return null;
    return readFile(artifact, 'utf8');
  }

  cancel(userId: string, jobId: string): boolean {
    const job = this.getJob(userId, jobId);
    if (!job) throw new NotFound('作业不存在');
    if (isTerminal(job.status)) return false;
    if (job.status === 'queued') {
      this.setStatus(userId, jobId, { status: 'cancelled', stopReason: 'cancelled', finishedAt: this.now() });
      this.insertEvent(userId, jobId, 'cancelled', '排队中取消');
      return true;
    }
    this.controllers.get(`${userId}:${jobId}`)?.abort();
    this.stepWaiters.get(`${userId}:${jobId}`)?.resolve(false);
    this.stepWaiters.delete(`${userId}:${jobId}`);
    this.insertEvent(userId, jobId, 'cancelled', '收到取消请求，已中止');
    return true;
  }

  /** 按阶段确认：放行当前暂停的作业继续下一章。 */
  resume(userId: string, jobId: string): boolean {
    const key = `${userId}:${jobId}`;
    const waiter = this.stepWaiters.get(key);
    if (!waiter) return false;
    this.stepWaiters.delete(key);
    waiter.resolve(true);
    return true;
  }

  // ---------------- 队列 ----------------

  markInterruptedOnStartup(): number {
    let total = 0;
    for (const user of this.deps.store.listUsers()) {
      this.withUserDb(user.id, (sqlite) => {
        const rows = sqlite.prepare("SELECT id FROM server_jobs WHERE status IN ('running', 'paused');").all() as { id: string }[];
        const stmt = sqlite.prepare(
          "UPDATE server_jobs SET status = 'interrupted', stop_reason = 'interrupted', finished_at = ? WHERE id = ? AND status IN ('running', 'paused');"
        );
        for (const row of rows) {
          stmt.run(this.now(), row.id);
          total += 1;
        }
      });
      for (const job of this.listJobs(user.id, 200)) {
        if (job.status === 'interrupted' && job.stopReason === 'interrupted' && job.finishedAt === null) {
          this.insertEvent(user.id, job.id, 'interrupted', '进程重启：作业状态标记为 interrupted');
        }
      }
    }
    return total;
  }

  startWorker(intervalMs = 1000): () => void {
    let stopped = false;
    let timer: NodeJS.Timeout | null = null;
    let lastProposalSweep = 0;
    const tick = async () => {
      if (stopped) return;
      if (Date.now() - lastProposalSweep >= 5000) {
        lastProposalSweep = Date.now();
        try {
          await this.sweepExpiredProposalsForAllUsers();
        } catch (error) {
          this.lastTickError = error instanceof Error ? error.message : String(error);
        }
      }
      if (!this.runningKey) {
        try {
          await this.runNextQueued();
        } catch (error) {
          this.lastTickError = error instanceof Error ? error.message : String(error);
        }
      }
      if (!stopped) timer = setTimeout(() => void tick(), intervalMs);
    };
    timer = setTimeout(() => void tick(), intervalMs);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }

  private async sweepExpiredProposalsForAllUsers(): Promise<void> {
    for (const user of this.deps.store.listUsers()) {
      for (const work of this.listWorks(user.id)) {
        const db = this.workPipelineDb(user.id, work.id);
        try {
          await processExpiredProposals(db.db);
        } finally {
          db.close();
        }
      }
    }
  }

  getLastTickError(): string | null {
    return this.lastTickError;
  }

  isRunning(): boolean {
    return this.runningKey !== null;
  }

  countQueued(): number {
    let n = 0;
    for (const user of this.deps.store.listUsers()) {
      n += this.withUserDb(user.id, (sqlite) => {
        const row = sqlite.prepare("SELECT COUNT(*) AS n FROM server_jobs WHERE status = 'queued';").get() as {
          n: number;
        };
        return row.n;
      });
    }
    return n;
  }

  stats(): { tables: number; schemaVersion: number } {
    const first = this.deps.store.listUsers()[0];
    if (!first) return { tables: 0, schemaVersion: 0 };
    return this.withUserDb(first.id, (sqlite) => {
      const tables = sqlite
        .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%';")
        .get() as { n: number };
      const version = sqlite.prepare('SELECT MAX(version) AS version FROM __user_migrations;').get() as {
        version: number | null;
      };
      return { tables: tables.n, schemaVersion: version.version ?? 0 };
    });
  }

  /** 全局串行：扫所有用户，按创建时间取最早的一个排队作业。 */
  async runNextQueued(): Promise<{ userId: string; job: JobRecord; result: AutoWriteResult } | null> {
    if (this.runningKey) throw new Error(`已有作业在跑：${this.runningKey}`);
    let picked: { userId: string; job: JobRecord } | null = null;
    for (const user of this.deps.store.listUsers()) {
      for (const job of this.listJobs(user.id, 200)) {
        if (job.status !== 'queued') continue;
        const retryAt = this.autoRetryAfter.get(job.id) ?? 0;
        if (this.now() < retryAt) continue;
        if (!picked || job.createdAt < picked.job.createdAt) picked = { userId: user.id, job };
      }
    }
    if (!picked) return null;
    const result = await this.runJob(picked.userId, picked.job.id);
    return { userId: picked.userId, job: picked.job, result };
  }

  async runJob(userId: string, jobId: string): Promise<AutoWriteResult> {
    const job = this.getJob(userId, jobId);
    if (!job) throw new NotFound('作业不存在');
    if (job.status === 'running') throw new Error(`作业已在运行：${jobId}`);
    const work = this.getWork(userId, job.workId);
    if (!work) throw new NotFound('作品不存在');

    ensureTools();
    const key = `${userId}:${jobId}`;
    const controller = new AbortController();
    this.controllers.set(key, controller);
    this.runningKey = key;
    this.setStatus(userId, jobId, { status: 'running', startedAt: this.now() });
    this.insertEvent(userId, jobId, 'running', '开始执行');

    let db: PipelineDb | null = null;
    try {
      await mkdir(job.storageDir ?? job.baseDir, { recursive: true });
      db = this.workPipelineDb(userId, job.workId);
      await this.ensureWorkRow(db.db, job, work);
      const resolved = this.resolveProvider(userId);

      const stepWaiters = this.stepWaiters;
      const confirmStep = job.stepMode
        ? async (info: { idx: number; status: string; words?: number }): Promise<boolean> => {
            if (controller.signal.aborted) return false;
            this.setStatus(userId, jobId, { status: 'paused' });
            this.insertEvent(userId, jobId, 'paused', `第 ${info.idx} 章已完成，等待确认继续`);
            const go = await new Promise<boolean>((resolve) => {
              const timer = setTimeout(() => {
                stepWaiters.delete(key);
                this.insertEvent(userId, jobId, 'running', '等待确认超时，自动继续');
                resolve(true);
              }, STEP_CONFIRM_TIMEOUT_MS);
              stepWaiters.set(key, { resolve: (value) => { clearTimeout(timer); resolve(value); } });
            });
            stepWaiters.delete(key);
            if (controller.signal.aborted) return false;
            this.setStatus(userId, jobId, { status: 'running' });
            if (go) this.insertEvent(userId, jobId, 'running', `已确认，继续第 ${info.idx + 1} 章`);
            return go;
          }
        : undefined;

      const result = await autoWriteChapters({
        db: db.db,
        workId: job.workId,
        count: job.chapters,
        provider: resolved.provider,
        providerConfig: resolved.config,
        model: work.model,
        roleModels: resolved.roleModels,
        contextWindow: resolved.contextWindow,
        maxOutputTokens: resolved.maxOutputTokens,
        ask: async () => true,
        planFirst: job.planFirst === true,
        parallelPlanning: job.parallelPlanning === true,
        planBuffer: job.planBuffer ?? 5,
        mode: job.stepMode ? 'step' : 'auto',
        enableCritic: true,
        enablePolisher: true,
        confirmStep,
        rulebook: RULEBOOK,
        checkpointStore: createFsCheckpointStore(join(this.deps.store.userRoot(userId), 'works', job.workId, 'checkpoints')),
        chapterTimeoutMs: this.deps.chapterTimeoutMs,
        maxDurationMs: 12 * 60 * 60 * 1000,
        retryRejected: 3,
        autoRepairRounds: job.parallelPlanning ? 4 : 3,
        onProgress: (message) => {
          this.insertEvent(userId, jobId, classifyProgress(message), message);
        },
        signal: controller.signal,
      });

      await this.collectChapters(userId, jobId, db.db, result);
      const status: JobStatus = controller.signal.aborted
        ? 'cancelled'
        : result.stoppedReason === 'done'
          ? 'done'
          : 'failed';
      if (
        status === 'failed' &&
        result.stoppedReason !== 'paused' &&
        result.stoppedReason !== 'aborted' &&
        result.stoppedReason !== 'budget' &&
        this.scheduleAutoRetry(
          userId,
          jobId,
          result.chapters.at(-1)?.failure ?? result.stoppedReason
        )
      ) {
        await this.writeArtifacts(job, db.db, result);
        return result;
      }
      this.autoRetryAttempts.delete(jobId);
      this.autoRetryAfter.delete(jobId);
      this.setStatus(userId, jobId, {
        status,
        stopReason: result.stoppedReason,
        error: status === 'failed' ? (result.chapters.at(-1)?.failure ?? result.stoppedReason) : null,
        finishedAt: this.now(),
        totalOutputTokens: result.outputTokens,
      });
      this.insertEvent(
        userId,
        jobId,
        status === 'done' ? 'done' : 'failed',
        status === 'done' ? '作业完成' : `作业结束：${result.stoppedReason}`,
        { chapters: result.chapters.length, stopReason: result.stoppedReason }
      );
      await this.writeArtifacts(job, db.db, result);
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const cancelled = controller.signal.aborted;
      if (!cancelled && this.scheduleAutoRetry(userId, jobId, message)) {
        this.insertEvent(userId, jobId, 'retry', '作业异常已进入自动接续队列');
        throw error;
      }
      this.autoRetryAttempts.delete(jobId);
      this.autoRetryAfter.delete(jobId);
      this.setStatus(userId, jobId, {
        status: cancelled ? 'cancelled' : 'failed',
        stopReason: cancelled ? 'aborted' : 'error',
        error: message,
        finishedAt: this.now(),
      });
      this.insertEvent(userId, jobId, cancelled ? 'cancelled' : 'failed', message);
      throw error;
    } finally {
      this.controllers.delete(key);
      this.runningKey = null;
      db?.close();
    }
  }

  // ---------------- 内部 ----------------

  private insertEvent(
    userId: string,
    jobId: string,
    type: string,
    message?: string,
    payload?: Record<string, unknown>
  ): void {
    const createdAt = this.now();
    let seq = 1;
    this.withUserDb(userId, (sqlite) => {
      const row = sqlite
        .prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM server_job_events WHERE job_id = ?;')
        .get(jobId) as { seq: number };
      seq = row.seq;
      sqlite
        .prepare(
          'INSERT INTO server_job_events (job_id, seq, type, message, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?);'
        )
        .run(jobId, seq, type, message ?? null, payload ? JSON.stringify(payload) : null, createdAt);
    });
    this.deps.onEvent?.(userId, jobId, {
      seq,
      type,
      message: message ?? null,
      payload: payload ?? null,
      createdAt,
    });
  }

  private scheduleAutoRetry(userId: string, jobId: string, reason: string): boolean {
    const attempts = this.autoRetryAttempts.get(jobId) ?? 0;
    if (attempts >= 2) return false;
    const delayMs = 60_000 * 2 ** attempts;
    this.autoRetryAttempts.set(jobId, attempts + 1);
    this.autoRetryAfter.set(jobId, this.now() + delayMs);
    this.setStatus(userId, jobId, {
      status: 'queued',
      stopReason: null,
      error: null,
      finishedAt: null,
    });
    this.insertEvent(
      userId,
      jobId,
      'retry',
      `自动接续 ${attempts + 1}/2：${reason}；${Math.round(delayMs / 1000)} 秒后重新入队`
    );
    return true;
  }

  private setStatus(
    userId: string,
    jobId: string,
    fields: Partial<{
      status: JobStatus;
      stopReason: string | null;
      error: string | null;
      startedAt: number | null;
      finishedAt: number | null;
      totalOutputTokens: number;
    }>
  ): void {
    const pairs: [string, string][] = [
      ['status', 'status'],
      ['stopReason', 'stop_reason'],
      ['error', 'error'],
      ['startedAt', 'started_at'],
      ['finishedAt', 'finished_at'],
      ['totalOutputTokens', 'total_output_tokens'],
    ];
    const sets: string[] = [];
    const values: (string | number | null)[] = [];
    for (const [key, column] of pairs) {
      if (!(key in fields)) continue;
      sets.push(`${column} = ?`);
      values.push((fields as Record<string, string | number | null>)[key]);
    }
    if (sets.length === 0) return;
    values.push(jobId);
    this.withUserDb(userId, (sqlite) => {
      sqlite.prepare(`UPDATE server_jobs SET ${sets.join(', ')} WHERE id = ?;`).run(...values);
    });
  }

  private async ensureWorkRow(db: AppDb, job: JobRecord, work: WorkRecord): Promise<void> {
    const existing = await db.select({ id: works.id }).from(works).where(eq(works.id, job.workId)).limit(1);
    if (existing.length > 0) return;
    const now = this.now();
    await db.insert(works).values({
      id: job.workId,
      title: work.name,
      genre: work.genre,
      premise: work.premise,
      hardRulesJson: '[]',
      targetWordsPerChapter: work.targetWords,
      narrativePerson: 'third',
      narrativeVoice: 'limited',
      createdAt: now,
      updatedAt: now,
    });
  }

  private async collectChapters(userId: string, jobId: string, db: AppDb, result: AutoWriteResult): Promise<void> {
    const revisionMap = new Map<string, string>();
    for (const chapter of result.chapters) {
      const rows = await db
        .select({ id: chapterRevisions.id })
        .from(chapterRevisions)
        .where(eq(chapterRevisions.chapterId, chapter.chapterId))
        .limit(1);
      if (rows[0]) revisionMap.set(chapter.chapterId, rows[0].id);
    }

    const sqlite = this.userDb(userId);
    try {
      const stmt = sqlite.prepare(
        `INSERT INTO server_job_chapters
         (job_id, chapter_id, idx, status, words, attempts, duration_ms, output_tokens, failure, revision_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(job_id, chapter_id) DO UPDATE SET
           status = excluded.status, words = excluded.words, attempts = excluded.attempts,
           duration_ms = excluded.duration_ms, output_tokens = excluded.output_tokens,
           failure = excluded.failure, revision_id = excluded.revision_id, updated_at = excluded.updated_at;`
      );
      for (const chapter of result.chapters) {
        stmt.run(
          jobId,
          chapter.chapterId,
          chapter.idx,
          chapter.status,
          chapter.words ?? null,
          chapter.attempts,
          null,
          null,
          chapter.failure ?? null,
          revisionMap.get(chapter.chapterId) ?? null,
          this.now()
        );
      }
    } finally {
      sqlite.close();
    }

    for (const chapter of result.chapters) {
      this.insertEvent(userId, jobId, 'chapter', `第 ${chapter.idx} 章：${chapter.status}`, {
        chapterId: chapter.chapterId,
        idx: chapter.idx,
        status: chapter.status,
        words: chapter.words ?? null,
        attempts: chapter.attempts,
        failure: chapter.failure ?? null,
      });
    }
  }

  private async writeArtifacts(job: JobRecord, db: AppDb, result: AutoWriteResult): Promise<void> {
    const dir = join(job.storageDir ?? job.baseDir, 'exports');
    await mkdir(dir, { recursive: true });

    const chapters = await db
      .select({
        chapterId: chapterRevisions.chapterId,
        content: chapterRevisions.content,
        version: chapterRevisions.version,
      })
      .from(chapterRevisions);
    const byChapter = new Map<string, { version: number; content: string }[]>();
    for (const row of chapters) {
      const list = byChapter.get(row.chapterId) ?? [];
      list.push({ version: row.version, content: row.content });
      byChapter.set(row.chapterId, list);
    }

    const parts: string[] = [`# ${job.workTitle}`, ''];
    for (const chapter of result.chapters) {
      const revisions = (byChapter.get(chapter.chapterId) ?? []).sort((a, b) => b.version - a.version);
      if (!revisions[0]) continue;
      parts.push(`## 第${chapter.idx}章`, '', revisions[0].content, '');
    }
    await writeFile(join(dir, 'fulltext.md'), parts.join('\n'), 'utf8');

    const cost = await estimateCost(db, job.workId);
    await writeFile(join(dir, 'cost.json'), JSON.stringify({ jobId: job.id, workId: job.workId, cost }, null, 2), 'utf8');
    await writeFile(
      join(dir, 'summary.json'),
      JSON.stringify(
        {
          jobId: job.id,
          workId: job.workId,
          workTitle: job.workTitle,
          requested: job.chapters,
          landed: result.chapters.filter((chapter) => chapter.status === 'canonical').length,
          stopReason: result.stoppedReason,
          totalOutputTokens: result.outputTokens,
          chapters: result.chapters,
        },
        null,
        2
      ),
      'utf8'
    );
  }
}

