// 作业视图（从 app.js 拆出）
import { state } from '../store.js';
import { api } from '../apiClient.js';
import { esc, fmtTime, fmtNum, statusTag } from '../lib/format.js';
import { rerender } from '../bus.js';
import { closeStream } from '../stream.js';

async function renderJobs(main) {
  const { jobs } = await api('/api/jobs?limit=100');
  state.jobs = jobs;
  main.innerHTML = `
    <div class="page-head">
      <div><h2>作业</h2><p>共 ${jobs.length} 条 · 生成一次只跑一个，先提交先执行</p></div>
      <button class="btn" id="refresh">刷新</button>
    </div>
    <div class="card">
      <table>
        <thead><tr><th>时间</th><th>作品</th><th class="num">章数</th><th>状态</th><th class="num">tokens</th><th></th></tr></thead>
        <tbody>${jobs
          .map(
            (job) => `<tr>
              <td class="mono">${fmtTime(job.createdAt)}</td>
              <td>${esc(job.workTitle)}</td>
              <td class="num">${fmtNum(job.chapters)}</td>
              <td>${statusTag(job.status)}${job.error ? `<div class="muted">${esc(job.error)}</div>` : ''}</td>
              <td class="num">${fmtNum(job.totalOutputTokens)}</td>
              <td class="num"><a class="btn small" href="#/job/${esc(job.id)}">详情</a></td>
            </tr>`
          )
          .join('') || '<tr><td colspan="6" class="muted">还没有作业</td></tr>'}
        </tbody>
      </table>
    </div>`;
  document.getElementById('refresh').addEventListener('click', () => rerender());
}

async function openJob(jobId) {
  state.view = 'job';
  state.jobId = jobId;
  await rerender();
}

async function renderJob(main) {
  const [{ job, chapters }, { jobs }] = await Promise.all([
    api(`/api/jobs/${encodeURIComponent(state.jobId)}`),
    api('/api/jobs?limit=100'),
  ]);
  state.job = job;
  state.jobChapters = chapters;

  main.innerHTML = `
    <div class="page-head">
      <div>
        <h2>作业详情</h2>
        <p>${esc(job.workTitle)} · ${fmtTime(job.createdAt)} · ${statusTag(job.status)}</p>
      </div>
      <div class="row">
        <a class="btn" href="#/works">← 作品</a>
        ${
          job.status === 'paused'
            ? `<button class="btn primary" data-resume="${esc(job.id)}">确认继续</button>`
            : ''
        }
        ${job.status === 'running' || job.status === 'queued' || job.status === 'paused'
          ? `<button class="btn danger" id="cancel-job">取消作业</button>`
          : ''}
        <button class="btn" id="refresh">刷新</button>
      </div>
    </div>
    <div class="stack">
      <div class="card">
        <div class="row" style="justify-content:space-between">
          <strong>进度</strong>
          <span class="muted mono">${esc(job.id)}</span>
        </div>
        <div id="step-track" class="row" style="gap:6px;flex-wrap:wrap;margin-top:10px">
          ${['蓝图规划', '正文生成', '校验', '润色', '状态回写', '完成']
            .map((label, index) => `<span data-step="${index}" style="font-size:12px;padding:3px 9px;border-radius:999px;background:var(--panel-2,#f2f1ec);color:var(--muted,#888)">${label}</span>`)
            .join('')}
        </div>
        <div class="progress-box" id="log" style="margin-top:10px"></div>
        ${job.error ? `<div class="error" style="margin-top:12px">${esc(job.error)}</div>` : ''}
      </div>
      <div class="card">
        <strong>章节结果</strong>
        <table style="margin-top:12px">
          <thead><tr><th class="num">章</th><th>状态</th><th class="num">字数</th><th class="num">尝试</th><th>失败原因</th><th></th></tr></thead>
          <tbody>${chapters
            .map(
              (chapter) => `<tr>
                <td class="num">${chapter.idx}</td>
                <td>${statusTag(chapter.status)}</td>
                <td class="num">${fmtNum(chapter.words)}</td>
                <td class="num">${fmtNum(chapter.attempts)}</td>
                <td class="muted">${esc(chapter.failure || '')}</td>
                <td class="num">${
                  chapter.revisionId
                    ? `<button class="btn small" data-read="${esc(job.id)}" data-work="${esc(job.workId)}" data-chapter="${esc(chapter.chapterId)}">阅读</button>`
                    : ''
                }</td>
              </tr>`
            )
            .join('') || '<tr><td colspan="6" class="muted">还没有章节结果</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>`;

  document.getElementById('refresh').addEventListener('click', () => rerender());
  const cancel = document.getElementById('cancel-job');
  if (cancel) {
    cancel.addEventListener('click', async () => {
      if (!confirm('取消这个作业？已落地的章节会保留。')) return;
      await api(`/api/jobs/${encodeURIComponent(job.id)}`, { method: 'DELETE' }).catch((error) => alert(error.message));
      rerender();
    });
  }

  await streamEvents(job);
}

async function streamEvents(job) {
  closeStream();
  const log = document.getElementById('log');
  if (!log) return;
  const lines = [];
  const track = document.getElementById('step-track');
  let reached = -1;
  const advanceSteps = (message) => {
    const text = String(message || '');
    const patterns = [
      /(章纲|蓝图|规划)/,
      /(起草|正文|开写|写作|生成第)/,
      /(校验|审查|gate)/,
      /(润色|去\s*AI|AI\s*味)/,
      /(落章|回写|快照|canonical|摘要)/,
      /(完成|作业完成|已落地)/,
    ];
    for (let i = 0; i < patterns.length; i += 1) {
      if (patterns[i].test(text) && i > reached) reached = i;
    }
    if (!track) return;
    for (const chip of track.querySelectorAll('[data-step]')) {
      const index = Number(chip.dataset.step);
      const done = index < reached || reached === patterns.length - 1;
      const active = index === reached && !done;
      chip.style.background = done ? 'var(--ok-bg,#e3f2e8)' : active ? 'var(--accent-bg,#f7ead9)' : 'var(--panel-2,#f2f1ec)';
      chip.style.color = done ? 'var(--ok,#1d7a4b)' : active ? 'var(--accent,#8a5a1f)' : 'var(--muted,#888)';
      chip.style.fontWeight = active ? '600' : '400';
    }
  };

  const push = (type, message) => {
    const cls = type === 'done' ? 'ok' : type === 'failed' || type === 'cancelled' ? 'err' : 'info';
    lines.push(`<span class="t">${new Date().toLocaleTimeString('zh-CN', { hour12: false })}</span> <span class="${cls}">${esc(message)}</span>`);
    log.innerHTML = lines.slice(-200).join('\n');
    log.scrollTop = log.scrollHeight;
    advanceSteps(message);
  };

  const { events } = await api(`/api/jobs/${encodeURIComponent(job.id)}/log?after=0`).catch(() => ({ events: [] }));
  let lastSeq = 0;
  for (const event of events) {
    push(event.type, event.message || event.type);
    lastSeq = Math.max(lastSeq, Number(event.seq) || 0);
  }
  push('info', `作业 ${job.id} · ${job.status}`);
  if (job.status === 'running' || job.status === 'queued') {
    const finish = () => {
      closeStream();
      // 统一处理终态：完成后重新读取章节、状态和下载入口。
      setTimeout(() => {
        if (state.view === 'job' && state.jobId === job.id) void rerender();
      }, 400);
    };
    // 轮询兜底：反代/网关可能缓冲 SSE，页面不能因此永远停在“排队中”。
    state.eventPoll = setInterval(async () => {
      try {
        const result = await api(`/api/jobs/${encodeURIComponent(job.id)}/log?after=${lastSeq}`);
        for (const event of result.events) {
          push(event.type, event.message || event.type);
          lastSeq = Math.max(lastSeq, Number(event.seq) || 0);
        }
        const jobNow = await api(`/api/jobs/${encodeURIComponent(job.id)}`);
        if (['done', 'failed', 'cancelled', 'interrupted'].includes(jobNow.job.status)) finish();
      } catch {
        // 轮询失败由下一轮重试
      }
    }, 3000);
    const source = new EventSource(`/api/jobs/${encodeURIComponent(job.id)}/events`);
    state.eventSource = source;
    const receive = (event) => {
      try {
        const data = JSON.parse(event.data);
        push(data.type, data.message || data.type);
        lastSeq = Math.max(lastSeq, Number(data.seq) || 0);
        if (['done', 'failed', 'cancelled', 'interrupted'].includes(data.type)) finish();
      } catch {
        // 心跳不是 JSON，无需渲染。
      }
    };
    source.onmessage = receive;
    for (const type of ['created', 'running', 'blueprint', 'drafting', 'gating', 'retry', 'progress', 'chapter', 'done', 'failed', 'cancelled', 'interrupted']) {
      source.addEventListener(type, receive);
    }
    source.onerror = () => {
      // 网络抖动：EventSource 会自动重连，这里只提示
      push('info', '进度连接中断，正在重连…');
    };
  }
}

// 章节工作台：正文编辑 + 局部 AI 改稿 + 蓝图编辑 + 版本历史

export { renderJobs, openJob, renderJob };
