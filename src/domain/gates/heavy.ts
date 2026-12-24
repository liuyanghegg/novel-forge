import { and, desc, eq, lte } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { chapterBlueprints, entities, foreshadows, workStates } from '@/db/schema';
import type { Changes } from '@/domain/protocol/changes';
import {
  scoreAntiAi,
  type AntiAiResult,
  type AntiAiRulebook,
} from '@/domain/rules/antiAi';
import type { GateFailure } from './light';
import { extractPersonName } from '@/lib/text';

export type HeavyGateInput = {
  db: AppDb;
  workId: string;
  chapterId: string;
  chapterIdx: number;
  content: string;
  changes: Changes;
  rulebook: AntiAiRulebook;
  maxAiFlavorHits: number;
  draftHits?: number | null;
  unknownEntityLimit?: number;
  extraEntityLimit?: number;
  foreshadowOverdueLimit?: number;
  /** 主角固定姓名；不传则跳过 H008 检查 */
  protagonistName?: string | null;
};

export type HeavyGateResult = {
  passed: boolean;
  failures: GateFailure[];
  warnings: string[];
  metrics: {
    aiFlavorHits: number;
    draftHits: number | null;
    newEntities: number;
    bitPartEntities: number;
    missingMustAppear: string[];
    overdueForeshadows: string[];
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

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let from = 0;
  while (true) {
    const index = haystack.indexOf(needle, from);
    if (index === -1) break;
    count += 1;
    from = index + needle.length;
  }
  return count;
}

/**
 * 重量门禁：可以慢，但不能误放行。
 * H001 死者出场 / H002 新实体超量 / H003 蓝图出场缺失 / H004 AI 味
 * H005 时间线倒退 / H006 外貌冲突 / H007 伏笔逾期 / H008 主角改名或别称造新实体
 */
export async function runHeavyGate(input: HeavyGateInput): Promise<HeavyGateResult> {
  const failures: GateFailure[] = [];
  const warnings: string[] = [];

  const blueprintRows = await input.db
    .select({
      mustAppearJson: chapterBlueprints.mustAppearJson,
      povEntityId: chapterBlueprints.povEntityId,
    })
    .from(chapterBlueprints)
    .where(
      and(
        eq(chapterBlueprints.chapterId, input.chapterId),
        eq(chapterBlueprints.isActive, 1)
      )
    )
    .limit(1);
  const mustAppearIds = parseJson<string[]>(blueprintRows[0]?.mustAppearJson, []);
  const povEntityId = blueprintRows[0]?.povEntityId ?? null;

  const entityRows = await input.db
    .select({
      id: entities.id,
      kind: entities.kind,
      name: entities.name,
      aliasesJson: entities.aliasesJson,
      status: entities.status,
      profileJson: entities.profileJson,
    })
    .from(entities)
    .where(eq(entities.workId, input.workId));

  const entityById = new Map(entityRows.map((row) => [row.id, row]));

  // H001：已死亡角色在正文中有动作性出现
  for (const row of entityRows) {
    if (row.status !== 'dead') continue;
    const names = [row.name, ...parseJson<string[]>(row.aliasesJson, [])];
    const mentioned = names.some((name) => countOccurrences(input.content, name) > 0);
    if (mentioned) {
      failures.push({
        code: 'H001',
        message: `已死亡角色「${row.name}」在本章出现，需确认是否为回忆/转述`,
        field: row.id,
      });
    }
  }

  // H008：主角不能改名。
  // 真实案例：蓝图主角叫「陈默」，正文却通篇写「林一舟」——实体表里于是出现两个主角，
  // 后续章节引用混乱。判定信号是「主角名在本章一次没出现，而另一个角色名反复出现」，
  // 这比按姓氏相似度判断更准（同姓配角如父亲「陈建国」不会被误伤）。
  if (input.protagonistName) {
    const protagonist = extractPersonName(input.protagonistName);
    if (protagonist) {
      const protagonistHits = countOccurrences(input.content, protagonist);
      if (protagonistHits === 0) {
        const substitutes = entityRows
          .filter((row) => row.name !== protagonist)
          .map((row) => ({
            name: row.name,
            hits: countOccurrences(input.content, row.name) + parseJson<string[]>(row.aliasesJson, []).reduce(
              (sum, alias) => sum + countOccurrences(input.content, alias),
              0
            ),
          }))
          .filter((item) => item.hits >= 3)
          .sort((a, b) => b.hits - a.hits);
        if (substitutes.length > 0) {
          // 字面命中只能当线索：主角可能用别称/代词/身份称呼，真正是否改名交给 AI 校验者判断。
          warnings.push(
            `H008 疑似主角改名：主角「${protagonist}」未出现，而「${substitutes[0].name}」出现 ${substitutes[0].hits} 次；` +
              '请复核是否只是别称/代词，若确为改名需修正'
          );
        }
      }
      // 新登记实体与主角同名（换 kind 重复登记）也要拦
      for (const entity of input.changes.new_entities) {
        if (entity.name && entity.name === protagonist && entity.kind !== 'character') {
          warnings.push(
            `H008 新实体「${entity.name}」与主角同名但类型为 ${entity.kind}，疑似重复登记，请复核`
          );
        }
      }
    }
  }

  // H002：新实体总量与龙套数量
  const newEntities = input.changes.new_entities.length;
  const bitParts = input.changes.new_entities.filter((entity) => entity.role === '龙套').length;
  const unknownLimit = input.unknownEntityLimit ?? 5;
  const extraLimit = input.extraEntityLimit ?? 3;
  if (newEntities > unknownLimit) {
    failures.push({
      code: 'H002',
      message: `本章新增实体 ${newEntities} 个，超过上限 ${unknownLimit}`,
      field: 'new_entities',
    });
  } else if (bitParts > extraLimit) {
    failures.push({
      code: 'H002',
      message: `本章新增龙套 ${bitParts} 个，超过上限 ${extraLimit}`,
      field: 'new_entities',
    });
  }

  // H003：蓝图指定出场实体缺失；视角角色戏份过少给警告
  const missingMustAppear: string[] = [];
  for (const id of mustAppearIds) {
    const row = entityById.get(id);
    if (!row) {
      missingMustAppear.push(id);
      continue;
    }
    const names = [row.name, ...parseJson<string[]>(row.aliasesJson, [])];
    if (!names.some((name) => countOccurrences(input.content, name) > 0)) {
      missingMustAppear.push(row.name);
    }
  }
  if (missingMustAppear.length > 0) {
    warnings.push(
      `蓝图要求出场但正文未直接点名（可能以物件/转述承载）: ${missingMustAppear.join('、')}`
    );
  }
  if (povEntityId) {
    const pov = entityById.get(povEntityId);
    if (pov) {
      const names = [pov.name, ...parseJson<string[]>(pov.aliasesJson, [])];
      const mentions = names.reduce((sum, name) => sum + countOccurrences(input.content, name), 0);
      if (mentions <= 1) warnings.push(`视角角色「${pov.name}」只出现 ${mentions} 次，叙事力度偏弱`);
    }
  }

  // H004：AI 味绝对值与相对初稿的变化
  const score: AntiAiResult = scoreAntiAi(input.content, input.rulebook);
  if (score.total > input.maxAiFlavorHits) {
    failures.push({
      code: 'H004',
      message: `AI 味命中 ${score.total} 处，超过上限 ${input.maxAiFlavorHits}`,
      field: 'content',
    });
  }
  if (input.draftHits !== undefined && input.draftHits !== null && input.draftHits > 0) {
    if (score.total >= input.draftHits) {
      failures.push({
        code: 'H004',
        message: `终稿 AI 味 ${score.total} 未低于初稿 ${input.draftHits}`,
        field: 'content',
      });
    }
  }

  // H005：时间线倒退
  const timelineRows = await input.db
    .select({ valueJson: workStates.valueJson })
    .from(workStates)
    .where(
      and(
        eq(workStates.workId, input.workId),
        eq(workStates.key, 'timeline'),
        lte(workStates.chapterIdx, input.chapterIdx - 1)
      )
    )
    .orderBy(desc(workStates.chapterIdx))
    .limit(1);
  if (timelineRows[0] && input.changes.time_advance.day !== undefined) {
    const previous = parseJson<{ day?: number }>(timelineRows[0].valueJson, {});
    const previousDay = previous.day ?? 0;
    if (input.changes.time_advance.day < previousDay) {
      failures.push({
        code: 'H005',
        message: `时间线倒退：上一章 day=${previousDay}，本章 day=${input.changes.time_advance.day}`,
        field: 'time_advance',
      });
    }
  }

  // H006：档案里的外貌关键词与正文冲突（只做可判定的部分）
  for (const row of entityRows) {
    const profile = parseJson<{ hair?: string; eyes?: string }>(row.profileJson, {});
    if (!profile.hair && !profile.eyes) continue;
    const mentioned = countOccurrences(input.content, row.name) > 0;
    if (!mentioned) continue;
    if (profile.hair) {
      const contradict = /(黑发|白发|银发|红发|金发)/.exec(input.content);
      if (contradict && contradict[0] !== profile.hair) {
        warnings.push(`「${row.name}」外貌描写（${contradict[0]}）与档案（${profile.hair}）不一致`);
      }
    }
  }

  // H007：Tier-1 伏笔逾期未收
  const overdueRows = await input.db
    .select({ code: foreshadows.code, setupChapterIdx: foreshadows.setupChapterIdx })
    .from(foreshadows)
    .where(
      and(
        eq(foreshadows.workId, input.workId),
        eq(foreshadows.status, 'open'),
        eq(foreshadows.tier, 1)
      )
    );
  const overdue = overdueRows
    .filter((row) => row.setupChapterIdx !== null && input.chapterIdx - row.setupChapterIdx > (input.foreshadowOverdueLimit ?? 50))
    .map((row) => row.code);
  if (overdue.length > 0) {
    warnings.push(`有 ${overdue.length} 条 Tier-1 伏笔逾期未收: ${overdue.join(', ')}`);
  }

  return {
    passed: failures.length === 0,
    failures,
    warnings,
    metrics: {
      aiFlavorHits: score.total,
      draftHits: input.draftHits ?? null,
      newEntities,
      bitPartEntities: bitParts,
      missingMustAppear,
      overdueForeshadows: overdue,
    },
  };
}
