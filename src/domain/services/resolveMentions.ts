import { and, eq, inArray } from 'drizzle-orm';
import type { AppDb } from '@/db/client';
import { chapters, entities } from '@/db/schema';

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * 把 @引用 解析成真实内容摘要：
 * 实体 → 名称/类型/档案要点；章节 → 序号/标题/状态/蓝图目标。
 * 找不到的引用原样标注，不编造。
 */
export async function resolveMentions(
  db: AppDb,
  workId: string,
  labels: string[]
): Promise<string> {
  if (labels.length === 0) return '';
  const lines: string[] = ['# 引用的资料'];

  const entityRows = await db
    .select()
    .from(entities)
    .where(and(eq(entities.workId, workId), inArray(entities.name, labels)));
  const chapterRows = await db.select().from(chapters).where(eq(chapters.workId, workId));

  for (const label of labels) {
    const entity = entityRows.find((row) => row.name === label);
    if (entity) {
      const profile = parseJson<Record<string, unknown>>(entity.profileJson, {});
      const bits = Object.entries(profile)
        .slice(0, 4)
        .map(([key, value]) => `${key}：${typeof value === 'string' ? value : JSON.stringify(value)}`);
      lines.push(`- 实体「${label}」（${entity.kind}）${bits.length > 0 ? `：${bits.join('；')}` : ''}`);
      continue;
    }
    const chapter = chapterRows.find((row) => row.title === label);
    if (chapter) {
      lines.push(`- 章节「${label}」第${chapter.idx}章 · ${chapter.status}`);
      continue;
    }
    lines.push(`- 「${label}」：库里没有同名实体或章节（请核对）`);
  }

  return lines.join('\n');
}