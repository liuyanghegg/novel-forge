import { z } from 'zod';
import { and, desc, eq } from 'drizzle-orm';
import { chapterRevisions, chapters } from '@/db/schema';
import { countWords } from '@/lib/text';
import { parseChapterOutput } from '@/domain/protocol/changes';
import { repairMoneyArithmetic } from '@/domain/services/moneyRepair';
import {
  buildGenerationSubmitError,
  loadGenerationContract,
  validateGenerationDraft,
} from '@/domain/pipeline/generationContract';
import { defineTool } from '../registry';

/**
 * 写手的唯一提交方式。正文与 CHANGES 都走工具参数，
 * 避免模型在自由文本里把顺序和字段写歪。
 * changes 在这里只要求是对象，严格结构校验交给轻门禁统一处理，
 * 否则模型少写一个字段就会整个提交失败。
 */
/** 模型偶尔把正文拆成数组传入，或把 changes 写成 JSON 字符串；这两种都归一后再校验。 */
function toText(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => String(item)).join('\n');
  return value;
}

function toObject(value: unknown): unknown {
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

export const submitChapterOutputTool = defineTool({
  name: 'submit_chapter_output',
  description:
    '提交本章正文与结构化变更声明。工具会按本章生成契约现场验收；未通过时按返回的 issues 修改正文或 changes，再次调用即可。最后一次 accepted 提交用于落地。content 为完整正文，changes 为 CHANGES 对象（顶层六个 key：chapter_id / fact_updates / foreshadow_actions / new_entities / conflict_updates / time_advance）。',
  inputSchema: z.object({
    content: z.preprocess(toText, z.string().min(1)),
    changes: z.preprocess(toObject, z.record(z.string(), z.unknown())),
  }),
  isWrite: false,
  defaultPolicy: 'allow',
  async execute(input, ctx) {
    if (!ctx.chapterId) throw new Error('缺少当前章节上下文');
    const parsed = parseChapterOutput(
      `${input.content}\n---CHANGES---\n${JSON.stringify(input.changes)}`,
      ctx.chapterId
    );
    if (!parsed.ok) {
      throw new Error(
        JSON.stringify({
          accepted: false,
          code: parsed.error.code,
          message: parsed.error.message,
          field: parsed.error.field,
        })
      );
    }

    const repaired = repairMoneyArithmetic(parsed.content, parsed.changes);
    if (repaired.changed) {
      throw new Error(
        JSON.stringify({
          accepted: false,
          code: 'MONEY_ARITH',
          message: '金额算式与结果不一致，按算式改正文和 CHANGES 后再次提交。',
          replacements: repaired.replacements,
          issues: [{ code: 'MONEY_ARITH', field: 'content' }],
        })
      );
    }

    const contract = await loadGenerationContract(ctx.db, ctx.workId, ctx.chapterId);
    const previousRows =
      contract.chapterIdx > 1
        ? await ctx.db
            .select({ content: chapterRevisions.content })
            .from(chapters)
            .innerJoin(chapterRevisions, eq(chapters.canonicalRevisionId, chapterRevisions.id))
            .where(and(eq(chapters.workId, ctx.workId), eq(chapters.idx, contract.chapterIdx - 1)))
            .orderBy(desc(chapters.idx))
            .limit(1)
        : [];
    const check = validateGenerationDraft({
      contract,
      content: parsed.content,
      changes: parsed.changes,
      previousContent: previousRows[0]?.content ?? '',
    });
    if (!check.passed) {
      throw new Error(buildGenerationSubmitError(check));
    }
    return {
      accepted: true,
      words: countWords(parsed.content),
      warnings: check.warnings,
      metrics: check.metrics,
    };
  },
});
