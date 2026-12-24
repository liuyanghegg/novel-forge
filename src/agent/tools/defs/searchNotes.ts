import { and, eq, inArray, like, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { NOTES_FTS_MIN_QUERY, NOTES_FTS_TABLE } from '@/db/fts';
import { notes } from '@/db/schema';
import type { ToolContext } from '../registry';
import { defineTool } from '../registry';

let ftsUsable: boolean | null = null;

type NoteRow = {
  id: string;
  scope: string | null;
  level: string;
  content: string;
  tagsJson: string | null;
};

const SELECTION = {
  id: notes.id,
  scope: notes.scope,
  level: notes.level,
  content: notes.content,
  tagsJson: notes.tagsJson,
};

/**
 * FTS5 优先；表不存在、分词不支持或查询太短时返回 null，由调用方回退 LIKE。
 * 可用性做模块级缓存，避免每轮都触发一次失败查询。
 */
async function searchByFts(
  ctx: ToolContext,
  query: string,
  limit: number,
  scope?: 'book' | 'volume' | 'chapter'
): Promise<NoteRow[] | null> {
  if (ftsUsable === false) return null;
  if (query.trim().length < NOTES_FTS_MIN_QUERY) return null;

  try {
    const matched = await ctx.db.all<{ note_id: string }>(
      sql`SELECT note_id FROM ${sql.raw(NOTES_FTS_TABLE)} WHERE ${sql.raw(NOTES_FTS_TABLE)} MATCH ${query} AND work_id = ${ctx.workId} LIMIT ${limit}`
    );
    ftsUsable = true;
    if (matched.length === 0) return [];

    const conditions = [eq(notes.workId, ctx.workId), inArray(notes.id, matched.map((row) => row.note_id))];
    if (scope) conditions.push(eq(notes.scope, scope));
    return await ctx.db.select(SELECTION).from(notes).where(and(...conditions)).limit(limit);
  } catch {
    ftsUsable = false;
    return null;
  }
}

export const searchNotesTool = defineTool({
  name: 'search_notes',
  description: '按关键词检索笔记与历史摘要。优先 FTS5（中文 trigram），不可用时回退为子串匹配。',
  inputSchema: z.object({
    query: z.string().min(1).max(64),
    scope: z.enum(['book', 'volume', 'chapter']).optional(),
    limit: z.number().int().min(1).max(20).optional(),
  }),
  isWrite: false,
  defaultPolicy: 'allow',
  async execute(input, ctx) {
    const limit = input.limit ?? 8;

    const ftsRows = await searchByFts(ctx, input.query, limit, input.scope);
    const rows =
      ftsRows ??
      (await (async () => {
        const pattern = `%${input.query}%`;
        const conditions = [
          eq(notes.workId, ctx.workId),
          or(like(notes.content, pattern), like(notes.tagsJson, pattern)),
        ];
        if (input.scope) conditions.push(eq(notes.scope, input.scope));
        return ctx.db.select(SELECTION).from(notes).where(and(...conditions)).limit(limit);
      })());

    return {
      count: rows.length,
      engine: ftsRows ? 'fts5' : 'like',
      notes: rows.map((row) => ({
        id: row.id,
        scope: row.scope,
        level: row.level,
        content: row.content,
        tags: row.tagsJson ? (JSON.parse(row.tagsJson) as string[]) : [],
      })),
    };
  },
});