import { eq } from 'drizzle-orm';
import { toolPolicies } from '@/db/schema';
import type { AppDb } from '@/db/client';
import type { RoleName } from '@/agent/roles/roleToolsets';
import type { ToolSpec } from '@/agent/providers/types';
import { listToolsForRole, toolToSpec, type PolicyMode } from './registry';

export type PermissionDecision = {
  mode: PolicyMode;
  allowed: boolean;
  reason?: string;
};

export async function loadPolicy(db: AppDb, toolName: string): Promise<PolicyMode> {
  const rows = await db
    .select({ mode: toolPolicies.mode })
    .from(toolPolicies)
    .where(eq(toolPolicies.toolName, toolName))
    .limit(1);
  const mode = rows[0]?.mode;
  if (mode === 'allow' || mode === 'ask' || mode === 'deny') return mode;
  return 'ask';
}

export async function savePolicy(db: AppDb, toolName: string, mode: PolicyMode): Promise<void> {
  await db
    .insert(toolPolicies)
    .values({ toolName, mode, scope: 'global', updatedAt: Date.now() })
    .onConflictDoUpdate({
      target: toolPolicies.toolName,
      set: { mode, updatedAt: Date.now() },
    });
}

export async function loadPolicies(
  db: AppDb,
  toolNames: string[]
): Promise<Record<string, PolicyMode>> {
  const rows = await db.select().from(toolPolicies);
  const map: Record<string, PolicyMode> = {};
  for (const name of toolNames) map[name] = 'ask';
  for (const row of rows) {
    if (row.mode === 'allow' || row.mode === 'ask' || row.mode === 'deny') {
      map[row.toolName] = row.mode;
    }
  }
  return map;
}

/** deny 的工具不会出现在模型可见列表里，而不是等模型调用了才拒绝。 */
export async function listVisibleToolSpecs(db: AppDb, role: RoleName): Promise<ToolSpec[]> {
  const tools = listToolsForRole(role);
  const policies = await loadPolicies(
    db,
    tools.map((tool) => tool.name)
  );
  return tools.filter((tool) => policies[tool.name] !== 'deny').map(toolToSpec);
}

