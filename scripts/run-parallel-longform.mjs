import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const baseUrl = process.env.RUN_BASE_URL ?? 'http://127.0.0.1:18790';
const username = process.env.RUN_USERNAME ?? 'admin';
const password = process.env.RUN_PASSWORD ?? '';
if (!password) throw new Error('缺少 RUN_PASSWORD');
const chapters = Number(process.env.RUN_CHAPTERS ?? 30);
const targetWords = Number(process.env.RUN_TARGET_WORDS ?? 1800);
const planBuffer = Number(process.env.RUN_PLAN_BUFFER ?? 5);
const title = process.env.RUN_TITLE ?? '旧船回声';
const outputDir = process.env.RUN_OUTPUT_DIR ?? join(process.cwd(), 'data', 'parallel-30');
const existingWorkId = process.env.RUN_WORK_ID;
const expectedChapters = Number(process.env.RUN_EXPECTED_CHAPTERS ?? chapters);
const genre = process.env.RUN_GENRE ?? '悬疑';
const premise =
  process.env.RUN_PREMISE ??
  '渡口看守人的儿子追查父亲旧船失踪的真相，却发现整条航运记录被人为改写。';
const protagonist =
  process.env.RUN_PROTAGONIST ?? '沈舟，28岁，回渡口接手父亲留下的修船铺';
const inspiration =
  process.env.RUN_INSPIRATION ?? '一封迟到二十年的信把沈舟引回旧渡口，船票上的日期却在他父亲失踪之后。';
const hardRules = (process.env.RUN_HARD_RULES ?? [
  '世界没有超自然力量，所有线索都能落到具体人物、物件或记录',
  '主角每次接近真相都要付出可感知的现实代价',
  '旧船失踪的真相不能靠临时新增人物解决',
].join('|')).split('|').map((item) => item.trim()).filter(Boolean);
const runModel = process.env.RUN_MODEL ?? process.env.MODEL_NAME ?? '';
if (!runModel) throw new Error('缺少 RUN_MODEL 或 MODEL_NAME');

const cookies = new Map();

function cookieHeader() {
  return [...cookies.entries()].map(([key, value]) => `${key}=${value}`).join('; ');
}

function rememberCookies(response) {
  for (const raw of response.headers.getSetCookie?.() ?? []) {
    const [pair] = raw.split(';');
    const [key, ...rest] = pair.split('=');
    const value = rest.join('=');
    if (value) cookies.set(key, value);
    else cookies.delete(key);
  }
}

async function request(path, options = {}) {
  const method = options.method ?? 'GET';
  const headers = { ...(options.headers ?? {}) };
  if (cookies.size) headers.Cookie = cookieHeader();
  if (method !== 'GET' && method !== 'HEAD') {
    headers['Content-Type'] = 'application/json';
    const csrf = cookies.get('nf_csrf');
    if (csrf) headers['X-CSRF-Token'] = decodeURIComponent(csrf);
  }
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  rememberCookies(response);
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  if (!response.ok) {
    throw new Error(`${method} ${path} -> ${response.status}: ${text.slice(0, 1000)}`);
  }
  return body;
}

function progressLine(job) {
  return `${new Date().toISOString()} ${job.status} ${job.stopReason ?? ''} ` +
    `${job.chapters} 章 ${job.totalOutputTokens} tokens`;
}

await mkdir(outputDir, { recursive: true });
await request('/api/auth/login', {
  method: 'POST',
  body: { username, password },
});

let workId = existingWorkId;
if (!workId) {
  const created = await request('/api/works', {
    method: 'POST',
    body: {
      name: title,
      genre,
      premise,
      protagonist,
      inspiration,
      planChapters: expectedChapters,
      targetWords,
      narrativePerson: 'third',
      narrativeVoice: 'limited',
      hardRules,
      model: runModel,
    },
  });
  workId = created.work.id;
}

const job = await request('/api/jobs', {
  method: 'POST',
  body: {
    workId,
    chapters,
    planFirst: true,
    parallelPlanning: true,
    planBuffer,
    mode: 'auto',
  },
});
console.log(
  JSON.stringify({ workId, jobId: job.jobId, chapters, expectedChapters, targetWords, planBuffer })
);

let lastEventSeq = 0;
let finished = null;
const startedAt = Date.now();
while (true) {
  const detail = await request(`/api/jobs/${encodeURIComponent(job.jobId)}`);
  const current = detail.job;
  for (const event of detail.chapters ?? []) {
    if (['canonical', 'rejected', 'pending_qa_blocked', 'error'].includes(event.status)) {
      console.log(
        `CHAPTER ${event.idx} ${event.status} words=${event.words ?? '-'} ` +
          `attempts=${event.attempts ?? '-'} ${event.failure ?? ''}`
      );
    }
  }
  const log = await request(
    `/api/jobs/${encodeURIComponent(job.jobId)}/log?after=${lastEventSeq}`
  );
  for (const event of log.events ?? []) {
    lastEventSeq = Math.max(lastEventSeq, Number(event.seq));
    if (/蓝图|并进|失败|打回|完成|超时|取消/.test(String(event.message ?? ''))) {
      console.log(`EVENT ${event.seq} ${event.type} ${event.message ?? ''}`);
    }
  }
  console.log(progressLine(current));
  if (['done', 'failed', 'cancelled', 'interrupted'].includes(current.status)) {
    finished = current;
    break;
  }
  if (Date.now() - startedAt > 12 * 60 * 60 * 1000) {
    throw new Error('长跑超过 12 小时本地看护上限');
  }
  await new Promise((resolve) => setTimeout(resolve, 15_000));
}

const acceptance = await request(
  `/api/works/${encodeURIComponent(workId)}/acceptance?expected=${expectedChapters}`
);
const exportResponse = await fetch(
  `${baseUrl}/api/works/${encodeURIComponent(workId)}/export?format=md&onlyCanonical=1&includeOutline=1`,
  { headers: { Cookie: cookieHeader() } }
);
const manuscript = await exportResponse.text();
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const manuscriptPath = join(outputDir, `${stamp}-${title}.md`);
const summaryPath = join(outputDir, `${stamp}-summary.json`);
await writeFile(manuscriptPath, manuscript);
await writeFile(
  summaryPath,
  JSON.stringify(
    {
      workId,
      jobId: job.jobId,
      finished,
      acceptance: acceptance.report,
      manuscriptPath,
      elapsedMs: Date.now() - startedAt,
    },
    null,
    2
  )
);
console.log(JSON.stringify({ manuscriptPath, summaryPath, acceptance: acceptance.report }, null, 2));
