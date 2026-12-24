import { describe, expect, it } from 'vitest';
import { registerCoreTools } from '../src/agent/tools/defs';
import { buildToolCatalog, exportToolCatalogJson } from '../src/agent/tools/catalog';

registerCoreTools();

describe('工具目录导出', () => {
  it('覆盖全部已注册工具且排序稳定', () => {
    const catalog = buildToolCatalog();
    const names = catalog.map((entry) => entry.name);
    expect(names).toEqual([...names].sort());
    expect(names).toContain('write_chapter_draft');
    expect(names).toContain('submit_gate_opinion');
    expect(names).toContain('search_notes');
  });

  it('每条都带 JSON Schema、权限默认值与可用角色', () => {
    for (const entry of buildToolCatalog()) {
      expect(entry.parameters).toBeTruthy();
      expect(entry.defaultPolicy).toBeTruthy();
      expect(entry.roles.length).toBeGreaterThan(0);
      expect(Object.prototype.hasOwnProperty.call(entry.parameters, '$schema')).toBe(false);
    }
  });

  it('写工具被正确标记', () => {
    const catalog = buildToolCatalog();
    const writer = catalog.find((entry) => entry.name === 'write_chapter_draft');
    const reader = catalog.find((entry) => entry.name === 'read_fact_snapshot');
    expect(writer?.isWrite).toBe(true);
    expect(reader?.isWrite).toBe(false);
  });

  it('导出的 JSON 可被外部协议直接消费', () => {
    const parsed = JSON.parse(exportToolCatalogJson()) as {
      version: number;
      tools: { name: string; parameters: unknown }[];
    };
    expect(parsed.version).toBe(1);
    expect(parsed.tools.length).toBe(buildToolCatalog().length);
    expect(parsed.tools.every((tool) => tool.parameters)).toBe(true);
  });
});