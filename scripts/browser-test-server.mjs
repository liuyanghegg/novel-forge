// 隔离的浏览器验收环境：真实 Web 服务 + 可控 OpenAI 协议上游。
// 默认写入 /tmp，不会读取或修改现有 data/；端口与账号写在控制台供测试脚本使用。
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const dir = process.env.BETA_UI_DATA ?? await mkdtemp(join(tmpdir(), 'novel-forge-browser-'));
const port = Number(process.env.BETA_UI_PORT ?? 18788);
const upstreamPort = Number(process.env.BETA_UI_UPSTREAM_PORT ?? 18789);
let requestCount = 0;
const upstream = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const request = JSON.parse(raw || '{}');
  requestCount += 1;
  const system = request.messages?.find((message) => message.role === 'system')?.content ?? '';
  const user = request.messages?.filter((message) => message.role === 'user').map((message) => message.content).join('\n') ?? '';
  const hasGateTool = request.tools?.some((tool) => tool.function?.name === 'submit_gate_opinion');
  if (hasGateTool) {
    const revisionId = /revision_id:\s*(\S+)/.exec(system)?.[1] ?? 'rev_browser';
    const alreadySubmitted = request.messages?.some((message) => message.role === 'tool');
    const chunk = (delta, finishReason = null) => ({ choices: [{ delta, finish_reason: finishReason }] });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: null }))}\n\n`);
    if (!alreadySubmitted) {
      res.write(`data: ${JSON.stringify(chunk({
        tool_calls: [{
          index: 0,
          id: 'browser-gate-call',
          type: 'function',
          function: {
            name: 'submit_gate_opinion',
            arguments: JSON.stringify({ revision_id: revisionId, verdict: 'pass', findings: [] }),
          },
        }],
      }))}\n\n`);
      res.write(`data: ${JSON.stringify({ ...chunk({}, 'tool_calls'), usage: { prompt_tokens: 200, completion_tokens: 20 } })}\n\n`);
    } else {
      res.write(`data: ${JSON.stringify(chunk({ content: '校验通过。' }))}\n\n`);
      res.write(`data: ${JSON.stringify({ ...chunk({}, 'stop'), usage: { prompt_tokens: 200, completion_tokens: 8 } })}\n\n`);
    }
    res.end('data: [DONE]\n\n');
    return;
  }
  const chapterId = /chapter_id:\s*(\S+)/.exec(system)?.[1] ?? 'ch_browser';
  const title = /请写《([^》]+)》/.exec(user)?.[1] ?? '浏览器验收作品';
  const target = Number(/目标字数\s*(\d+)/.exec(user)?.[1] ?? 600);
  const idx = Number(/第\s*(\d+)\s*章/.exec(user)?.[1] ?? 1);
  const sentence = `${title}的主角在第${idx}章来到渡口，收起信件，听见远处的船声。`;
  const content = sentence.repeat(Math.ceil(target * 0.98 / sentence.length));
  const changes = {
    chapter_id: chapterId,
    fact_updates: [], foreshadow_actions: [], new_entities: [], conflict_updates: [],
    time_advance: { day: idx },
  };
  const toolCall = {
    index: 0, id: 'browser-call', type: 'function',
    function: { name: 'submit_chapter_output', arguments: JSON.stringify({ content, changes }) },
  };
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  await new Promise((resolve) => setTimeout(resolve, Number(process.env.BETA_UI_DELAY_MS ?? 1200)));
  const chunk = (delta, finishReason = null) => ({ choices: [{ delta, finish_reason: finishReason }] });
  res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: null }))}\n\n`);
  res.write(`data: ${JSON.stringify(chunk({ tool_calls: [toolCall] }))}\n\n`);
  res.write(`data: ${JSON.stringify({ ...chunk({}, 'tool_calls'), usage: { prompt_tokens: 400, completion_tokens: target } })}\n\n`);
  res.end('data: [DONE]\n\n');
});
await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve));
const child = spawn(process.execPath, [join(root, 'dist-server/start-standalone.mjs')], {
  cwd: root,
  env: {
    ...process.env,
    PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir,
    WEB_ROOT: join(root, 'web'),
    ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'beta-local-password',
    MODEL_API_KEY: 'local', MODEL_BASE_URL: `http://127.0.0.1:${upstreamPort}/v1`,
    MODEL_NAME: 'browser-smoke-model', MODEL_PROTOCOL: 'compatible',
    PATROL_INTERVAL_MS: '0', QUEUE_POLL_MS: '250',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout.on('data', (data) => process.stdout.write(data));
child.stderr.on('data', (data) => process.stderr.write(data));
for (let i = 0; i < 100; i += 1) {
  try {
    if ((await fetch(`http://127.0.0.1:${port}/api/ping`)).ok) break;
  } catch { /* wait for startup */ }
  await new Promise((resolve) => setTimeout(resolve, 100));
}
console.log(JSON.stringify({
  url: `http://127.0.0.1:${port}`,
  username: 'admin', password: 'beta-local-password', dataDir: dir,
}));
const shutdown = async () => {
  child.kill('SIGTERM');
  await new Promise((resolve) => upstream.close(resolve));
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
