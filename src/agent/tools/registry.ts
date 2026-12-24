import { z } from 'zod';
import type { RoleName } from '@/agent/roles/roleToolsets';
import { isToolAllowedForRole } from '@/agent/roles/roleToolsets';
import type { ToolSpec } from '@/agent/providers/types';
import type { AppDb } from '@/db/client';

export type PolicyMode = 'allow' | 'ask' | 'deny';

export type ToolContext = {
  db: AppDb;
  workId: string;
  chapterId?: string;
  role: RoleName;
  sessionId?: string;
  now: () => number;
  /** 由运行时注入的串行子代理能力；子代理自身拿不到，所以不会递归。 */
  runSubagent?: (input: { role: RoleName; task: string; wordLimit?: number }) => Promise<string>;
  /** 由会话页注入的重写能力：可先重规划蓝图，再跑完整流水线并重建快照。 */
  rewriteChapter?: (input: {
    chapterIdx?: number;
    chapterId?: string;
    replanBlueprint?: boolean;
  }) => Promise<{ chapterId: string; idx: number; status: string; words?: number }>;
};

export type ToolDefinition<TInput = unknown, TOutput = unknown> = {
  name: string;
  description: string;
  inputSchema: z.ZodType<TInput>;
  isWrite: boolean;
  defaultPolicy: PolicyMode;
  execute: (input: TInput, ctx: ToolContext) => Promise<TOutput>;
};

export type AnyToolDefinition = ToolDefinition<any, unknown>;

const registry = new Map<string, AnyToolDefinition>();

export function defineTool<TInput, TOutput>(
  definition: ToolDefinition<TInput, TOutput>
): ToolDefinition<TInput, TOutput> {
  return definition;
}

export function registerTool(definition: AnyToolDefinition): void {
  if (registry.has(definition.name)) {
    throw new Error(`工具重复注册: ${definition.name}`);
  }
  registry.set(definition.name, definition);
}

export function registerTools(definitions: AnyToolDefinition[]): void {
  for (const definition of definitions) registerTool(definition);
}

export function getTool(name: string): AnyToolDefinition | undefined {
  return registry.get(name);
}

export function listRegisteredTools(): string[] {
  return [...registry.keys()];
}

export function listToolsForRole(role: RoleName): AnyToolDefinition[] {
  return [...registry.values()].filter((definition) => isToolAllowedForRole(role, definition.name));
}

export function listToolSpecsForRole(role: RoleName): ToolSpec[] {
  return listToolsForRole(role).map(toolToSpec);
}

/**
 * zod schema 转模型可读的 JSON Schema。draft-7 是三家协议兼容性最好的目标。
 */
export function toolToSpec(definition: AnyToolDefinition): ToolSpec {
  const jsonSchema = z.toJSONSchema(definition.inputSchema, {
    target: 'draft-7',
    io: 'input',
  }) as Record<string, unknown>;
  delete jsonSchema.$schema;
  return {
    name: definition.name,
    description: definition.description,
    parameters: jsonSchema,
  };
}