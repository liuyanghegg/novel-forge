import { describe, expect, it } from 'vitest';
import type { Provider } from '@/agent/providers/types';
import { entities, works } from '@/db/schema';
import { listZipEntries, zipStore } from '@/domain/export/zip';
import { diffSummary } from '@/domain/services/diff';
import { resolveMentions } from '@/domain/services/resolveMentions';
import { testModel } from '@/domain/services/modelTest';
import { createTestDb } from './helpers/testDb';

const encoder = new TextEncoder();

describe('杂项边界', () => {
  it('zip 支持中文条目名', () => {
    const bytes = zipStore([
      { name: 'mimetype', data: encoder.encode('application/epub+zip') },
      { name: 'OEBPS/第一章.xhtml', data: encoder.encode('<html/>') },
    ]);
    expect(listZipEntries(bytes)).toContain('OEBPS/第一章.xhtml');
  });

  it('diff 处理多段落文本', () => {
    const from = '一\n二\n三\n四';
    const to = '一\n三\n四\n五';
    const summary = diffSummary(from, to);
    expect(summary.addedLines).toBe(1);
    expect(summary.removedLines).toBe(1);
    expect(summary.commonLines).toBe(3);
  });

  it('resolveMentions 同时解析多个实体', async () => {
    const { db } = await createTestDb();
    await db.insert(works).values({ id: 'w_mm', title: '多引用', createdAt: 1, updatedAt: 1 });
    await db.insert(entities).values([
      { id: 'e1', workId: 'w_mm', kind: 'character', name: '沈舟' },
      { id: 'e2', workId: 'w_mm', kind: 'location', name: '旧码头' },
    ]);
    const text = await resolveMentions(db, 'w_mm', ['沈舟', '旧码头']);
    expect(text).toContain('沈舟');
    expect(text).toContain('旧码头');
    expect(text.split('\n').length).toBeGreaterThanOrEqual(3);
  });

  it('连通性测试在无文本返回时仍判成功', async () => {
    const provider = {
      kind: 'compatible',
      async *stream() {
        yield { type: 'done' as const, finishReason: 'stop' as const };
      },
    } as unknown as Provider;
    const result = await testModel(provider, { apiKey: 'k' }, 'm');
    expect(result.ok).toBe(true);
    expect(result.message).toContain('无文本返回');
  });
});