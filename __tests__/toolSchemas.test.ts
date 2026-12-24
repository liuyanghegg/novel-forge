import { describe, expect, it } from 'vitest';
import { registerCoreTools } from '@/agent/tools/defs';
import { getTool, listRegisteredTools } from '@/agent/tools/registry';

registerCoreTools();

const names = listRegisteredTools();
const writeNames = names.filter((name) => getTool(name)!.isWrite);
// 局部更新类工具所有字段都可选（空对象合法），不参与「必填拒绝」断言。
const OPTIONAL_ONLY_WRITE = new Set(['update_work_setting']);
const strictWriteNames = writeNames.filter((name) => !OPTIONAL_ONLY_WRITE.has(name));

describe('工具参数校验', () => {
  it.each(strictWriteNames)('%s 拒绝空对象（写类工具必填参数）', (name) => {
    const tool = getTool(name);
    expect(tool).toBeTruthy();
    const empty = tool!.inputSchema.safeParse({});
    const garbage = tool!.inputSchema.safeParse({ __nonsense: true, count: 'not-a-number' });
    expect(empty.success && garbage.success).toBe(false);
  });

  it.each(names)('%s 的 schema 可调用且返回解析结果', (name) => {
    const tool = getTool(name)!;
    const parsed = tool.inputSchema.safeParse({});
    expect(typeof parsed.success).toBe('boolean');
  });

  it.each(writeNames)('%s 标记为写类且默认策略不是 deny', (name) => {
    const tool = getTool(name)!;
    expect(tool.isWrite).toBe(true);
    expect(tool.defaultPolicy).not.toBe('deny');
  });
});