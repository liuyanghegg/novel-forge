import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { works } from '@/db/schema';
import { defineTool } from '../registry';

/**
 * 对话里修改作品级设定：题材、前提、硬规则、每章字数。
 * 硬规则是全书的强约束，会作为受保护段落进入每章上下文。
 */
export const updateWorkSettingTool = defineTool({
  name: 'update_work_setting',
  description:
    '修改作品设定：书名、题材、主角、一句话灵感、前提与核心冲突、人称、视角、计划章节数、世界硬规则（整组替换）、每章目标字数。只改传入的字段。',
  inputSchema: z.object({
    title: z.string().min(1).max(60).optional(),
    genre: z.string().max(30).optional(),
    protagonist: z.string().max(60).optional(),
    inspiration: z.string().max(200).optional(),
    premise: z.string().max(500).optional(),
    narrative_person: z.enum(['first', 'third']).optional(),
    narrative_voice: z.enum(['limited', 'omniscient']).optional(),
    plan_chapters: z.number().int().min(1).max(2000).optional(),
    hard_rules: z.array(z.string().max(120)).max(20).optional(),
    target_words: z.number().int().min(100).max(20_000).optional(),
  }),
  isWrite: true,
  defaultPolicy: 'ask',
  async execute(input, ctx) {
    const rows = await ctx.db
      .select({ id: works.id, title: works.title })
      .from(works)
      .where(eq(works.id, ctx.workId))
      .limit(1);
    if (!rows[0]) throw new Error('作品不存在');

    const patch: Record<string, unknown> = {};
    const changed: string[] = [];
    if (input.title !== undefined) {
      patch.title = input.title.trim();
      changed.push('title');
    }
    if (input.genre !== undefined) {
      patch.genre = input.genre.trim();
      changed.push('genre');
    }
    if (input.protagonist !== undefined) {
      patch.protagonist = input.protagonist.trim();
      changed.push('protagonist');
    }
    if (input.inspiration !== undefined) {
      patch.inspiration = input.inspiration.trim();
      changed.push('inspiration');
    }
    if (input.narrative_person !== undefined) {
      patch.narrativePerson = input.narrative_person;
      changed.push('narrative_person');
    }
    if (input.narrative_voice !== undefined) {
      patch.narrativeVoice = input.narrative_voice;
      changed.push('narrative_voice');
    }
    if (input.plan_chapters !== undefined) {
      patch.planChapters = input.plan_chapters;
      changed.push('plan_chapters');
    }
    if (input.premise !== undefined) {
      patch.premise = input.premise.trim();
      changed.push('premise');
    }
    if (input.hard_rules !== undefined) {
      patch.hardRulesJson = JSON.stringify(input.hard_rules.map((rule) => rule.trim()).filter(Boolean));
      changed.push('hard_rules');
    }
    if (input.target_words !== undefined) {
      patch.targetWordsPerChapter = input.target_words;
      changed.push('target_words');
    }

    if (changed.length === 0) {
      return { changed: [], note: '没有需要修改的字段' };
    }

    await ctx.db
      .update(works)
      .set({ ...patch, updatedAt: ctx.now() })
      .where(eq(works.id, ctx.workId));

    return { changed, work_id: ctx.workId };
  },
});