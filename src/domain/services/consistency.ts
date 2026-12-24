import { and, asc, desc, eq } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import {
  chapterRevisions,
  chapters,
  entities,
  entityStates,
  factSnapshots,
  foreshadows,
  works,
  workStates,
} from '@/db/schema';
import { extractPersonName } from '@/lib/text';

export type ConsistencyIssue = {
  code: 'N001' | 'N002' | 'N003' | 'N004' | 'N005';
  severity: 'error' | 'warning';
  message: string;
  chapterIdx?: number;
};

const VALID_SLOTS = new Set(['晨', '午', '午後', '夜', '凌晨', '黄昏', '清晨', '夜里']);

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * 跨章一致性检查（纯本地，不调模型）：
 * N001 主角称谓缺失 / N002 时间线倒退 / N003 伏笔回收缺 setup /
 * N004 伏笔逾期未收 / N005 快照与实体不一致。
 */
export async function consistencyCheck(db: AppDb, workId: string): Promise<ConsistencyIssue[]> {
  const issues: ConsistencyIssue[] = [];

  const workRows = await db.select().from(works).where(eq(works.id, workId)).limit(1);
  const work = workRows[0];
  if (!work) return [{ code: 'N001', severity: 'error', message: '作品不存在' }];

  const chapterRows = await db
    .select()
    .from(chapters)
    .where(eq(chapters.workId, workId))
    .orderBy(asc(chapters.idx));
  const landed = chapterRows.filter((row) => row.status === 'canonical');

  // N001：主角名应在每章正文出现。
  const protagonist =
    extractPersonName(work.protagonist) ||
    work.protagonist?.trim().split(/[，,、；;\s]/)[0] ||
    '';
  if (protagonist) {
    for (const chapter of landed) {
      const revisionId = chapter.canonicalRevisionId ?? chapter.currentRevisionId;
      if (!revisionId) continue;
      const revRows = await db
        .select({ content: chapterRevisions.content })
        .from(chapterRevisions)
        .where(eq(chapterRevisions.id, revisionId))
        .limit(1);
      const content = revRows[0]?.content ?? '';
      if (content && !content.includes(protagonist)) {
        issues.push({
          code: 'N001',
          severity: 'error',
          chapterIdx: chapter.idx,
          message: `第${chapter.idx}章正文未出现主角「${protagonist}」`,
        });
      }
    }
  }

  // N001 另一半：别名不得与其他实体的正式名冲突。
  const allEntities = await db
    .select({ id: entities.id, name: entities.name, aliasesJson: entities.aliasesJson })
    .from(entities)
    .where(eq(entities.workId, workId));
  if (allEntities.length > 1) {
    const byName = new Map(allEntities.map((item) => [item.name, item.id]));
    for (const item of allEntities) {
      const aliases = parseJson<string[]>(item.aliasesJson, []);
      for (const alias of aliases) {
        const owner = byName.get(alias);
        if (owner && owner !== item.id) {
          issues.push({
            code: 'N001',
            severity: 'warning',
            message: `实体「${item.name}」的别名「${alias}」与另一个实体正式名冲突`,
          });
        }
      }
    }
  }

  // N002：时间线 day 单调不减、slot 合法。
  const timelineRows = await db
    .select()
    .from(workStates)
    .where(and(eq(workStates.workId, workId), eq(workStates.key, 'timeline')))
    .orderBy(asc(workStates.chapterIdx));
  let lastDay = -Infinity;
  for (const row of timelineRows) {
    const value = parseJson<{ day?: number; slot?: string }>(row.valueJson, {});
    const day = typeof value.day === 'number' ? value.day : undefined;
    if (day !== undefined) {
      if (day < lastDay) {
        issues.push({
          code: 'N002',
          severity: 'error',
          chapterIdx: row.chapterIdx,
          message: `第${row.chapterIdx}章时间线倒退：上一节点 day=${lastDay}，本章 day=${day}`,
        });
      }
      lastDay = Math.max(lastDay, day);
    }
    if (value.slot && !VALID_SLOTS.has(value.slot)) {
      issues.push({
        code: 'N002',
        severity: 'warning',
        chapterIdx: row.chapterIdx,
        message: `第${row.chapterIdx}章时间槽「${value.slot}」不在约定集合内`,
      });
    }
  }

  // N003 / N004：伏笔必须有 setup 才能 payoff；逾期未收给告警。
  const foreshadowRows = await db
    .select()
    .from(foreshadows)
    .where(eq(foreshadows.workId, workId));
  const maxLandedIdx = landed.length > 0 ? landed[landed.length - 1].idx : 0;
  for (const item of foreshadowRows) {
    if (item.status === 'payoff' && item.setupChapterIdx == null) {
      issues.push({
        code: 'N003',
        severity: 'error',
        message: `伏笔「${item.code}」标记了回收，但没有对应的埋设章节`,
      });
    }
    if (item.status === 'setup' && item.setupChapterIdx != null) {
      const age = maxLandedIdx - item.setupChapterIdx;
      if (age >= 10) {
        issues.push({
          code: 'N004',
          severity: 'warning',
          chapterIdx: item.setupChapterIdx,
          message: `伏笔「${item.code}」自第${item.setupChapterIdx}章埋设，已 ${age} 章未回收`,
        });
      }
    }
  }

  // N005：最新快照 asOf 不应超过最大已落地章；快照里的角色必须存在于实体表。
  const snapshotRows = await db
    .select()
    .from(factSnapshots)
    .where(eq(factSnapshots.workId, workId))
    .orderBy(desc(factSnapshots.asOfChapterIdx))
    .limit(1);
  const snapshot = snapshotRows[0];
  if (snapshot) {
    if (snapshot.asOfChapterIdx > maxLandedIdx) {
      issues.push({
        code: 'N005',
        severity: 'error',
        message: `快照 asOf=${snapshot.asOfChapterIdx} 超过最大已落地章 ${maxLandedIdx}`,
      });
    }
    const payload = parseJson<{ characters?: { id: string }[] }>(snapshot.payloadJson, {});
    const snapshotIds = (payload.characters ?? []).map((item) => item.id);
    if (snapshotIds.length > 0) {
      const entityRows = await db
        .select({ id: entities.id })
        .from(entities)
        .where(eq(entities.workId, workId));
      const known = new Set(entityRows.map((row) => row.id));
      const missing = snapshotIds.filter((id) => !known.has(id));
      if (missing.length > 0) {
        issues.push({
          code: 'N005',
          severity: 'error',
          message: `快照引用了不存在的实体：${missing.join('、')}`,
        });
      }
    }
  }

  // N005 另一半：entityStates 的 chapterIdx 不应超过最大已落地章。
  const stateRows = await db
    .select({ chapterIdx: entityStates.chapterIdx, entityId: entityStates.entityId })
    .from(entityStates)
    .innerJoin(entities, eq(entityStates.entityId, entities.id))
    .where(eq(entities.workId, workId))
    .orderBy(desc(entityStates.chapterIdx))
    .limit(1);
  if (stateRows[0] && stateRows[0].chapterIdx > maxLandedIdx) {
    issues.push({
      code: 'N005',
      severity: 'warning',
      chapterIdx: stateRows[0].chapterIdx,
      message: `实体状态领先于已落地章节（状态章号 ${stateRows[0].chapterIdx} > 已落地 ${maxLandedIdx}）`,
    });
  }

  return issues;
}
