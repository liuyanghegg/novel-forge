import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { works } from '@/db/schema';
import { defineTool } from '../registry';

export const readWorkBriefTool = defineTool({
  name: 'read_work_brief',
  description: '读取作品设定：题材、主角、人称与视角、核心冲突、文风约束、世界硬规则与单章目标字数。',
  inputSchema: z.object({}),
  isWrite: false,
  defaultPolicy: 'allow',
  async execute(_input, ctx) {
    const rows = await ctx.db
      .select({
        title: works.title,
        genre: works.genre,
        premise: works.premise,
        protagonist: works.protagonist,
        planChapters: works.planChapters,
        narrativePerson: works.narrativePerson,
        narrativeVoice: works.narrativeVoice,
        styleJson: works.styleJson,
        hardRulesJson: works.hardRulesJson,
        targetWords: works.targetWordsPerChapter,
      })
      .from(works)
      .where(eq(works.id, ctx.workId))
      .limit(1);

    const row = rows[0];
    if (!row) throw new Error(`作品不存在: ${ctx.workId}`);

    const parse = <T>(raw: string | null, fallback: T): T => {
      if (!raw) return fallback;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return fallback;
      }
    };

    return {
      title: row.title,
      genre: row.genre,
      premise: row.premise,
      protagonist: row.protagonist,
      plan_chapters: row.planChapters,
      narrative_person: row.narrativePerson ?? 'third',
      narrative_voice: row.narrativeVoice ?? 'limited',
      style: parse<unknown>(row.styleJson, null),
      hard_rules: parse<string[]>(row.hardRulesJson, []),
      target_words: row.targetWords,
    };
  },
});