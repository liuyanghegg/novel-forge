import { describe, expect, it } from 'vitest';
import { appendHistory, getOrCreateSession, listHistory } from '@/db/repos/chatHistory';
import { createTestDb } from './helpers/testDb';

describe('对话历史', () => {
  it('同一作品同一角色复用会话', async () => {
    const { db } = await createTestDb();
    const first = await getOrCreateSession(db, 'w_ch', 'assistant');
    const second = await getOrCreateSession(db, 'w_ch', 'assistant');
    expect(second).toBe(first);
  });

  it('按时间顺序返回，工具摘要保留', async () => {
    const { db } = await createTestDb();
    const sid = await getOrCreateSession(db, 'w_ch2', 'assistant');
    await appendHistory(db, sid, 'user', '把张三改成李四');
    await appendHistory(db, sid, 'assistant', '已改，影响第 1、2 章', [
      { name: '更新人物「张三」', ok: true },
    ]);

    const history = await listHistory(db, sid, 20);
    expect(history.map((item) => item.role)).toEqual(['user', 'assistant']);
    expect(history[1].content).toContain('影响第 1、2 章');
    expect(history[1].tools?.[0]).toEqual({ name: '更新人物「张三」', ok: true });
  });

  it('limit 只取最近若干条', async () => {
    const { db } = await createTestDb();
    const sid = await getOrCreateSession(db, 'w_ch3', 'assistant');
    for (let i = 0; i < 5; i += 1) {
      await appendHistory(db, sid, 'user', `第${i}条`);
    }
    const recent = await listHistory(db, sid, 2);
    expect(recent).toHaveLength(2);
    expect(recent[recent.length - 1].content).toBe('第4条');
  });
});