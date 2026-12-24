// 账号视图（从 app.js 拆出）
import { state } from '../store.js';
import { api } from '../apiClient.js';
import { esc, fmtTime } from '../lib/format.js';
import { rerender } from '../bus.js';

async function renderAccount(main) {
  if (state.user?.role !== 'admin') return renderSelfAccount(main);
  const [{ users }] = await Promise.all([api('/api/admin/users')]);
  main.innerHTML = `
    <div class="page-head">
      <div><h2>账号</h2><p>每个账号独立数据库与作品目录，互相不可见；模型由各账号自己配置。</p></div>
      <button class="btn primary" id="new-user">新建账号</button>
    </div>
    <div id="model-panel"></div>
    <div class="card" style="margin-bottom:16px">
      <strong>我的密码</strong>
      <div class="muted" style="margin-top:6px">改密后当前会话会失效，需要用新密码重新登录。</div>
      <div class="row" style="margin-top:12px">
        <label class="field"><span>当前密码</span><input type="password" id="pw-current" autocomplete="current-password" /></label>
        <label class="field"><span>新密码（至少 8 位）</span><input type="password" id="pw-next" autocomplete="new-password" /></label>
        <button class="btn" id="pw-save">修改密码</button>
      </div>
      <div id="pw-msg" class="muted" style="margin-top:8px"></div>
    </div>
    <div class="card">
      <table>
        <thead><tr><th>用户名</th><th>角色</th><th>状态</th><th>创建时间</th><th></th></tr></thead>
        <tbody>${users
          .map(
            (user) => `<tr>
              <td>${esc(user.username)}</td>
              <td>${user.role === 'admin' ? '管理员' : '使用者'}</td>
              <td>${user.disabled ? '<span class="tag danger">已停用</span>' : '<span class="tag ok">正常</span>'}</td>
              <td class="mono">${fmtTime(user.createdAt)}</td>
              <td class="num">
                <button class="btn small" data-reset="${esc(user.id)}">重置密码</button>
                <button class="btn small ${user.disabled ? '' : 'danger'}" data-toggle="${esc(user.id)}" data-disabled="${user.disabled ? '0' : '1'}">
                  ${user.disabled ? '启用' : '停用'}
                </button>
              </td>
            </tr>`
          )
          .join('')}
        </tbody>
      </table>
      <div class="muted" style="margin-top:12px">默认模型：<span class="mono">（由各账号自行配置）</span></div>
    </div>`;

  await renderModelPanel(document.getElementById('model-panel'));

  const openUser = () => showNewUserDialog();
  document.getElementById('new-user').addEventListener('click', openUser);
  document.getElementById('pw-save').addEventListener('click', async () => {
    const current = document.getElementById('pw-current').value;
    const next = document.getElementById('pw-next').value;
    const msg = document.getElementById('pw-msg');
    msg.className = 'muted';
    msg.textContent = '';
    if (next.length < 8) {
      msg.className = 'error';
      msg.textContent = '新密码至少 8 位';
      return;
    }
    try {
      await api('/api/auth/password', { method: 'POST', body: { current, next } });
      msg.textContent = '密码已修改，请用新密码重新登录…';
      setTimeout(async () => {
        await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
        state.user = null;
        state.csrf = '';
        renderLogin('密码已修改，请重新登录');
      }, 1200);
    } catch (error) {
      msg.className = 'error';
      msg.textContent = error.message;
    }
  });
  main.querySelectorAll('[data-reset]').forEach((button) => {
    button.addEventListener('click', async () => {
      const password = prompt('新的密码（至少 8 位）：');
      if (!password) return;
      await api(`/api/admin/users/${encodeURIComponent(button.dataset.reset)}/password`, {
        method: 'POST',
        body: { password },
      })
        .then(() => alert('已重置，该账号所有会话已失效'))
        .catch((error) => alert(error.message));
    });
  });
  main.querySelectorAll('[data-toggle]').forEach((button) => {
    button.addEventListener('click', async () => {
      await api(`/api/admin/users/${encodeURIComponent(button.dataset.toggle)}/disable`, {
        method: 'POST',
        body: { disabled: button.dataset.disabled === '1' },
      })
        .then(() => rerender())
        .catch((error) => alert(error.message));
    });
  });
}

/** 我的模型：用户自配端点 / 模型 / Key，不依赖服务器内置 API。 */
async function renderModelPanel(box) {
  if (!box) return;
  let data;
  try {
    data = await api('/api/models');
  } catch (error) {
    box.innerHTML = `<div class="card"><div class="error">${esc(error.message)}</div></div>`;
    return;
  }
  const active = (data.providers ?? []).find((p) => p.isActive === 1);

  box.innerHTML = `
    <div class="card" style="margin-bottom:16px">
      <div class="row" style="justify-content:space-between;align-items:center">
        <div>
          <strong>我的模型</strong>
          <div class="muted" style="margin-top:4px">
            填写你自己的 API 端点与 Key。Key 只保存在你的账号库，其他账号看不到。
          </div>
        </div>
        ${active ? `<button class="btn small" id="mp-toggle">修改配置</button>` : ''}
      </div>
      ${
        active
          ? `<div style="margin-top:12px;line-height:1.9;font-size:13px">
               <div>协议：<span class="mono">${esc(active.kind)}</span></div>
               <div>端点：<span class="mono">${esc(active.baseUrl || '（默认）')}</span></div>
               <div>模型：<span class="mono">${esc(active.model)}</span></div>
               <div>Key：<span class="mono">${esc(active.apiKeyMasked)}</span></div>
               ${
                 active.roleModels && Object.keys(active.roleModels).length
                   ? `<div>角色覆盖：<span class="mono">${esc(Object.entries(active.roleModels).map(([role, model]) => `${role}=${model}`).join('，'))}</span></div>`
                   : ''
               }
             </div>`
          : `<div class="notice" style="margin-top:12px">
               还没有配置模型，无法生成与对话。请先在下方填入你的 API 端点与 Key。
             </div>`
      }
      <div id="mp-form" style="margin-top:${active ? '0' : '12px'};display:${active ? 'none' : 'block'}">
        <label class="field"><span>协议</span>
          <select name="kind">
            <option value="compatible">OpenAI 兼容（多数中转/本地网关）</option>
            <option value="openai">OpenAI 官方</option>
            <option value="anthropic">Anthropic Claude</option>
            <option value="gemini">Google Gemini</option>
          </select>
        </label>
        <label class="field"><span>API 端点</span><input name="baseUrl" placeholder="例如 https://api.example.com/v1" /></label>
        <label class="field"><span>模型名</span><input name="model" placeholder="例如 deepseek-chat" /></label>
        <label class="field"><span>API Key</span><input name="apiKey" type="password" placeholder="sk-..." autocomplete="off" /></label>
        <div class="row" style="margin-top:8px">
          <label class="field" style="flex:1"><span>上下文窗口（可选）</span><input name="contextWindow" type="number" placeholder="64000" /></label>
          <label class="field" style="flex:1"><span>输出上限（可选）</span><input name="maxOutputTokens" type="number" placeholder="16384" /></label>
        </div>
        <details style="margin-top:10px">
          <summary class="muted" style="font-size:12.5px;cursor:pointer">按角色覆盖模型（可选，留空则跟随主模型）</summary>
          <div class="row" style="flex-wrap:wrap;gap:8px;margin-top:8px">
            ${[['planner', '规划者'], ['writer', '写手'], ['critic', '校验者'], ['polisher', '润色者'], ['statekeeper', '状态回写者'], ['assistant', '助手']]
              .map(([role, label]) => `<label class="field" style="flex:1 1 45%;margin:0"><span>${label}</span><input name="role_${role}" value="${esc(active?.roleModels?.[role] ?? '')}" placeholder="跟随主模型" /></label>`)
              .join('')}
          </div>
        </details>
        <div class="row" style="margin-top:12px;justify-content:flex-end">
          <button class="btn" id="mp-test">测试连通性</button>
          <button class="btn primary" id="mp-save">保存</button>
        </div>
        <div id="mp-msg" class="muted" style="margin-top:8px"></div>
      </div>
    </div>`;

  const form = box.querySelector('#mp-form');
  const msg = box.querySelector('#mp-msg');
  const get = (name) => box.querySelector(`[name="${name}"]`).value.trim();
  const toggle = box.querySelector('#mp-toggle');
  if (toggle) toggle.addEventListener('click', () => {
    form.style.display = form.style.display === 'none' ? 'block' : 'none';
  });

  box.querySelector('#mp-test').addEventListener('click', async () => {
    msg.className = 'muted';
    msg.textContent = '测试中…';
    try {
      const result = await api('/api/models/test', {
        method: 'POST',
        body: {
          kind: get('kind'), baseUrl: get('baseUrl'), model: get('model'),
          apiKey: get('apiKey') || undefined,
        },
      });
      msg.className = result.ok ? 'muted' : 'error';
      msg.textContent = result.ok ? `✓ 连通（${result.latencyMs}ms）` : `✕ ${result.message}`;
    } catch (error) {
      msg.className = 'error';
      msg.textContent = error.message;
    }
  });

  box.querySelector('#mp-save').addEventListener('click', async () => {
    msg.className = 'muted';
    msg.textContent = '';
    try {
      await api('/api/models', {
        method: 'POST',
        body: {
          name: get('model') || '自定义',
          kind: get('kind'),
          baseUrl: get('baseUrl') || undefined,
          model: get('model'),
          apiKey: get('apiKey'),
          contextWindow: Number(get('contextWindow')) || undefined,
          maxOutputTokens: Number(get('maxOutputTokens')) || undefined,
          roleModels: Object.fromEntries(
            ['planner', 'writer', 'critic', 'polisher', 'statekeeper', 'assistant']
              .map((role) => [role, get(`role_${role}`)])
              .filter(([, value]) => value)
          ),
        },
      });
      await renderModelPanel(box);
    } catch (error) {
      msg.className = 'error';
      msg.textContent = error.message;
    }
  });
}

async function renderSelfAccount(main) {
  main.innerHTML = `
    <div class="page-head">
      <div><h2>账号</h2><p>当前登录：${esc(state.user?.username ?? '')}</p></div>
    </div>
    <div id="model-panel"></div>
    <div class="card" style="margin-bottom:16px">
      <strong>修改密码</strong>
      <div class="muted" style="margin-top:6px">改密后需要用新密码重新登录。</div>
      <div class="row" style="margin-top:12px">
        <label class="field"><span>当前密码</span><input type="password" id="pw-current" autocomplete="current-password" /></label>
        <label class="field"><span>新密码（至少 8 位）</span><input type="password" id="pw-next" autocomplete="new-password" /></label>
        <button class="btn" id="pw-save">修改密码</button>
      </div>
      <div id="pw-msg" class="muted" style="margin-top:8px"></div>
    </div>`;
  await renderModelPanel(document.getElementById('model-panel'));
  document.getElementById('pw-save').addEventListener('click', async () => {
    const current = document.getElementById('pw-current').value;
    const next = document.getElementById('pw-next').value;
    const msg = document.getElementById('pw-msg');
    msg.className = 'muted';
    msg.textContent = '';
    if (next.length < 8) {
      msg.className = 'error';
      msg.textContent = '新密码至少 8 位';
      return;
    }
    try {
      await api('/api/auth/password', { method: 'POST', body: { current, next } });
      msg.textContent = '密码已修改，请用新密码重新登录…';
      setTimeout(async () => {
        await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
        state.user = null;
        state.csrf = '';
        renderLogin('密码已修改，请重新登录');
      }, 1200);
    } catch (error) {
      msg.className = 'error';
      msg.textContent = error.message;
    }
  });
}

function showNewUserDialog() {
  const dialog = document.createElement('dialog');
  dialog.innerHTML = `
    <h3>新建账号</h3>
    <label class="field"><span>用户名（3–32 位，字母数字下划线连字符）</span><input name="username" autofocus /></label>
    <label class="field"><span>初始密码（至少 8 位）</span><input name="password" type="password" /></label>
    <div id="dialog-error" class="error hidden"></div>
    <div class="actions">
      <button class="btn" id="cancel">取消</button>
      <button class="btn primary" id="create">创建</button>
    </div>`;
  document.body.appendChild(dialog);
  dialog.showModal();
  const close = () => {
    dialog.close();
    dialog.remove();
  };
  dialog.querySelector('#cancel').addEventListener('click', close);
  dialog.querySelector('#create').addEventListener('click', async () => {
    const errorBox = dialog.querySelector('#dialog-error');
    try {
      await api('/api/auth/register', {
        method: 'POST',
        body: {
          username: dialog.querySelector('[name="username"]').value.trim(),
          password: dialog.querySelector('[name="password"]').value,
        },
      });
      close();
      rerender();
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.classList.remove('hidden');
    }
  });
}

// ---------------- 启动 ----------------


export { renderAccount };
