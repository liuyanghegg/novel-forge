import { eq, ne, and, sql } from 'drizzle-orm';
import { z } from 'zod';
import { chapterRevisions, chapters } from '@/db/schema';
import { newId } from '@/db/ids';
import { ChangesSchema, normalizeJsonPunctuation, type Changes } from '@/domain/protocol/changes';
import { hashText } from '@/lib/hash';
import { countWords } from '@/lib/text';
import { defineTool } from '../registry';

type ParseOutcome =
  | { ok: true; changes: Changes }
  | { ok: false; issues: string[] };

function stripFence(input: string): string {
  const trimmed = input.trim();
  if (!trimmed.startsWith('```')) return trimmed;
  const firstNewline = trimmed.indexOf('\n');
  if (firstNewline === -1) return trimmed;
  const body = trimmed.slice(firstNewline + 1);
  const lastFence = body.lastIndexOf('```');
  return (lastFence === -1 ? body : body.slice(0, lastFence)).trim();
}

export function parseChangesArgument(raw: string): ParseOutcome {
  const text = stripFence(raw);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    const normalized = normalizeJsonPunctuation(text);
    try {
      parsed = JSON.parse(normalized.text);
    } catch (error) {
      return { ok: false, issues: [`CHANGES JSON 无法解析: ${(error as Error).message}`] };
    }
  }
  const result = ChangesSchema.safeParse(parsed);
  if (!result.success) {
    return {
      ok: false,
      issues: result.error.issues.map(
        (issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`
      ),
    };
  }
  return { ok: true, changes: result.data };
}

export const writeChapterDraftTool = defineTool({
  name: 'write_chapter_draft',
  description:
    '提交本章草稿正文与 CHANGES 声明。只写入草稿版本，不会成为正式章节；是否落地由运行时的门禁决定。',
  inputSchema: z.object({
    content: z.string().min(1).describe('本章正文，不含 ---CHANGES--- 与 JSON'),
    changes_raw: z
      .union([z.string().min(1), z.record(z.string(), z.unknown())])
      .describe('CHANGES 声明：JSON 字符串或对象均可；顶层必须包含 chapter_id 等 6 个字段'),
  }),
  isWrite: true,
  defaultPolicy: 'ask',
  async execute(input, ctx) {
    if (!ctx.chapterId) throw new Error('缺少当前章节上下文');

    const chapterRows = await ctx.db
      .select({ id: chapters.id, status: chapters.status })
      .from(chapters)
      .where(eq(chapters.id, ctx.chapterId))
      .limit(1);
    const chapter = chapterRows[0];
    if (!chapter) throw new Error(`章节不存在: ${ctx.chapterId}`);

    const changesRaw =
      typeof input.changes_raw === 'string' ? input.changes_raw : JSON.stringify(input.changes_raw);
    const parsed = parseChangesArgument(changesRaw);
    const wordCount = countWords(input.content);
    const contentHash = hashText(input.content);

    const saved = await ctx.db.transaction(async (tx) => {
      const maxRows = await tx
        .select({ maxVersion: sql<number>`COALESCE(MAX(${chapterRevisions.version}), 0)` })
        .from(chapterRevisions)
        .where(eq(chapterRevisions.chapterId, ctx.chapterId as string));
      const version = Number(maxRows[0]?.maxVersion ?? 0) + 1;
      const revisionId = newId('rev');

      await tx.insert(chapterRevisions).values({
        id: revisionId,
        chapterId: ctx.chapterId as string,
        version,
        content: input.content,
        contentHash,
        source: 'draft',
        changesJson: parsed.ok ? JSON.stringify(parsed.changes) : changesRaw,
        createdAt: ctx.now(),
      });

      await tx
        .update(chapters)
        .set({ currentRevisionId: revisionId, wordCount })
        .where(eq(chapters.id, ctx.chapterId as string));

      if (chapter.status !== 'canonical') {
        await tx
          .update(chapters)
          .set({ status: 'draft_ready' })
          .where(and(eq(chapters.id, ctx.chapterId as string), ne(chapters.status, 'canonical')));
      }

      return { revisionId, version };
    });

    return {
      revision_id: saved.revisionId,
      version: saved.version,
      word_count: wordCount,
      parse_ok: parsed.ok,
      issues: parsed.ok ? [] : parsed.issues,
      chapter_id: ctx.chapterId,
    };
  },
});