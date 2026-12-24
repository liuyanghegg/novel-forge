// Beta 真实进程验收：独立 bundle + 本地 OpenAI 协议上游 + 浏览器会话/CSRF。
// 不调用真实模型、不读取仓库内置凭据，不接触 DATA_DIR 指定的运行目录以外的数据。
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const reportDir = resolve(process.env.BETA_REPORT_DIR ?? join(root, 'docs/reports'));
const keep = process.env.BETA_SMOKE_KEEP === '1';
const workspace = await mkdtemp(join(tmpdir(), 'novel-forge-beta-'));
const processes = [];
const servers = [];
const report = {
  name: 'novel-forge-beta-process-smoke',
  startedAt: new Date().toISOString(),
  node: process.version,
  checks: [],
};
const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

function pass(name, detail) {
  report.checks.push({ name, result: 'PASS', detail });
  console.log(`PASS ${name}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`);
}

async function listen(server) {
  servers.push(server);
  await new Promise((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolvePromise);
  });
  return `http://127.0.0.1:${server.address().port}`;
}

// 模拟上游必须走 OpenAI SSE 与工具调用协议，不能绕过生产 writer pipeline。
const upstreamRequests = [];
const upstream = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
    res.writeHead(404).end();
    return;
  }
  let body = '';
  for await (const chunk of req) body += chunk;
  const request = JSON.parse(body);
  upstreamRequests.push({ model: request.model, toolChoice: request.tool_choice });
  const system = request.messages.find((message) => message.role === 'system')?.content ?? '';
  const user = request.messages.filter((message) => message.role === 'user').map((message) => message.content).join('\n');
  const chapterId = /chapter_id:\s*(\S+)/.exec(system)?.[1];
  const work = /请写《([^》]+)》/.exec(user)?.[1] ?? 'Beta 验收';
  const idx = Number(/第\s*(\d+)\s*章/.exec(user)?.[1] ?? 1);
  const target = Number(/目标字数\s*(\d+)/.exec(user)?.[1] ?? 600);
  const hasGateTool = request.tools?.some((tool) => tool.function.name === 'submit_gate_opinion');
  if (hasGateTool) {
    const revisionId = /revision_id:\s*(\S+)/.exec(system)?.[1] ?? 'rev_beta';
    const alreadySubmitted = request.messages.some((message) => message.role === 'tool');
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
    const chunk = (delta, finishReason = null) => ({ choices: [{ delta, finish_reason: finishReason }] });
    res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: null }))}\n\n`);
    if (!alreadySubmitted) {
      res.write(`data: ${JSON.stringify(chunk({
        tool_calls: [{
          index: 0,
          id: 'call_beta_gate',
          type: 'function',
          function: {
            name: 'submit_gate_opinion',
            arguments: JSON.stringify({ revision_id: revisionId, verdict: 'pass', findings: [] }),
          },
        }],
      }))}\n\n`);
      res.write(`data: ${JSON.stringify({ ...chunk({}, 'tool_calls'), usage: { prompt_tokens: 300, completion_tokens: 20 } })}\n\n`);
    } else {
      res.write(`data: ${JSON.stringify(chunk({ content: '校验通过。' }))}\n\n`);
      res.write(`data: ${JSON.stringify({ ...chunk({}, 'stop'), usage: { prompt_tokens: 300, completion_tokens: 8 } })}\n\n`);
    }
    res.end('data: [DONE]\n\n');
    return;
  }
  if (!chapterId || !request.tools?.some((tool) => tool.function.name === 'submit_chapter_output')) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'missing chapter protocol' } }));
    return;
  }
  const sentence = `${work}的主角在第${idx}章走进雨中的渡口，核对船票后收起旧信。`;
  const content = sentence.repeat(Math.ceil((target * 0.8) / sentence.length));
  const changes = {
    chapter_id: chapterId,
    fact_updates: [],
    foreshadow_actions: [],
    new_entities: [],
    conflict_updates: [],
    time_advance: { day: idx },
  };
  const toolCall = {
    id: `call_beta_${idx}`,
    type: 'function',
    function: {
      name: 'submit_chapter_output',
      arguments: JSON.stringify({ content, changes }),
    },
  };
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
  const chunk = (delta, finishReason = null) => ({ choices: [{ delta, finish_reason: finishReason }] });
  res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: null }))}\n\n`);
  res.write(`data: ${JSON.stringify(chunk({ tool_calls: [{ index: 0, ...toolCall }] }))}\n\n`);
  res.write(`data: ${JSON.stringify({ ...chunk({}, 'tool_calls'), usage: { prompt_tokens: 500, completion_tokens: target } })}\n\n`);
  res.end('data: [DONE]\n\n');
});
const upstreamUrl = await listen(upstream);

function client(baseUrl) {
  const cookies = new Map();
  const request = async (path, { method = 'GET', body, headers = {}, expectError = false } = {}) => {
    const requestHeaders = { ...headers };
    if (cookies.size) requestHeaders.cookie = [...cookies].map(([key, value]) => `${key}=${value}`).join('; ');
    if (body !== undefined && !Object.hasOwn(headers, 'x-csrf-token')) {
      requestHeaders['content-type'] = 'application/json';
      if (cookies.get('nf_csrf')) requestHeaders['x-csrf-token'] = cookies.get('nf_csrf');
    }
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: requestHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [key, value] = cookie.split(';')[0].split('=');
      cookies.set(key, value);
    }
    const text = await response.text();
    let parsed;
    try { parsed = JSON.parse(text); } catch { parsed = text; }
    assert.ok(expectError || response.status < 400, `${method} ${path}: ${response.status} ${text}`);
    return { status: response.status, body: parsed, headers: response.headers };
  };
  return { request, cookies };
}

async function start(dataDir, { admin = false, args = [] } = {}) {
  const port = 22000 + Math.floor(Math.random() * 3000);
  const baseUrl = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    DATA_DIR: dataDir,
    WEB_ROOT: join(root, 'web'),
    MODEL_API_KEY: 'smoke',
    MODEL_BASE_URL: `${upstreamUrl}/v1`,
    MODEL_NAME: 'beta-smoke-model',
    MODEL_PROTOCOL: 'compatible',
    PATROL_INTERVAL_MS: '0',
    QUEUE_POLL_MS: '40',
    CHAPTER_TIMEOUT_MS: '60000',
  };
  if (admin) {
    env.ADMIN_USERNAME = 'admin';
    env.ADMIN_PASSWORD = 'beta-local-password';
  }
  const child = spawn(process.execPath, [join(root, 'dist-server/start-standalone.mjs'), ...args], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  processes.push(child);
  let logs = '';
  child.stdout.on('data', (chunk) => { logs += chunk; });
  child.stderr.on('data', (chunk) => { logs += chunk; });
  for (let i = 0; i < 150; i += 1) {
    if (child.exitCode !== null) throw new Error(`服务退出 ${child.exitCode}: ${logs}`);
    try {
      if ((await fetch(`${baseUrl}/api/ping`)).ok) return { baseUrl, child, logs: () => logs };
    } catch { /* 等待服务绑定端口 */ }
    await sleep(40);
  }
  throw new Error(`服务未就绪: ${logs}`);
}

async function stop(child) {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([
    new Promise((resolvePromise) => child.once('exit', resolvePromise)),
    sleep(10000).then(() => { if (child.exitCode === null) child.kill('SIGKILL'); }),
  ]);
}

async function waitJob(api, id) {
  for (let i = 0; i < 750; i += 1) {
    const { body } = await api.request(`/api/jobs/${id}`);
    if (body.job.status === 'done') return body;
    assert.notEqual(body.job.status, 'failed', JSON.stringify(body));
    assert.ok(!['cancelled', 'interrupted'].includes(body.job.status), JSON.stringify(body));
    await sleep(80);
  }
  throw new Error(`作业超时: ${id}`);
}

async function login(baseUrl, username, password) {
  const api = client(baseUrl);
  const result = await api.request('/api/auth/login', { method: 'POST', body: { username, password } });
  assert.equal(result.body.user.username, username);
  return api;
}

async function createWork(api, name) {
  const result = await api.request('/api/works', {
    method: 'POST',
    body: { name, genre: '测试', premise: 'Beta 隔离验收', model: 'beta-smoke-model', targetWords: 600 },
  });
  assert.equal(result.status, 201);
  return result.body.work;
}

async function submit(api, workId) {
  const result = await api.request('/api/jobs', { method: 'POST', body: { workId, chapters: 1 } });
  assert.equal(result.status, 202);
  return result.body.jobId;
}

async function snapshot(api, workId) {
  const chapters = (await api.request(`/api/works/${workId}/chapters`)).body.chapters;
  return chapters.map(({ chapterId, idx, status, words }) => ({ chapterId, idx, status, words }));
}

try {
  assert.ok(existsSync(join(root, 'dist-server/start-standalone.mjs')), '缺少独立入口');
  assert.ok(existsSync(join(root, 'dist-server/server/index.js')), '缺少 bundle');
  const dataDir = join(workspace, 'original-data');
  const first = await start(dataDir, { admin: true });
  const admin = await login(first.baseUrl, 'admin', 'beta-local-password');
  const health = (await admin.request('/api/health')).body;
  assert.equal(health.ok, true);
  pass('独立 bundle 真实进程启动与健康检查', { version: health.version, node: process.version });

  await admin.request('/api/auth/register', {
    method: 'POST', body: { username: 'beta-user', password: 'beta-user-password' },
  });
  const other = await login(first.baseUrl, 'beta-user', 'beta-user-password');
  const workA = await createWork(admin, '管理员验收书');
  const workB = await createWork(other, '使用者验收书');
  const [jobA, jobB] = [await submit(admin, workA.id), await submit(other, workB.id)];
  const [resultA, resultB] = [await waitJob(admin, jobA), await waitJob(other, jobB)];
  assert.equal(resultA.chapters[0].status, 'canonical');
  assert.equal(resultB.chapters[0].status, 'canonical');
  assert.ok(resultA.chapters[0].words >= 400 && resultA.chapters[0].words <= 800);
  assert.ok(resultB.chapters[0].words >= 400 && resultB.chapters[0].words <= 800);
  assert.ok(upstreamRequests.some((request) => request.toolChoice?.function?.name === 'submit_chapter_output'));
  pass('真实队列双账号生成与 OpenAI 工具提交协议', { jobs: [jobA, jobB], upstreamCalls: upstreamRequests.length });

  const forbidden = [];
  for (const path of [`/api/works/${workA.id}`, `/api/jobs/${jobA}`, `/api/jobs/${jobA}/artifacts/fulltext.md`]) {
    const response = await other.request(path, { expectError: true });
    forbidden.push({ path, status: response.status });
    assert.equal(response.status, 404);
  }
  pass('登录后的跨账号作品、作业、产物访问均为 404', forbidden);

  const artifact = await admin.request(`/api/jobs/${jobA}/export/fulltext.md`);
  assert.match(artifact.headers.get('content-disposition') ?? '', /attachment/);
  assert.match(artifact.body, /第1章/);
  pass('正文产物可通过浏览器下载接口读取');

  const csrfResponse = await other.request('/api/jobs', {
    method: 'POST',
    headers: { 'x-csrf-token': 'invalid' },
    body: { workId: workB.id, chapters: 1 },
    expectError: true,
  });
  assert.equal(csrfResponse.status, 401);
  pass('会话写操作缺少 CSRF 时拒绝');

  const before = await snapshot(admin, workA.id);
  await stop(first.child);
  const second = await start(dataDir);
  const adminAfterRestart = await login(second.baseUrl, 'admin', 'beta-local-password');
  assert.deepEqual(await snapshot(adminAfterRestart, workA.id), before);
  assert.equal((await adminAfterRestart.request(`/api/jobs/${jobA}`)).body.job.status, 'done');
  pass('真实进程 SIGTERM 重启后账号、作品、章节与作业保持');

  // 在线备份通过 Node 内置 API，避免 cp 活跃 WAL 文件导致恢复不一致。
  const backupDir = join(workspace, 'backup');
  const backupScript = spawn(process.execPath, [join(root, 'scripts/backup-online.mjs'), dataDir, backupDir], { cwd: root, stdio: 'inherit' });
  const backupCode = await new Promise((resolvePromise) => backupScript.once('exit', resolvePromise));
  assert.equal(backupCode, 0);
  await stop(second.child);
  const restoreDir = join(workspace, 'restored');
  await mkdir(restoreDir, { recursive: true });
  const { readdirSync } = await import('node:fs');
  const archiveName = readdirSync(backupDir).filter((name) => name.endsWith('.tgz')).sort().at(-1);
  assert.ok(archiveName);
  execFileSync('tar', ['xzf', join(backupDir, archiveName), '-C', restoreDir], { stdio: 'inherit' });
  const restored = await start(join(restoreDir, 'data'));
  const restoredAdmin = await login(restored.baseUrl, 'admin', 'beta-local-password');
  assert.deepEqual(await snapshot(restoredAdmin, workA.id), before);
  assert.match((await restoredAdmin.request(`/api/jobs/${jobA}/export/fulltext.md`)).body, /第1章/);
  const checkpoints = (await restoredAdmin.request(`/api/works/${workA.id}/checkpoints`)).body.checkpoints;
  assert.ok(checkpoints.length > 0);
  const rollback = await restoredAdmin.request(`/api/works/${workA.id}/checkpoints/${checkpoints[0].id}/restore`, {
    method: 'POST', body: { confirm: true },
  });
  assert.ok(rollback.body.restored.chapters >= 0);
  pass('异目录恢复后仍可下载正文与执行检查点回滚');
  const restoredOther = await login(restored.baseUrl, 'beta-user', 'beta-user-password');
  assert.equal((await restoredOther.request('/api/works')).body.works[0].id, workB.id);
  assert.equal((await restoredOther.request(`/api/jobs/${jobB}`)).body.job.status, 'done');
  pass('在线备份、解包恢复、双账号登录及作业内容一致', { backup: join(workspace, 'backup') });

  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(restoreDir, 'data', 'root.db'), { readOnly: true });
  const users = db.prepare('SELECT username, password_hash FROM users ORDER BY username').all();
  assert.ok(users.every((user) => !String(user.password_hash).includes('beta-local-password') && !String(user.password_hash).includes('beta-user-password')));
  db.close();
  pass('恢复后的根库不保存明文密码');

  await stop(restored.child);
  report.result = 'PASS';
} catch (error) {
  report.result = 'FAIL';
  report.error = error instanceof Error ? error.stack : String(error);
  console.error(report.error);
  process.exitCode = 1;
} finally {
  for (const child of processes) await stop(child);
  for (const server of servers) await new Promise((resolvePromise) => server.close(resolvePromise));
  report.finishedAt = new Date().toISOString();
  await mkdir(reportDir, { recursive: true });
  const destination = join(reportDir, 'beta-process-smoke.json');
  await writeFile(destination, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`REPORT ${destination}`);
  if (!keep) await rm(workspace, { recursive: true, force: true });
  else console.log(`WORKSPACE ${workspace}`);
}

