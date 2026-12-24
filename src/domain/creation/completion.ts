import { and, eq } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { chapters, foreshadows, storyPromises } from '@/db/schema';

export type CompletionBlocker = {
  code: string;
  message: string;
  evidence?: unknown;
};

export type CompletionReport = {
  ready: boolean;
  blockers: CompletionBlocker[];
  promises: {
    total: number;
    open: number;
    fulfilled: number;
    openEnded: number;
    dropped: number;
  };
  chapters: {
    total: number;
    canonical: number;
    pending: number;
  };
  foreshadows: {
    open: number;
    paid: number;
    dropped: number;
  };
};

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function evaluateCompletion(db: AppDb, workId: string): Promise<CompletionReport> {
  const promises = await db
    .select()
    .from(storyPromises)
    .where(eq(storyPromises.workId, workId));
  const chapterRows = await db
    .select({ status: chapters.status })
    .from(chapters)
    .where(eq(chapters.workId, workId));
  const foreshadowRows = await db
    .select({ status: foreshadows.status })
    .from(foreshadows)
    .where(eq(foreshadows.workId, workId));
  const promiseStats = {
    total: promises.length,
    open: promises.filter((row) => row.status === 'open').length,
    fulfilled: promises.filter((row) => row.status === 'fulfilled').length,
    openEnded: promises.filter((row) => row.status === 'open_ended').length,
    dropped: promises.filter((row) => row.status === 'dropped').length,
  };
  const chapterStats = {
    total: chapterRows.length,
    canonical: chapterRows.filter((row) => row.status === 'canonical').length,
    pending: chapterRows.filter((row) => row.status !== 'canonical' && row.status !== 'planned').length,
  };
  const foreshadowStats = {
    open: foreshadowRows.filter((row) => row.status === 'open' || row.status === 'setup').length,
    paid: foreshadowRows.filter((row) => row.status === 'paid').length,
    dropped: foreshadowRows.filter((row) => row.status === 'dropped').length,
  };
  const blockers: CompletionBlocker[] = [];
  if (promiseStats.total === 0) {
    blockers.push({
      code: 'C001',
      message: '还没有可验收的剧情承诺，不能判定完本',
    });
  }
  for (const promise of promises) {
    if (promise.status === 'open') {
      blockers.push({
        code: 'C002',
        message: `剧情承诺尚未兑现：${promise.title}`,
        evidence: { promiseId: promise.id, kind: promise.kind, targetChapter: promise.targetChapter },
      });
      continue;
    }
    if (promise.status === 'dropped') {
      blockers.push({
        code: 'C003',
        message: `主动放弃的承诺不能计作自然收束：${promise.title}`,
        evidence: { promiseId: promise.id },
      });
      continue;
    }
    const evidence = parseJson<unknown[]>(promise.evidenceJson, []);
    if ((promise.status === 'fulfilled' || promise.status === 'open_ended') && evidence.length === 0) {
      blockers.push({
        code: 'C004',
        message: `承诺缺少正文证据：${promise.title}`,
        evidence: { promiseId: promise.id },
      });
    }
  }
  for (const promise of promises) {
    if (
      (promise.kind === 'mainline' || promise.kind === 'ending' || promise.kind === 'foreshadow') &&
      promise.status === 'open_ended'
    ) {
      blockers.push({
        code: 'C005',
        message: `核心承诺不能以开放结局代替兑现：${promise.title}`,
        evidence: { promiseId: promise.id, kind: promise.kind },
      });
    }
  }
  if (chapterStats.total > 0 && chapterStats.canonical !== chapterStats.total) {
    blockers.push({
      code: 'C006',
      message: `仍有 ${chapterStats.total - chapterStats.canonical} 章未成为正式章节`,
    });
  }
  if (foreshadowStats.open > 0) {
    const rows = await db
      .select({ code: foreshadows.code, status: foreshadows.status })
      .from(foreshadows)
      .where(and(eq(foreshadows.workId, workId), eq(foreshadows.status, 'open')));
    blockers.push({
      code: 'C007',
      message: `还有 ${foreshadowStats.open} 条伏笔未处理`,
      evidence: rows.slice(0, 20),
    });
  }
  return {
    ready: blockers.length === 0,
    blockers,
    promises: promiseStats,
    chapters: chapterStats,
    foreshadows: foreshadowStats,
  };
}
