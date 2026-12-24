// 外壳与登录/注册（从 app.js 拆出）
import { state } from './store.js';
import { api } from './apiClient.js';
import { esc } from './lib/format.js';
import { rerender, bootApp } from './bus.js';
import { closeStream } from './stream.js';

function renderLogin(message) {
  closeStream();
  root.innerHTML = `
    <div class="login-wrap">
      <form class="login-card" id="login-form">
        <h1>小说工坊</h1>
        <p class="hint">写下你的故事。注册后即可新建作品、生成章节、随时阅读与导出。</p>
        <label class="field"><span>用户名</span>
          <input name="username" autocomplete="username" required autofocus />
        </label>
        <label class="field"><span>密码</span>
          <input name="password" type="password" autocomplete="current-password" required />
        </label>
        <button class="btn primary block" type="submit">登录</button>
        <div id="login-error" class="error hidden"></div>
        ${message ? `<div class="notice">${esc(message)}</div>` : ''}
        <p class="hint" style="margin-top:18px;text-align:center">
          还没有账号？<a href="#" id="to-register">立即注册</a>
        </p>
      </form>
    </div>`;
  const form = document.getElementById('login-form');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const errorBox = document.getElementById('login-error');
    errorBox.classList.add('hidden');
    const data = new FormData(form);
    try {
      const payload = await api('/api/auth/login', {
        method: 'POST',
        body: { username: data.get('username'), password: data.get('password') },
      });
      state.csrf = payload.csrf || '';
      await bootApp();
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.classList.remove('hidden');
    }
  });
  document.getElementById('to-register').addEventListener('click', (event) => {
    event.preventDefault();
    renderRegister();
  });
}


function renderRegister(message) {
  closeStream();
  root.innerHTML = `
    <div class="login-wrap">
      <form class="login-card" id="register-form">
        <h1>创建账号</h1>
        <p class="hint">注册后就能开始写你的第一本书。</p>
        <label class="field"><span>用户名</span>
          <input name="username" autocomplete="username" required autofocus placeholder="3–32 位字母、数字、下划线" />
        </label>
        <label class="field"><span>密码</span>
          <input name="password" type="password" autocomplete="new-password" required placeholder="至少 8 位" />
        </label>
        <label class="field"><span>确认密码</span>
          <input name="confirm" type="password" autocomplete="new-password" required />
        </label>
        <button class="btn primary block" type="submit">注册并开始</button>
        <div id="register-error" class="error hidden"></div>
        ${message ? `<div class="notice">${esc(message)}</div>` : ''}
        <p class="hint" style="margin-top:18px;text-align:center">
          已有账号？<a href="#" id="to-login">返回登录</a>
        </p>
      </form>
    </div>`;
  document.getElementById('to-login').addEventListener('click', (event) => {
    event.preventDefault();
    renderLogin('');
  });
  const form = document.getElementById('register-form');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const errorBox = document.getElementById('register-error');
    errorBox.classList.add('hidden');
    const data = new FormData(form);
    const username = String(data.get('username')).trim();
    const password = String(data.get('password'));
    if (password !== String(data.get('confirm'))) {
      errorBox.textContent = '两次输入的密码不一致';
      errorBox.classList.remove('hidden');
      return;
    }
    try {
      await api('/api/auth/register', { method: 'POST', body: { username, password } });
      const payload = await api('/api/auth/login', { method: 'POST', body: { username, password } });
      state.csrf = payload.csrf || '';
      await bootApp();
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.classList.remove('hidden');
    }
  });
}

// ---------------- 外壳 ----------------


const NAV = [
  ['works', '作品'],
  ['jobs', '作业'],
  ['feedback', '反馈'],
  ['account', '账号'],
];

const NAV_ICONS = {
  works: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 5h6a2 2 0 0 1 2 2v12a2 2 0 0 0-2-2H4z"/><path d="M20 5h-6a2 2 0 0 0-2 2v12a2 2 0 0 1 2-2h6z"/></svg>',
  jobs: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M8 6h12M8 12h12M8 18h12"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/></svg>',
  feedback: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 5h16v11H9l-5 4z"/></svg>',
  account: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="8" r="4"/><path d="M4 20a8 8 0 0 1 16 0"/></svg>',
};


function renderShell() {
  const isAdmin = state.user?.role === 'admin';
  root.innerHTML = `
    <div class="app-shell">
      <aside class="rail">
        <div class="rail-brand" title="小说工坊">工</div>
        ${NAV
          .map(
            ([key, label]) =>
              `<button data-view="${key}" class="${state.view === key || (state.view === 'work' && key === 'works') ? 'active' : ''}" title="${label}" aria-label="${label}">${NAV_ICONS[key] || ''}<span class="rail-label">${label}</span></button>`
          )
          .join('')}
        <div class="rail-spacer"></div>
        <button id="logout" title="退出登录" aria-label="退出登录"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M15 4h4v16h-4"/><path d="M10 12H3m0 0l3-3m-3 3l3 3"/></svg></button>
      </aside>
      <div class="app-body">
        <header class="topbar">
          <div class="tb-title">小说工坊<small>写作控制台</small></div>
          <div class="tb-right">
            <span class="saved-dot">已保存</span>
            <span>${esc(state.user?.username ?? '')} · ${isAdmin ? '管理员' : '使用者'}</span>
          </div>
        </header>
        <main class="main" id="main"></main>
        <footer class="statusbar">
          <span>本地优先 · 数据仅存本机</span>
          <span class="sb-right"><span class="sb-dot"></span>模型连接正常</span>
        </footer>
      </div>
    </div>`;

  document.querySelector('.rail').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-view]');
    if (!button) return;
    state.view = button.dataset.view;
    state.workTab = null;
    location.hash = `#/${state.view}`;
    rerender();
  });

  document.getElementById('logout').addEventListener('click', async (event) => {
    event.preventDefault();
    await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    state.user = null;
    state.csrf = '';
    renderLogin('已退出登录');
  });
}

window.addEventListener('nf:unauthorized', () => { state.user = null; renderLogin('会话已失效，请重新登录'); });


export { renderShell, renderLogin, renderRegister, NAV };
