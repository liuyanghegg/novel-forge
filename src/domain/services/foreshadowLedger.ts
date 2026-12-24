import { and, eq, inArray } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { foreshadows } from '@/db/schema';

/**
 * 伏笔账本管理：把「埋了不收」从提示词问题升级为可观测 + 可调度 + 可清理的工程问题。
 *
 * 实测教训（100 章）：189 次 setup、0 次 payoff，150 条全部逾期。
 * 两个根因：
 *   1. 提示词从不要求回收，模型也没理由主动收（埋新线索比收拾旧线索容易）；
 *   2. 上下文把 150 条伏笔全塞进快照，模型看不到「哪条该收了」，只会看到一大片 open。
 *
 * 本模块提供四件事：
 *   - dueForeshadows：按「埋设章龄 + tier」排出**待回收队列**，只取最该收的几条；
 *   - foreshadowHealth：埋/收/逾期/最长未收章龄，作为验收与漂移的公共口径；
 *   - pruneForeshadows：批量收/弃（用于清理历史债）；
 *   - pickContextForeshadows：给上下文用的筛选（只放待收 + 近期埋设，不含已收/已弃）。
 */

export type ForeshadowRow = typeof foreshadows.$inferSelect;

export type ForeshadowHealth = {
  total: number;
  pending: number;
  paid: number;
  dropped: number;
  /** 埋设超过 ageLimit 章仍未收 */
  overdue: number;
  /** 待收条目里最老的埋设章龄 */
  oldestPendingAge: number;
  /** 最近 20 章内新增（看是否刹住） */
  recentSetups: number;
  /** 最近 20 章内回收 */
  recentPayoffs: number;
};

export type DueOptions = {
  /** 当前写到第几章 */
  chapterIdx: number;
  /** 超过多少章算逾期（默认 10） */
  ageLimit?: number;
  /** 最多返回几条（默认 6，避免上下文膨胀） */
  limit?: number;
};

/**
 * 待回收队列：按「逾期章龄降序 + tier 升序」排序。
 * 只返回仍 pending 且埋设章 ≤ 当前章的条目。
 */
export function rankDueForeshadows(rows: ForeshadowRow[], options: DueOptions): ForeshadowRow[] {
  const ageLimit = options.ageLimit ?? 10;
  const limit = options.limit ?? 6;
  return rows
    .filter(
      (row) =>
        row.status !== 'paid' &&
        row.status !== 'dropped' &&
        row.setupChapterIdx != null &&
        row.setupChapterIdx <= options.chapterIdx
    )
    .map((row) => ({
      row,
      age: options.chapterIdx - (row.setupChapterIdx ?? 0),
      tier: row.tier ?? 2,
    }))
    .sort((a, b) => {
      // 先按是否逾期，再按章龄，再按 tier（tier 越小越重要）
      const aOverdue = a.age >= ageLimit ? 1 : 0;
      const bOverdue = b.age >= ageLimit ? 1 : 0;
      if (aOverdue !== bOverdue) return bOverdue - aOverdue;
      if (a.age !== b.age) return b.age - a.age;
      if (a.tier !== b.tier) return a.tier - b.tier;
      return (a.row.setupChapterIdx ?? 0) - (b.row.setupChapterIdx ?? 0);
    })
    .slice(0, limit)
    .map((item) => item.row);
}

/** 健康度：验收与漂移报告共用这一口径，避免两处判定不一致。 */
export function summarizeForeshadowHealth(
  rows: ForeshadowRow[],
  chapterIdx: number,
  ageLimit = 10
): ForeshadowHealth {
  const pending = rows.filter(
    (row) => row.setupChapterIdx != null && row.status !== 'paid' && row.status !== 'dropped'
  );
  const paid = rows.filter((row) => row.status === 'paid');
  const dropped = rows.filter((row) => row.status === 'dropped');
  const overdue = pending.filter((row) => chapterIdx - (row.setupChapterIdx ?? 0) >= ageLimit);
  const ages = pending.map((row) => chapterIdx - (row.setupChapterIdx ?? 0));
  return {
    total: rows.length,
    pending: pending.length,
    paid: paid.length,
    dropped: dropped.length,
    overdue: overdue.length,
    oldestPendingAge: ages.length > 0 ? Math.max(...ages) : 0,
    recentSetups: rows.filter((row) => (row.setupChapterIdx ?? 0) > chapterIdx - 20).length,
    recentPayoffs: paid.filter((row) => (row.payoffChapterIdx ?? 0) > chapterIdx - 20).length,
  };
}

/** 批量回收/放弃：用于清理历史债（一章里收掉一批，避免读者觉得突兀）。 */
export async function batchResolveForeshadows(
  db: AppDb,
  params: {
    workId: string;
    codes: string[];
    action: 'payoff' | 'drop';
    chapterIdx: number;
    reason?: string;
  }
): Promise<{ updated: number; missing: string[] }> {
  if (params.codes.length === 0) return { updated: 0, missing: [] };
  const rows = await db
    .select({ id: foreshadows.id, code: foreshadows.code })
    .from(foreshadows)
    .where(and(eq(foreshadows.workId, params.workId), inArray(foreshadows.code, params.codes)));
  const found = new Set(rows.map((row) => row.code));
  const missing = params.codes.filter((code) => !found.has(code));
  if (rows.length > 0) {
    await db
      .update(foreshadows)
      .set(
        params.action === 'payoff'
          ? { status: 'paid', payoffChapterIdx: params.chapterIdx }
          : { status: 'dropped', payoffChapterIdx: null }
      )
      .where(
        and(
          eq(foreshadows.workId, params.workId),
          inArray(
            foreshadows.id,
            rows.map((row) => row.id)
          )
        )
      );
  }
  return { updated: rows.length, missing };
}

/** 写前上下文用的筛选：只放「待收队列 + 近期新埋」，已收/已弃不进上下文。 */
export function pickContextForeshadows(rows: ForeshadowRow[], chapterIdx: number, limit = 8): ForeshadowRow[] {
  const pending = rows.filter(
    (row) =>
      row.status !== 'paid' &&
      row.status !== 'dropped' &&
      row.setupChapterIdx != null &&
      row.setupChapterIdx <= chapterIdx
  );
  const due = rankDueForeshadows(pending, { chapterIdx, limit: Math.ceil(limit / 2) });
  const dueIds = new Set(due.map((row) => row.id));
  const recent = pending
    .filter((row) => !dueIds.has(row.id))
    .sort((a, b) => (b.setupChapterIdx ?? 0) - (a.setupChapterIdx ?? 0))
    .slice(0, limit - due.length);
  return [...due, ...recent];
}

