import type { Provider, ProviderConfig } from '@/agent/providers/types';

export type ModelTestResult = {
  ok: boolean;
  latencyMs: number;
  message: string;
};

/**
 * 模型连通性测试（对应 AiCode ModelSheet 的 runModelTest）：
 * 发一次最小请求，量耗时；只关心首字/完成与错误原因，不解析内容。
 * provider 若不响应 abort，也会被外层硬超时兜住。
 */
export async function testModel(
  provider: Provider,
  config: ProviderConfig,
  model: string,
  timeoutMs = 20_000
): Promise<ModelTestResult> {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const collect = async (): Promise<ModelTestResult> => {
    let text = '';
    for await (const event of provider.stream(
      {
        model,
        messages: [{ role: 'user', content: 'ping' }],
        maxTokens: 8,
        temperature: 0,
        timeoutMs,
        signal: controller.signal,
      },
      config
    )) {
      if (event.type === 'text') text += event.delta;
      if (event.type === 'error') {
        return { ok: false, latencyMs: Date.now() - startedAt, message: event.message };
      }
    }
    return {
      ok: true,
      latencyMs: Date.now() - startedAt,
      message: text.trim() ? '连通' : '连通（无文本返回）',
    };
  };

  try {
    return await Promise.race([
      collect(),
      new Promise<ModelTestResult>((resolve) => {
        setTimeout(() => {
          resolve({
            ok: false,
            latencyMs: Date.now() - startedAt,
            message: `超时（${Math.round(timeoutMs / 1000)}s）`,
          });
        }, timeoutMs);
      }),
    ]);
  } catch (error) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      message: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timer);
  }
}