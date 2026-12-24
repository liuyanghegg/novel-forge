// 小说工坊 · 写作控制台
// 纯原生 ES module，无构建步骤：直接由服务端静态托管。
// 状态最小化：只用内存状态 + location.hash 路由，刷新即重新拉数据。

import { esc, fmtTime, fmtNum, statusTag } from './lib/format.js';
import { toast } from './lib/toast.js';
import { state } from './store.js';
import { api, csrfToken } from './apiClient.js';
import { bindRender, bindBoot } from './bus.js';
import { renderFeedback } from './views/feedback.js';
import { renderAccount } from './views/account.js';
import { renderJobs, openJob, renderJob } from './views/jobs.js';
import { renderWorks, openWork, showNewWorkDialog } from './views/works.js';
import { renderShell, renderLogin, renderRegister, NAV } from './shell.js';
import { renderWork, openChapterWorkspace } from './views/workspace.js';
import { closeStream } from './stream.js';

const root = document.getElementById('root');

// ---------------- 基础工具 ----------------



// ---------------- 路由 ----------------

bindRender(render);
bindBoot(boot);

async function render() {
  renderShell();
  const main = document.getElementById('main');
  try {
    if (state.view === 'jobs') await renderJobs(main);
    else if (state.view === 'feedback') await renderFeedback(main);
    else if (state.view === 'account') await renderAccount(main);
    else if (state.view === 'work') await renderWork(main);
    else if (state.view === 'job') await renderJob(main);
    else await renderWorks(main);
  } catch (error) {
    main.innerHTML = `<div class="card"><div class="error">${esc(error.message)}</div></div>`;
  }
}

// ---------------- 作品列表 ----------------

function nearestReadButton(event) {
  return event.target.closest('[data-read]');
}

document.addEventListener('click', async (event) => {
  const button = nearestReadButton(event);
  if (!button) return;
  event.preventDefault();
  await openChapterWorkspace(button);
});

// 按阶段确认：点击「继续」放行暂停中的作业
document.addEventListener('click', async (event) => {
  const btn = event.target.closest('[data-resume]');
  if (!btn) return;
  event.preventDefault();
  btn.disabled = true;
  try {
    await api(`/api/jobs/${encodeURIComponent(btn.dataset.resume)}/resume`, { method: 'POST', body: {} });
    toast('已确认，继续生成', 'ok');
    render();
  } catch (error) {
    alert('继续失败：' + (error.message || error));
    btn.disabled = false;
  }
});

async function boot() {
  const { user } = await api('/api/auth/me');
  state.user = user;
  if (!user) {
    renderLogin('');
    return;
  }
  const hash = location.hash.replace(/^#\/?/, '');
  if (hash.startsWith('job/')) {
    state.view = 'job';
    state.jobId = hash.slice(4);
  } else if (hash === 'jobs') state.view = 'jobs';
  else if (hash === 'feedback') state.view = 'feedback';
  else if (hash === 'account') state.view = 'account';
  else state.view = 'works';
  await render();
}

window.addEventListener('hashchange', () => {
  const hash = location.hash.replace(/^#\/?/, '');
  if (hash.startsWith('job/')) {
    state.view = 'job';
    state.jobId = hash.slice(4);
    render();
  } else if (hash === 'jobs' || hash === 'feedback' || hash === 'account' || hash === 'works') {
    state.view = hash;
    render();
  }
});

// 全局点击：作品卡片/作业链接统一走 hash 路由
document.addEventListener('click', (event) => {
  const link = event.target.closest('a[href^="#/"]');
  if (!link) return;
  event.preventDefault();
  location.hash = link.getAttribute('href');
});

boot().catch((error) => {
  root.innerHTML = `<div class="login-wrap"><div class="login-card"><h1>无法连接</h1><p class="hint">${esc(error.message)}</p></div></div>`;
});
// 逐行 diff（LCS）：红=删除，绿=新增，用于审稿意见改写的候选对比。
async function openCommandPalette() {
  let works = state.works;
  if (!works) {
    try { works = (await api('/api/works')).works; state.works = works; } catch { works = []; }
  }
  const items = [
    ...NAV.map(([key, label]) => ({ label: '前往 · ' + label, run: () => { state.view = key; location.hash = '#/' + key; render(); } })),
    { label: '新建作品', run: () => showNewWorkDialog() },
    ...(works || []).map((w) => ({ label: '打开作品 · ' + w.name, run: () => openWork(w.id) })),
  ];
  const dialog = document.createElement('dialog');
  dialog.className = 'cmdk';
  dialog.innerHTML = '<input id="cmdk-input" placeholder="命令或搜索作品…（Enter 执行，Esc 关闭）" autocomplete="off" /><div class="cmdk-list" id="cmdk-list"></div>';
  document.body.appendChild(dialog);
  dialog.showModal();
  const input = dialog.querySelector('#cmdk-input');
  const list = dialog.querySelector('#cmdk-list');
  let filtered = items;
  const paint = () => {
    list.innerHTML = filtered.map((it, i) => `<button class="cmdk-item${i === 0 ? ' active' : ''}" data-i="${items.indexOf(it)}">${esc(it.label)}</button>`).join('') || '<div class="muted" style="padding:10px">无匹配</div>';
  };
  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    filtered = items.filter((it) => it.label.toLowerCase().includes(q));
    paint();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      const btn = list.querySelector('.cmdk-item');
      if (btn) btn.click();
    }
  });
  list.addEventListener('click', (event) => {
    const btn = event.target.closest('.cmdk-item');
    if (!btn) return;
    const it = items[Number(btn.dataset.i)];
    dialog.close();
    dialog.remove();
    it?.run();
  });
  dialog.addEventListener('click', (event) => { if (event.target === dialog) { dialog.close(); dialog.remove(); } });
  paint();
  input.focus();
}

document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && (event.key === 'k' || event.key === 'K')) {
    if (!state.user) return;
    event.preventDefault();
    void openCommandPalette();
  }
});
