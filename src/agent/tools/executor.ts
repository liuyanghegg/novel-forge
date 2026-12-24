import { isToolAllowedForRole } from '@/agent/roles/roleToolsets';
import { newId } from '@/db/ids';
import { toolCalls } from '@/db/schema';
import { loadPolicy } from './permissionGateway';
import { getTool, type PolicyMode, type ToolContext } from './registry';
import { logger } from '@/lib/logger';

export type AskHandler = (request: {
  toolName: string;
  args: unknown;
  isWrite: boolean;
}) => Promise<boolean>;

export type ToolErrorCode =
  | 'unknown_tool'
  | 'forbidden'
  | 'invalid_args'
  | 'denied'
  | 'failed';

export type ToolExecutionResult =
  | {
      ok: true;
      data: unknown;
      durationMs: number;
      decision: 'allow' | 'ask_approved';
    }
  | {
      ok: false;
      error: { code: ToolErrorCode; message: string; detail?: unknown };
      durationMs: number;
      decision: 'deny' | 'ask_denied';
    };

export async function executeToolCall(params: {
  toolName: string;
  args: unknown;
  ctx: ToolContext;
  ask: AskHandler;
}): Promise<ToolExecutionResult> {
  const { toolName, args, ctx, ask } = params;
  const startedAt = Date.now();

  const definition = getTool(toolName);
  if (!definition) {
    return finishError(ctx, toolName, args, startedAt, {
      code: 'unknown_tool',
      message: `未注册的工具: ${toolName}`,
    });
  }

  if (!isToolAllowedForRole(ctx.role, toolName)) {
    return finishError(ctx, toolName, args, startedAt, {
      code: 'forbidden',
      message: `角色 ${ctx.role} 无权调用 ${toolName}`,
    });
  }

  const mode: PolicyMode = await loadPolicy(ctx.db, toolName);
  if (mode === 'deny') {
    return finishError(
      ctx,
      toolName,
      args,
      startedAt,
      { code: 'denied', message: `工具 ${toolName} 的策略为禁止` },
      'deny'
    );
  }

  let decision: 'allow' | 'ask_approved' = 'allow';
  if (mode === 'ask') {
    const approved = await ask({ toolName, args, isWrite: definition.isWrite });
    if (!approved) {
      return finishError(
        ctx,
        toolName,
        args,
        startedAt,
        { code: 'denied', message: `用户拒绝了 ${toolName}` },
        'ask_denied'
      );
    }
    decision = 'ask_approved';
  }

  const parsed = definition.inputSchema.safeParse(args);
  if (!parsed.success) {
    return finishError(
      ctx,
      toolName,
      args,
      startedAt,
      {
        code: 'invalid_args',
        message: '入参校验失败',
        detail: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      },
      decision === 'allow' ? 'deny' : 'ask_denied'
    );
  }

  try {
    const data = await definition.execute(parsed.data, ctx);
    const durationMs = Date.now() - startedAt;
    logger.debug('tool', `工具执行完成: ${toolName}`, { durationMs, decision });
    await writeAudit(ctx, {
      toolName,
      args,
      result: data,
      decision,
      status: 'ok',
      durationMs,
    });
    return { ok: true, data, durationMs, decision };
  } catch (error) {
    return finishError(
      ctx,
      toolName,
      args,
      startedAt,
      {
        code: 'failed',
        message: error instanceof Error ? error.message : String(error),
      },
      decision === 'allow' ? 'deny' : 'ask_denied'
    );
  }
}

async function finishError(
  ctx: ToolContext,
  toolName: string,
  args: unknown,
  startedAt: number,
  error: { code: ToolErrorCode; message: string; detail?: unknown },
  decision: 'deny' | 'ask_denied' = 'deny'
): Promise<ToolExecutionResult> {
  const durationMs = Date.now() - startedAt;
  logger.warn('tool', `工具未执行: ${toolName}`, {
    code: error.code,
    message: error.message,
    decision,
    detail: error.detail,
  });
  await writeAudit(ctx, {
    toolName,
    args,
    result: { error },
    decision,
    status: 'error',
    durationMs,
    error: error.message,
  });
  return { ok: false, error, durationMs, decision };
}

async function writeAudit(
  ctx: ToolContext,
  entry: {
    toolName: string;
    args: unknown;
    result: unknown;
    decision: string;
    status: string;
    durationMs: number;
    error?: string;
  }
): Promise<void> {
  try {
    await ctx.db.insert(toolCalls).values({
      id: newId('tc'),
      sessionId: ctx.sessionId,
      role: ctx.role,
      toolName: entry.toolName,
      argsJson: safeStringify(entry.args),
      resultJson: safeStringify(entry.result),
      decision: entry.decision,
      status: entry.status,
      durationMs: entry.durationMs,
      error: entry.error,
      createdAt: ctx.now(),
    });
  } catch {
    // 审计写入失败不应改变工具结果
  }
}

function safeStringify(value: unknown): string {
  try {
    const text = JSON.stringify(value);
    return text.length > 4000 ? `${text.slice(0, 4000)}…` : text;
  } catch {
    return '"[unserializable]"';
  }
}