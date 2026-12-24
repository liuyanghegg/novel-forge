import { z } from 'zod';
import { ROLES, type RoleName } from '@/agent/roles/roleToolsets';
import { defineTool } from '../registry';

/**
 * 规划者把只读子任务交给另一个角色跑一轮。
 * 子代理的上下文不注入 runSubagent，所以不会递归委派。
 */
export const delegateSubagentTool = defineTool({
  name: 'delegate_subagent',
  description:
    '把只读子任务委派给指定角色（planner / writer / critic / polisher / statekeeper）跑一轮，返回其结论摘要。子代理不能再委派。',
  inputSchema: z.object({
    role: z.string().refine((value) => (ROLES as readonly string[]).includes(value), {
      message: '不存在的角色',
    }),
    task: z.string().min(1).max(500),
    word_limit: z.number().int().min(50).max(2000).optional(),
  }),
  isWrite: false,
  defaultPolicy: 'ask',
  async execute(input, ctx) {
    if (!ctx.runSubagent) throw new Error('当前运行时不支持子代理委派');
    const result = await ctx.runSubagent({
      role: input.role as RoleName,
      task: input.task,
      wordLimit: input.word_limit,
    });
    return { role: input.role, result };
  },
});