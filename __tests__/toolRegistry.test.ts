import { describe, expect, it } from 'vitest';
import { registerCoreTools } from '@/agent/tools/defs';
import { getTool, listRegisteredTools } from '@/agent/tools/registry';

describe('工具注册表完整性', () => {
  registerCoreTools();

  it('核心工具都已注册且元信息完整', () => {
    const names = listRegisteredTools();
    expect(names.length).toBeGreaterThanOrEqual(15);
    for (const name of names) {
      const tool = getTool(name);
      expect(tool).toBeTruthy();
      expect(tool!.name).toBe(name);
      expect(tool!.description.length).toBeGreaterThan(4);
      expect(tool!.inputSchema).toBeTruthy();
      expect(['allow', 'ask', 'deny']).toContain(tool!.defaultPolicy);
      expect(typeof tool!.isWrite).toBe('boolean');
      expect(typeof tool!.execute).toBe('function');
    }
  });

  it('读写工具上有关键几把', () => {
    const names = new Set(listRegisteredTools());
    for (const name of ['write_blueprint', 'write_chapter_draft', 'read_fact_snapshot', 'set_foreshadow']) {
      expect(names.has(name)).toBe(true);
    }
    expect(getTool('write_chapter_draft')!.isWrite).toBe(true);
    expect(getTool('read_fact_snapshot')!.isWrite).toBe(false);
  });

  it('工具名不重复且全为小写下划线', () => {
    const names = listRegisteredTools();
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^[a-z][a-z0-9_]*$/);
  });
});