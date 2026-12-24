// 反馈视图（从 app.js 拆出）
import { state } from '../store.js';
import { api } from '../apiClient.js';
import { esc, fmtTime } from '../lib/format.js';
import { rerender } from '../bus.js';

// ---------------- 反馈 ----------------

const FB_CATEGORY = {
  bug: '功能缺陷',
  ux: '体验问题',
  content: '内容质量',
  feature: '功能建议',
  other: '其他',
};
const FB_STATUS_TEXT = {
  open: ['warn', '待处理'],
  triaged: ['warn', '已判定'],
  accepted: ['run', '已采纳'],
  fixed: ['ok', '已修复'],
  rejected: ['danger', '未采纳'],
  duplicate: ['danger', '重复'],
};
const FB_SEVERITY_TEXT = {
  low: '低',
  medium: '中',
  high: '高',
  critical: '紧急',
};

function fbStatusTag(status) {
  const [cls, label] = FB_STATUS_TEXT[status] ?? ['', status];
  return `<span class="tag ${cls}">${esc(label)}</span>`;
}

function renderFeedback(main) {
  const isAdmin = state.user?.role === 'admin';
  const mineOnly = state.feedbackMine ?? false;
  main.innerHTML = `
    <div class="page-head">
      <div>
        <h2>反馈</h2>
        <p>所有用户的反馈都公开在这里，提交前可以先看看有没有相同反馈。系统会定时巡检，可采纳的会进入修复流程，并在回复里告诉你结果。</p>
      </div>
      <div class="row">
        <button class="btn" id="fb-refresh">刷新</button>
        <button class="btn primary" id="fb-new">写反馈</button>
      </div>
    </div>
    <div class="stack">
      <div class="tabs" id="fb-tabs">
        <button data-mine="0" class="${mineOnly ? '' : 'active'}">${isAdmin ? '全部用户' : '公共反馈'}</button>
        <button data-mine="1" class="${mineOnly ? 'active' : ''}">我的反馈</button>
        ${isAdmin ? `<button data-queue="repair" class="">修复队列</button>` : ''}
        ${isAdmin ? `<button data-queue="review" class="">待复核</button>` : ''}
        ${isAdmin ? `<button data-patrol="1" class="">立即巡检</button>` : ''}
      </div>
      <div class="card"><div id="fb-list" class="muted">加载中…</div></div>
    </div>`;

  document.getElementById('fb-new').addEventListener('click', () => showFeedbackDialog());
  document.getElementById('fb-refresh').addEventListener('click', () => rerender());
  document.getElementById('fb-tabs').addEventListener('click', async (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.queue) {
      state.feedbackQueue = state.feedbackQueue === button.dataset.queue ? null : button.dataset.queue;
      rerender();
      return;
    }
    if (button.dataset.patrol) {
      button.disabled = true;
      button.textContent = '巡检中…';
      try {
        const { result } = await api('/api/admin/patrol', {
          method: 'POST',
          body: { limit: 10, useModel: true },
        });
        alert(
          `巡检完成：扫描 ${result.scanned} 条，采纳 ${result.accepted}，驳回 ${result.rejected}，待复核 ${result.triaged}，重复 ${result.duplicates}\n` +
            `模型调用 ${result.metrics.calls} 次（批量 ${result.metrics.batchCalls} + 补判 ${result.metrics.singleCalls}），` +
            `逐条需 ${result.metrics.callsIfSequential} 次，省 ${result.metrics.callsSaved} 次\n` +
            `tokens：输入 ${result.metrics.inputTokens} / 输出 ${result.metrics.outputTokens}` +
            (result.metrics.batchFailures > 0 ? `\n批量失败 ${result.metrics.batchFailures} 批，已降级逐条` : '') +
            (result.metrics.singleFailures > 0 ? `\n补判失败 ${result.metrics.singleFailures} 条，已入人工队列` : '')
        );
        rerender();
      } catch (error) {
        alert(error.message);
        button.disabled = false;
        button.textContent = '立即巡检';
      }
      return;
    }
    state.feedbackMine = button.dataset.mine === '1';
    rerender();
  });

  if (state.feedbackQueue) void loadQueue(state.feedbackQueue);
  else void loadFeedbackList(!mineOnly);
}

async function loadFeedbackList(allUsers) {
  const list = document.getElementById('fb-list');
  if (!list) return;
  try {
    const query = allUsers ? '' : '?mine=1';
    const { feedback, stats } = await api(`/api/feedback${query}`);
    const statsLine = stats
      ? `<div class="muted" style="margin-bottom:12px">共 ${stats.total} 条 · 待处理 ${stats.open} · 已采纳 ${stats.accepted} · 已修复 ${stats.fixed} · 未采纳 ${stats.rejected}</div>`
      : '';
    if (feedback.length === 0) {
      list.className = 'muted';
      list.innerHTML = `${statsLine}<div class="empty">还没有反馈。点右上角「写反馈」提交第一条。</div>`;
      return;
    }
    list.className = '';
    list.innerHTML = `${statsLine}<table>
      <thead><tr><th>时间</th><th>分类</th><th>标题</th><th>状态</th><th>严重度</th><th></th></tr></thead>
      <tbody>${feedback
        .map(
          (item) => `<tr>
            <td class="mono">${fmtTime(item.createdAt)}</td>
            <td>${esc(FB_CATEGORY[item.category] ?? item.category)}</td>
            <td>${esc(item.title)}${allUsers ? `<div class="muted">${esc(item.username)}</div>` : ''}</td>
            <td>${fbStatusTag(item.status)}</td>
            <td>${item.severity ? esc(FB_SEVERITY_TEXT[item.severity] ?? item.severity) : '—'}</td>
            <td class="num"><button class="btn small" data-fb="${esc(item.id)}">详情</button></td>
          </tr>`
        )
        .join('')}</tbody></table>`;
    list.addEventListener('click', (event) => {
      const button = event.target.closest('[data-fb]');
      if (button) showFeedbackDetail(button.dataset.fb);
    });
  } catch (error) {
    list.className = '';
    list.innerHTML = `<div class="error">${esc(error.message)}</div>`;
  }
}

/** 修复队列 / 待复核队列 */
async function loadQueue(kind) {
  const list = document.getElementById('fb-list');
  if (!list) return;
  try {
    const { repair, review } = await api('/api/feedback/queues');
    const items = kind === 'repair' ? repair : review;
    const title = kind === 'repair' ? '修复队列' : '待人工复核';
    const hint =
      kind === 'repair'
        ? '已确认可采纳、等待修复的反馈，按严重度排序。修完在详情里点「标记已修复」。'
        : '模型判不了或标了需人工复核的反馈。处理后用户会收到回复。';
    if (items.length === 0) {
      list.className = 'muted';
      list.innerHTML = `<div class="empty">${title}为空。</div>`;
      return;
    }
    list.className = '';
    list.innerHTML = `
      <div class="muted" style="margin-bottom:12px">${hint}</div>
      <table>
        <thead><tr>
          <th>时间</th><th>分类</th><th>标题</th>
          <th>${kind === 'repair' ? '严重度' : '判定理由'}</th>
          <th>${kind === 'repair' ? '已等' : ''}</th><th></th>
        </tr></thead>
        <tbody>${items
          .map(
            (item) => `<tr>
              <td class="mono">${fmtTime(item.createdAt)}</td>
              <td>${esc(FB_CATEGORY[item.category] ?? item.category)}</td>
              <td>${esc(item.title)}<div class="muted">${esc(item.username)}</div></td>
              <td>${
                kind === 'repair'
                  ? esc(FB_SEVERITY_TEXT[item.severity] ?? item.severity ?? '—')
                  : esc(item.verdict?.reason ?? '—')
              }</td>
              <td class="num">${kind === 'repair' ? `${item.waitingHours}h` : ''}</td>
              <td class="num">
                <button class="btn small" data-fb="${esc(item.id)}">详情</button>
                ${kind === 'review' ? `<button class="btn small primary" data-review="${esc(item.id)}">复核</button>` : ''}
              </td>
            </tr>`
          )
          .join('')}</tbody></table>`;
    list.addEventListener('click', (event) => {
      const detail = event.target.closest('[data-fb]');
      if (detail) {
        showFeedbackDetail(detail.dataset.fb);
        return;
      }
      const review = event.target.closest('[data-review]');
      if (review) showReviewDialog(review.dataset.review);
    });
  } catch (error) {
    list.className = '';
    list.innerHTML = `<div class="error">${esc(error.message)}</div>`;
  }
}

/** 人工复核：接受 / 驳回 + 回复 */
function showReviewDialog(id) {
  const dialog = document.createElement('dialog');
  dialog.style.width = 'min(560px, 94vw)';
  dialog.innerHTML = `
    <h3>人工复核</h3>
    <div class="muted" style="margin-bottom:12px">模型判不了或标了需人工确认。你的决定会直接回复给用户。</div>
    <label class="field"><span>决定</span>
      <select name="decision">
        <option value="accepted">接受（进入修复队列）</option>
        <option value="rejected">驳回（说明理由）</option>
      </select>
    </label>
    <label class="field"><span>严重度（接受时有效）</span>
      <select name="severity">
        <option value="low">低</option>
        <option value="medium" selected>中</option>
        <option value="high">高</option>
        <option value="critical">紧急</option>
      </select>
    </label>
    <label class="field"><span>回复给用户（必填）</span>
      <textarea name="reply" rows="4" placeholder="接受：说明会怎么修；驳回：说明为什么，以及需要补什么。"></textarea>
    </label>
    <div id="rv-error" class="error hidden"></div>
    <div class="actions">
      <button class="btn" id="rv-cancel">取消</button>
      <button class="btn primary" id="rv-save">提交复核</button>
    </div>`;
  document.body.appendChild(dialog);
  dialog.showModal();
  const close = () => {
    dialog.close();
    dialog.remove();
  };
  dialog.querySelector('#rv-cancel').addEventListener('click', close);
  dialog.querySelector('#rv-save').addEventListener('click', async () => {
    const errorBox = dialog.querySelector('#rv-error');
    errorBox.classList.add('hidden');
    const value = (name) => dialog.querySelector(`[name="${name}"]`).value.trim();
    if (!value('reply')) {
      errorBox.textContent = '回复不能为空';
      errorBox.classList.remove('hidden');
      return;
    }
    try {
      await api(`/api/feedback/${encodeURIComponent(id)}/review`, {
        method: 'POST',
        body: { decision: value('decision'), severity: value('severity'), reply: value('reply') },
      });
      close();
      rerender();
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.classList.remove('hidden');
    }
  });
}

function showFeedbackDialog() {
  const isAdmin = state.user?.role === 'admin';
  const dialog = document.createElement('dialog');
  dialog.style.width = 'min(560px, 94vw)';
  dialog.innerHTML = `
    <h3>写反馈</h3>
    <label class="field"><span>分类</span>
      <select name="category">
        ${Object.entries(FB_CATEGORY)
          .map(([value, label]) => `<option value="${value}">${label}</option>`)
          .join('')}
      </select>
    </label>
    <label class="field"><span>一句话标题（4–120 字）</span>
      <input name="title" placeholder="例如：手机上阅读弹窗超出屏幕" />
    </label>
    <label class="field"><span>详细描述（至少 10 字）</span>
      <textarea name="body" rows="5" placeholder="在哪个页面、点了什么、期望什么、实际什么。有报错截图更好。"></textarea>
    </label>
    <div class="row">
      <label class="field"><span>页面（可选）</span><input name="page" placeholder="作品页 / 阅读弹窗 …" /></label>
      <label class="field"><span>关联章节（可选）</span><input name="chapterIdx" type="number" min="1" placeholder="3" /></label>
    </div>
    <label class="field"><span>截图（可选，png/jpeg/webp/gif，≤5MB）</span>
      <input type="file" name="screenshot" accept="image/png,image/jpeg,image/webp,image/gif" />
    </label>
    <div id="fb-error" class="error hidden"></div>
    <div class="actions">
      <button class="btn" id="fb-cancel">取消</button>
      <button class="btn primary" id="fb-submit">提交</button>
    </div>`;
  document.body.appendChild(dialog);
  dialog.showModal();
  const close = () => {
    dialog.close();
    dialog.remove();
  };
  dialog.querySelector('#fb-cancel').addEventListener('click', close);
  dialog.querySelector('#fb-submit').addEventListener('click', async () => {
    const errorBox = dialog.querySelector('#fb-error');
    errorBox.classList.add('hidden');
    const value = (name) => dialog.querySelector(`[name="${name}"]`).value.trim();
    try {
      const payload = await api('/api/feedback', {
        method: 'POST',
        body: {
          category: value('category'),
          title: value('title'),
          body: value('body'),
          page: value('page') || null,
          chapterIdx: value('chapterIdx') ? Number(value('chapterIdx')) : null,
        },
      });
      // 有截图就先提交反馈、再上传附件（失败不影响反馈本身）
      const fileInput = dialog.querySelector('[name="screenshot"]');
      const file = fileInput?.files?.[0];
      if (file) {
        try {
          const base64 = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
            reader.onerror = () => reject(new Error('读取图片失败'));
            reader.readAsDataURL(file);
          });
          if (base64) {
            await api(`/api/feedback/${encodeURIComponent(payload.feedback.id)}/attachments`, {
              method: 'POST',
              body: { filename: file.name, mime: file.type, data: base64 },
            });
          }
        } catch (error) {
          alert(`反馈已提交，但截图上传失败：${error.message}`);
        }
      }
      close();
      if (payload.duplicateOf) {
        alert('这条反馈与你之前提交的重复，已合并到原条目跟进。');
      }
      rerender();
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.classList.remove('hidden');
    }
  });
  void isAdmin;
}

async function showFeedbackDetail(id) {
  const dialog = document.createElement('dialog');
  dialog.style.width = 'min(720px, 96vw)';
  dialog.innerHTML = `<h3>反馈详情</h3><div id="fb-detail" class="muted">加载中…</div>
    <div class="actions">
      ${state.user?.role === 'admin' ? `<button class="btn primary" id="fb-fix">标记已修复</button>` : ''}
      <button class="btn" id="fb-close">关闭</button>
    </div>`;
  document.body.appendChild(dialog);
  dialog.showModal();
  dialog.querySelector('#fb-close').addEventListener('click', () => {
    dialog.close();
    dialog.remove();
  });
  dialog.querySelector('#fb-fix')?.addEventListener('click', async () => {
    const reply = prompt('给用户的修复说明（会显示在反馈里）：', '已修复，请刷新页面重试。');
    if (reply === null) return;
    try {
      await api(`/api/feedback/${encodeURIComponent(id)}/fix`, { method: 'POST', body: { reply } });
      dialog.close();
      dialog.remove();
      rerender();
    } catch (error) {
      alert(error.message);
    }
  });

  const body = dialog.querySelector('#fb-detail');
  try {
    const { feedback: item, events, attachments } = await api(`/api/feedback/${encodeURIComponent(id)}?public=1`);
    const verdict = item.verdict;
    body.className = '';
    body.innerHTML = `
      <div style="margin-bottom:12px">
        <strong>${esc(item.title)}</strong> ${fbStatusTag(item.status)}
        ${item.severity ? `<span class="tag">严重度 ${esc(FB_SEVERITY_TEXT[item.severity] ?? item.severity)}</span>` : ''}
      </div>
      <div class="muted" style="margin-bottom:10px">
        ${esc(FB_CATEGORY[item.category] ?? item.category)} · ${esc(item.username)} · ${fmtTime(item.createdAt)}
        ${item.page ? ` · 页面：${esc(item.page)}` : ''}
        ${item.chapterIdx ? ` · 第 ${item.chapterIdx} 章` : ''}
      </div>
      <div class="reader" style="max-height:22vh;padding:12px;font-size:14px">${esc(item.body)}</div>
      ${
        (attachments ?? []).length > 0
          ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
              ${attachments
                .map(
                  (att) => `<a href="/api/feedback/${encodeURIComponent(item.id)}/attachments/${encodeURIComponent(att.id)}" target="_blank" rel="noopener">
                    <img src="/api/feedback/${encodeURIComponent(item.id)}/attachments/${encodeURIComponent(att.id)}"
                      alt="${esc(att.filename)}"
                      style="height:72px;border:1px solid var(--line);border-radius:8px;object-fit:cover" />
                  </a>`
                )
                .join('')}
            </div>`
          : ''
      }
      ${
        verdict
          ? `<h4 style="margin:16px 0 8px">巡检判定</h4>
             <div class="muted" style="line-height:1.8">
               ${verdict.actionable ? '✅ 可采纳' : '❌ 不可采纳'} · ${esc(verdict.reason)}
               ${verdict.evidence.map((line) => `<div>· ${esc(line)}</div>`).join('')}
               ${verdict.suggestion ? `<div>建议：${esc(verdict.suggestion)}</div>` : ''}
             </div>`
          : ''
      }
      ${
        item.reply
          ? `<h4 style="margin:16px 0 8px">回复</h4>
             <div class="notice" style="white-space:pre-wrap">${esc(item.reply)}</div>`
          : ''
      }
      <h4 style="margin:16px 0 8px">处理轨迹</h4>
      <div class="muted" style="line-height:1.8">
        ${events
          .map(
            (event) =>
              `<div>${fmtTime(event.createdAt)} · <strong>${esc(event.actor)}</strong> ${esc(event.action)}${event.message ? `：${esc(event.message)}` : ''}</div>`
          )
          .join('')}
      </div>`;
  } catch (error) {
    body.className = '';
    body.innerHTML = `<div class="error">${esc(error.message)}</div>`;
  }
}

// ---------------- 账号（管理员） ----------------


export { renderFeedback };
