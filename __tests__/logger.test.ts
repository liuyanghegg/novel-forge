import { beforeEach, describe, expect, it } from 'vitest';
import { clearLogs, getLogs, logger, setLogSink, subscribeLogs } from '../src/lib/logger';

describe('logger', () => {
  beforeEach(() => {
    clearLogs();
    setLogSink(null);
  });

  it('记录级别、模块与消息', () => {
    logger.info('pipeline', '开始生成', { chapterId: 'ch_1' });
    const [entry] = getLogs();
    expect(entry.scope).toBe('pipeline');
    expect(entry.level).toBe('info');
    expect(entry.data).toContain('ch_1');
  });

  it('data 中的密钥被脱敏', () => {
    logger.error('provider', '鉴权失败', { key: 'sk-abcdefgh12345678' });
    const [entry] = getLogs();
    expect(entry.data).not.toContain('sk-abcdefgh12345678');
    expect(entry.data).toContain('[redacted]');
  });

  it('超过上限时丢弃最旧记录', () => {
    for (let i = 0; i < 520; i += 1) {
      logger.debug('loop', `第 ${i} 条`);
    }
    const logs = getLogs();
    expect(logs.length).toBe(500);
    expect(logs[logs.length - 1].message).toBe('第 519 条');
  });

  it('订阅者能收到增量', () => {
    const received: number[] = [];
    const unsubscribe = subscribeLogs((list) => received.push(list.length));
    logger.warn('tool', '被拒绝');
    unsubscribe();
    logger.warn('tool', '不再通知');
    expect(received).toContain(1);
    expect(received[received.length - 1]).toBe(1);
  });

  it('只有 warn/error 触发落盘', () => {
    const persisted: string[] = [];
    setLogSink((entry) => persisted.push(entry.level));
    logger.info('app', '启动');
    logger.warn('tool', '拒绝');
    logger.error('provider', '失败');
    expect(persisted).toEqual(['warn', 'error']);
  });
});