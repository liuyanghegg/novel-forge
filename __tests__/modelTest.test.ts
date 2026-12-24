import { describe, expect, it } from 'vitest';
import type { Provider } from '@/agent/providers/types';
import { testModel } from '@/domain/services/modelTest';

const config = { apiKey: 'k' };

describe('模型连通性测试', () => {
  it('成功返回耗时与连通', async () => {
    const provider = {
      kind: 'openai',
      // eslint-disable-next-line require-yield
      async *stream() {
        yield { type: 'text', delta: 'pong' };
      },
    } as unknown as Provider;
    const result = await testModel(provider, config, 'm');
    expect(result.ok).toBe(true);
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(result.message).toContain('连通');
  });

  it('错误事件返回失败与原因', async () => {
    const provider = {
      kind: 'openai',
      async *stream() {
        yield { type: 'error', code: 'server', message: 'boom' };
      },
    } as unknown as Provider;
    const result = await testModel(provider, config, 'm');
    expect(result.ok).toBe(false);
    expect(result.message).toBe('boom');
  });

  it('抛异常也返回失败', async () => {
    const provider = {
      kind: 'openai',
      async *stream() {
        throw new Error('network down');
      },
    } as unknown as Provider;
    const result = await testModel(provider, config, 'm');
    expect(result.ok).toBe(false);
    expect(result.message).toContain('network down');
  });

  it('provider 不响应 abort 也会被硬超时兜住', async () => {
    const provider = {
      kind: 'openai',
      async *stream() {
        await new Promise((resolve) => setTimeout(resolve, 500));
        yield { type: 'text' as const, delta: 'late' };
      },
    } as unknown as Provider;
    const result = await testModel(provider, config, 'm', 80);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('超时');
  });
});