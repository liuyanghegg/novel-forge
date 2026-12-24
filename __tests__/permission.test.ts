import { describe, expect, it } from 'vitest';
import { registerCoreTools } from '../src/agent/tools/defs';
import { listVisibleToolSpecs, savePolicy } from '../src/agent/tools/permissionGateway';
import { createTestDb } from './helpers/testDb';

registerCoreTools();

describe('工具可见性', () => {
  it('默认策略下写工具仍可见，deny 后从模型列表中消失', async () => {
    const { db } = await createTestDb();

    const before = await listVisibleToolSpecs(db, 'planner');
    expect(before.map((spec) => spec.name)).toContain('write_blueprint');

    await savePolicy(db, 'write_blueprint', 'deny');

    const after = await listVisibleToolSpecs(db, 'planner');
    expect(after.map((spec) => spec.name)).not.toContain('write_blueprint');
    expect(after.map((spec) => spec.name)).toContain('read_entity');
  });

  it('deny 只影响对应角色可见的工具，不误伤只读工具', async () => {
    const { db } = await createTestDb();
    await savePolicy(db, 'read_blueprint', 'deny');

    const writerTools = await listVisibleToolSpecs(db, 'writer');
    expect(writerTools.map((spec) => spec.name)).not.toContain('read_blueprint');
    expect(writerTools.map((spec) => spec.name)).toContain('read_fact_snapshot');
  });
});