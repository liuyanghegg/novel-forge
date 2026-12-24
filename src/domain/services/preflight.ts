import { and, desc, eq } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { chapterBlueprints, entities, works } from '@/db/schema';

export type PreflightWarning = { code: string; message: string };

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * 写前校验（对应天命 Validate 的写前部分）：
 * 只做廉价的本地一致性检查，全部是「可忽略的警告」，不阻断生成。
 */
export async function preflightCheck(
  db: AppDb,
  workId: string,
  chapterId: string
): Promise<PreflightWarning[]> {
  const warnings: PreflightWarning[] = [];

  const workRows = await db.select().from(works).where(eq(works.id, workId)).limit(1);
  const work = workRows[0];
  if (!work) return [{ code: 'no_work', message: '作品不存在' }];

  if (!work.protagonist?.trim()) {
    warnings.push({ code: 'no_protagonist', message: '还没有设定主角，正文容易跑偏' });
  }
  if (!work.premise?.trim()) {
    warnings.push({ code: 'no_premise', message: '还没有核心冲突，蓝图目标可能空泛' });
  }
  const hardRules = parseJson<string[]>(work.hardRulesJson, []);
  if (hardRules.length === 0) {
    warnings.push({ code: 'no_hard_rules', message: '还没写世界硬规则，模型容易越界' });
  }

  const blueprintRows = await db
    .select()
    .from(chapterBlueprints)
    .where(and(eq(chapterBlueprints.chapterId, chapterId), eq(chapterBlueprints.isActive, 1)))
    .orderBy(desc(chapterBlueprints.version))
    .limit(1);
  const blueprint = blueprintRows[0];
  if (!blueprint) {
    warnings.push({ code: 'no_blueprint', message: '本章还没有蓝图，生成前建议先出蓝图' });
    return warnings;
  }

  const mustAppear = parseJson<string[]>(blueprint.mustAppearJson, []);
  if (mustAppear.length > 0) {
    const entityRows = await db
      .select({ name: entities.name })
      .from(entities)
      .where(eq(entities.workId, workId));
    const known = new Set(entityRows.map((row) => row.name));
    for (const name of mustAppear) {
      if (!known.has(name)) {
        warnings.push({ code: 'missing_entity', message: `蓝图要求出场「${name}」，但库里没有这个实体` });
      }
    }
  }

  const plan = parseJson<{ change?: string }[]>(blueprint.entitiesJson, []);
  for (const item of plan) {
    if (!item.change) {
      warnings.push({ code: 'no_change', message: '蓝图里有实体没写「本章变化」，建议补上' });
      break;
    }
  }

  return warnings;
}