import { describe, expect, it } from 'vitest';
import { openWorkDb } from '../server/db';
import { loadPrompt, savePrompt } from '@/domain/prompts/loader';

describe('阶段提示词读取与覆盖', () => {
  it('默认返回内置提示词，保存后返回自定义版本', async () => {
    const pipeline = openWorkDb({ path: ':memory:' });
    try {
      const builtin = await loadPrompt(pipeline.db, 'writer');
      expect(builtin.source).toBe('builtin');
      expect(builtin.content.length).toBeGreaterThan(0);
      await savePrompt(pipeline.db, 'writer', '自定义写手指令');
      const custom = await loadPrompt(pipeline.db, 'writer');
      expect(custom.source).toBe('db');
      expect(custom.content).toBe('自定义写手指令');
    } finally {
      pipeline.close();
    }
  });
});
