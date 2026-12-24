import { getTool, listRegisteredTools, toolToSpec } from './registry';
import { ROLES, ROLE_TOOLSETS, type RoleName } from '@/agent/roles/roleToolsets';

export type ToolCatalogEntry = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  isWrite: boolean;
  defaultPolicy: string;
  roles: RoleName[];
};

/**
 * 对外暴露的工具目录：AppFunctions 的 KDoc、内嵌 MCP 的 tools/list 都从这里取，
 * 保证运行时注册表与外部协议看到的工具集始终一致。
 */
export function buildToolCatalog(): ToolCatalogEntry[] {
  return listRegisteredTools()
    .sort()
    .map((name) => {
      const definition = getTool(name);
      if (!definition) throw new Error(`工具未注册: ${name}`);
      const spec = toolToSpec(definition);
      return {
        name: spec.name,
        description: spec.description,
        parameters: spec.parameters,
        isWrite: definition.isWrite,
        defaultPolicy: definition.defaultPolicy,
        roles: ROLES.filter((role) => ROLE_TOOLSETS[role].includes(name)),
      };
    });
}

export function exportToolCatalogJson(): string {
  return JSON.stringify({ version: 1, tools: buildToolCatalog() }, null, 2);
}