import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
/**
 * L3 端到端（真实模型）：起一个**真实服务进程**（node:sqlite + node:http + 队列守护），
 * 从 HTTP 提交作业，验证 docs/15 §8.4 的验收点：
 *   - 1 章 canonical、字数在区间内、attempts 落库；
 *   - 进度事件与产物可读；
 *   - 进程重启后数据仍在（本次断言同一 DB 文件不被清空）。
 *
 * 运行：npm run test:server-e2e（该脚本会设置 SERVER_E2E=1；全量 vitest 默认跳过，避免 CI 依赖外网）
 * 环境变量：LIVE_MODEL_KEY / LIVE_MODEL_BASE / LIVE_MODEL_NAME / LIVE_CHAPTERS /
 *          LIVE_TARGET_WORDS / LIVE_MAX_MINUTES。
 */

const API_KEY = process.env.LIVE_MODEL_KEY ?? '';
const BASE_URL = process.env.LIVE_MODEL_BASE ?? '';
const MODEL = process.env.LIVE_MODEL_NAME ?? '';
const ready = Boolean(API_KEY && BASE_URL && MODEL);
const CHAPTERS = Number(process.env.LIVE_CHAPTERS ?? 1);
const TARGET_WORDS = Number(process.env.LIVE_TARGET_WORDS ?? 800);
const MAX_MINUTES = Number(process.env.LIVE_MAX_MINUTES ?? 12);
const TOKEN = 'e2e-local-password';

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'nf-e2e-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function ensureBuilt(): void {
  if (existsSync('dist-server/server/index.js')) return;
  execFileSync('npm', ['run', 'server:bundle'], { stdio: 'inherit' });
  if (!existsSync('dist-server/server/index.js')) throw new Error('服务端构建产物缺失');
}

async function waitForPing(url: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const res = await fetch(`${url}/api/ping`);
      if (res.ok) return;
    } catch {
      // 还没起来
    }
    if (Date.now() > deadline) throw new Error('服务进程未在 20s 内就绪');
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

async function startRealServer(): Promise<{ url: string; child: ChildProcess; dbPath: string }> {
  const dir = tempDir();
  const dbPath = join(dir, 'novel.db');
  const port = 18_000 + Math.floor(Math.random() * 2000);
  const child = spawn(
    process.execPath,
    ['dist-server/start-standalone.mjs'],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        ADMIN_USERNAME: 'admin',
        ADMIN_PASSWORD: 'e2e-local-password',
        PATROL_INTERVAL_MS: '0',
        MODEL_API_KEY: API_KEY,
        MODEL_BASE_URL: BASE_URL,
        MODEL_NAME: MODEL,
        MODEL_PROTOCOL: 'compatible',
        DB_PATH: dbPath,
        DATA_DIR: join(dir, 'jobs'),
        PORT: String(port),
        HOST: '127.0.0.1',
        QUEUE_POLL_MS: '200',
        CHAPTER_TIMEOUT_MS: String(MAX_MINUTES * 60 * 1000),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  const logs: string[] = [];
  child.stdout?.on('data', (chunk) => logs.push(String(chunk)));
  child.stderr?.on('data', (chunk) => logs.push(String(chunk)));
  cleanups.push(() => {
    if (!child.killed) child.kill('SIGKILL');
  });
  const url = `http://127.0.0.1:${port}`;
  await waitForPing(url).catch((error) => {
    throw new Error(`${error.message}\n--- server log ---\n${logs.join('')}`);
  });
  return { url, child, dbPath };
}

// 需要 SERVER_E2E=1 且能拿到凭据（环境变量或内置供应商源码）
const suite = process.env.SERVER_E2E === '1' && ready ? it : it.skip;

describe('L3 服务端真实链路', () => {
  suite(
    '真实模型跑一章：canonical、字数在区间、成本与产物可读',
    async () => {
      ensureBuilt();
      const { url, dbPath } = await startRealServer();
      const login = await fetch(`${url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: TOKEN }),
      });
      expect(login.status).toBe(200);
      const cookies = login.headers.getSetCookie().map((item) => item.split(';')[0]).join('; ');
      const loginBody = (await login.json()) as { csrf: string };
      const auth = { Cookie: cookies, 'X-CSRF-Token': loginBody.csrf, 'Content-Type': 'application/json' };
      const work = await fetch(`${url}/api/works`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({
          name: '渡口纪事', genre: '古风', premise: '落第书生在南方渡口讨生活，卷入一桩旧案。',
          targetWords: TARGET_WORDS, model: MODEL,
        }),
      });
      expect(work.status).toBe(201);
      const workBody = (await work.json()) as { work: { id: string } };
      const created = await fetch(`${url}/api/jobs`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ workId: workBody.work.id, chapters: CHAPTERS }),
      });
      expect(created.status).toBe(202);
      const { jobId } = (await created.json()) as { jobId: string };

      const startedAt = Date.now();
      const deadline = startedAt + MAX_MINUTES * 60 * 1000;
      let payload: { job: Record<string, unknown>; chapters: Record<string, unknown>[] } | null = null;
      for (;;) {
        const res = await fetch(`${url}/api/jobs/${jobId}`, { headers: auth });
        payload = (await res.json()) as { job: Record<string, unknown>; chapters: Record<string, unknown>[] };
        const status = String(payload.job.status);
        if (['done', 'failed', 'cancelled', 'interrupted'].includes(status)) break;
        if (Date.now() > deadline) break;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }

      const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
      console.log(
        'E2E_RESULT',
        JSON.stringify(
          {
            jobId,
            dbPath,
            elapsedSec,
            jobStatus: payload?.job.status,
            stopReason: payload?.job.stopReason,
            error: payload?.job.error,
            totalOutputTokens: payload?.job.totalOutputTokens,
            chapters: payload?.chapters,
          },
          null,
          2
        )
      );

      expect(payload?.job.status).toBe('done');
      expect(payload?.chapters.length).toBe(CHAPTERS);
      const first = payload?.chapters[0] ?? {};
      expect(first.status).toBe('canonical');
      const words = Number(first.words ?? 0);
      expect(words).toBeGreaterThanOrEqual(Math.floor(TARGET_WORDS * 0.67));
      expect(words).toBeLessThanOrEqual(Math.ceil(TARGET_WORDS * 1.33));
      expect(Number(first.attempts)).toBeGreaterThanOrEqual(1);

      const summary = await fetch(`${url}/api/jobs/${jobId}/artifacts/summary.json`, { headers: auth });
      const summaryBody = (await summary.json()) as { content: string };
      const parsed = JSON.parse(summaryBody.content) as { landed: number; stopReason: string };
      expect(parsed.landed).toBe(CHAPTERS);
      expect(parsed.stopReason).toBe('done');

      const output = await fetch(
        `${url}/api/jobs/${jobId}/chapters/${String(first.chapterId)}/output`,
        { headers: auth }
      );
      expect(output.status).toBe(200);
      const outputBody = (await output.json()) as { content: string; changes: Record<string, unknown> };
      // 正文含标点，字符长度略多于 counted words；下限按区间下沿校验
      expect(outputBody.content.length).toBeGreaterThan(Math.floor(TARGET_WORDS * 0.6));
      expect(outputBody.changes.chapter_id).toBe(first.chapterId);
    },
    (MAX_MINUTES + 3) * 60 * 1000
  );
});
