import { existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { FetchLike, ProviderConfig, ProviderKind } from '@/agent/providers/types';
import { DataStore } from './store';
import { JobRunner } from './jobs';
import { createApp, jobEventBridge } from './http';
import { bootstrapAdmin } from './bootstrap';
import { startPatrolWorker } from './patrol';
import { createProviderSessionResolver, providerForKind, DEFAULT_MAX_OUTPUT_TOKENS, DEFAULT_CONTEXT_WINDOW } from './session';

export type ServerConfig = {
  dataDir: string;
  token?: string;
  /** 管理员全局兜底 Key，可选；不配也能启动，用户各自配置自己的模型。 */
  modelApiKey?: string;
  modelBaseUrl?: string;
  modelName: string;
  protocol: ProviderKind;
  port: number;
  host: string;
  chapterTimeoutMs: number;
  webRoot: string;
  adminUsername: string;
  adminPassword?: string;
  allowRegistration: boolean;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  if (!env.DATA_DIR && !env.DB_PATH) throw new Error('缺少必需环境变量：DATA_DIR');
  const protocol = (env.MODEL_PROTOCOL ?? 'compatible') as ProviderKind;
  if (!['openai', 'compatible', 'anthropic', 'gemini'].includes(protocol)) {
    throw new Error(`MODEL_PROTOCOL 不支持：${protocol}`);
  }
  const webRoot = resolve(env.WEB_ROOT ?? './web');
  if (!existsSync(webRoot)) throw new Error(`Web 控制台目录不存在：${webRoot}`);
  return {
    dataDir: resolve(env.DATA_DIR ?? dirname(String(env.DB_PATH))),
    token: env.SERVER_TOKEN,
    modelApiKey: env.MODEL_API_KEY || undefined,
    modelBaseUrl: env.MODEL_BASE_URL,
    modelName: env.MODEL_NAME ?? '',
    protocol,
    port: Number(env.PORT ?? 8788),
    host: env.HOST ?? '0.0.0.0',
    chapterTimeoutMs: Number(env.CHAPTER_TIMEOUT_MS ?? 30 * 60 * 1000),
    webRoot,
    adminUsername: env.ADMIN_USERNAME ?? 'admin',
    adminPassword: env.ADMIN_PASSWORD,
    allowRegistration: env.ALLOW_REGISTRATION !== '0',
  };
}

export async function startServer(config: ServerConfig) {
  mkdirSync(config.dataDir, { recursive: true });
  const store = new DataStore(config.dataDir);
  const boot = bootstrapAdmin(store, { username: config.adminUsername, password: config.adminPassword });
  if (boot.created) {
    console.log(`[bootstrap] 已创建管理员 ${boot.username}`);
    if (boot.password) console.log(`[bootstrap] 初始密码（仅本次显示）：${boot.password}`);
  }
  const fallbackApiKey = config.modelApiKey ?? '';
  const providerConfig: ProviderConfig = {
    apiKey: fallbackApiKey,
    baseUrl: config.modelBaseUrl,
    fetchImpl: fetch as unknown as FetchLike,
  };
  const runner = new JobRunner({
    store,
    provider: providerForKind(config.protocol),
    providerConfig,
    chapterTimeoutMs: config.chapterTimeoutMs,
    maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
    contextWindow: DEFAULT_CONTEXT_WINDOW,
    onEvent: (_userId, jobId, event) => jobEventBridge.emit?.(jobId, event),
  });
  const interrupted = runner.markInterruptedOnStartup();
  if (interrupted > 0) console.log(`[recover] ${interrupted} 个作业标记为 interrupted`);
  const stopWorker = runner.startWorker(Number(process.env.QUEUE_POLL_MS ?? 1000));
  const patrolInterval = Number(process.env.PATROL_INTERVAL_MS ?? 5 * 60 * 1000);
  const stopPatrol = patrolInterval > 0 && fallbackApiKey
    ? startPatrolWorker(store, {
        intervalMs: patrolInterval,
        limit: Number(process.env.PATROL_LIMIT ?? 10),
        batchSize: Number(process.env.PATROL_BATCH_SIZE ?? 8),
        useModel: process.env.PATROL_USE_MODEL !== '0',
        provider: providerForKind(config.protocol),
        config: providerConfig,
        model: config.modelName,
      })
    : () => undefined;
  const authorSessionResolver = createProviderSessionResolver(store, {
    apiKey: fallbackApiKey || undefined,
    baseUrl: config.modelBaseUrl,
    model: config.modelName,
    protocol: config.protocol,
  });
  const app = createApp({
    runner,
    store,
    token: config.token,
    webRoot: config.webRoot,
    allowRegistration: config.allowRegistration,
    defaultModel: config.modelName,
    authorSessionResolver,
    patrolProvider: providerForKind(config.protocol),
    patrolConfig: providerConfig,
    patrolModel: config.modelName,
    patrolIntervalMs: patrolInterval,
    modelConfig: {
      protocol: config.protocol,
      baseUrl: config.modelBaseUrl,
      model: config.modelName,
      apiKey: config.modelApiKey,
      timeoutMs: 180_000,
    },
  });
  const { url, port } = await app.listen(config.port, config.host);
  console.log(`[server] listening ${url} | data=${config.dataDir} | web=${config.webRoot}`);
  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    console.log(`[server] ${signal} 收到，开始关闭`);
    stopWorker();
    stopPatrol();
    await app.close();
    store.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  return { app, store, runner, url, port };
}

// 支持 bundle 单文件、传统 dist-server 路径和直接入口，导入模块时不启动。
const entryPath = process.argv[1]?.replaceAll('\\', '/') ?? '';
const isEntry = /(^|\/)(dist-server\/server\/index\.js|server\/index\.js)$/.test(entryPath);
if (isEntry) {
  try {
    await startServer(loadConfig());
  } catch (error) {
    console.error(`[fatal] ${error instanceof Error ? error.stack : String(error)}`);
    process.exit(1);
  }
}
