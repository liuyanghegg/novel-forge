// 书架视图（从 app.js 拆出）
import { state } from '../store.js';
import { api } from '../apiClient.js';
import { esc, fmtNum, statusTag } from '../lib/format.js';
import { toast } from '../lib/toast.js';
import { rerender } from '../bus.js';

async function renderWorks(main) {
  const [{ works }, { jobs }] = await Promise.all([api('/api/works'), api('/api/jobs?limit=50')]);
  state.works = works;
  state.jobs = jobs;

  main.innerHTML = `
    <div class="page-head">
      <div>
        <h2>作品</h2>
        <p>${works.length} 本作品 · 只有你自己能看到</p>
      </div>
      <button class="btn" id="trash">回收站</button>
      <button class="btn primary" id="new-work">新建作品</button>
    </div>
    ${works.length ? `<div class="card shelf-hero">
      <div>
        <div class="hero-kicker">继续创作</div>
        <div class="hero-title">${esc(works[0].name)}</div>
        <div class="hero-meta">${esc(works[0].genre || '未设类型')} · 目标 ${fmtNum(works[0].targetWords)} 字/章 · 共 ${works.length} 部作品</div>
      </div>
      <div class="hero-actions">
        <button class="btn primary" id="hero-continue">继续写下一章</button>
      </div>
    </div>` : ''}
    <div class="grid" id="work-grid"></div>
  `;

  const grid = document.getElementById('work-grid');
  if (works.length === 0) {
    grid.outerHTML = `<div class="card empty">还没有作品。<br />点右上角「新建作品」，填书名与目标字数，然后就能一次提交多章生成。</div>`;
  } else {
    grid.innerHTML = works
      .map((work) => {
        const related = jobs.filter((job) => job.workId === work.id);
        const running = related.find((job) => job.status === 'running' || job.status === 'queued');
        return `
          <div class="card work-card" data-work="${esc(work.id)}">
            <div class="row" style="justify-content:space-between;align-items:flex-start">
              <div class="title">${esc(work.name)}</div>
              <button class="btn small danger" data-delete-work="${esc(work.id)}" data-name="${esc(work.name)}" title="删除作品">删除</button>
            </div>
            <div class="meta">
              <span>${esc(work.genre || '未设类型')}</span>
              <span>目标 ${fmtNum(work.targetWords)} 字/章</span>
            </div>
            <div class="premise">${esc(work.premise || '暂无简介')}</div>
            <div>${running ? statusTag(running.status) : statusTag(related[0]?.status) || '<span class="tag">未开始</span>'}</div>
          </div>`;
      })
      .join('');
    grid.addEventListener('click', (event) => {
      // 删除按钮优先，且不能冒泡进作品
      const del = event.target.closest('[data-delete-work]');
      if (del) {
        event.stopPropagation();
        void deleteWork(del.dataset.deleteWork, del.dataset.name);
        return;
      }
      const card = event.target.closest('[data-work]');
      if (!card) return;
      openWork(card.dataset.work);
    });
  }

  document.getElementById('new-work').addEventListener('click', showNewWorkDialog);
  document.getElementById('trash').addEventListener('click', showTrashDialog);
  if (works.length) {
    document.getElementById('hero-continue')?.addEventListener('click', () => openWork(works[0].id));
  }
}

/** 删除作品：二次确认，需手输书名防误删。 */

async function deleteWork(workId, name) {
  const dialog = document.createElement('dialog');
  dialog.innerHTML = `
    <h3>删除作品</h3>
    <p class="muted" style="margin:10px 0;line-height:1.8">
      将把《${esc(name)}》移入回收站，可在「回收站」恢复或彻底删除。<br />正文库文件会保留在磁盘上。
    </p>
    <label class="field"><span>输入书名 <b>${esc(name)}</b> 确认</span><input name="confirm" autofocus placeholder="${esc(name)}" /></label>
    <div id="del-error" class="error hidden"></div>
    <div class="actions">
      <button class="btn" id="del-cancel">取消</button>
      <button class="btn danger" id="del-ok">移入回收站</button>
    </div>`;
  document.body.appendChild(dialog);
  dialog.showModal();

  const close = () => { dialog.close(); dialog.remove(); };
  dialog.querySelector('#del-cancel').addEventListener('click', close);

  dialog.querySelector('#del-ok').addEventListener('click', async () => {
    const errorBox = dialog.querySelector('#del-error');
    errorBox.classList.add('hidden');
    const typed = dialog.querySelector('[name="confirm"]').value.trim();
    if (typed !== name) {
      errorBox.textContent = '书名不一致，未删除。';
      errorBox.classList.remove('hidden');
      return;
    }
    const btn = dialog.querySelector('#del-ok');
    btn.disabled = true;
    btn.textContent = '删除中…';
    try {
      await api(`/api/works/${encodeURIComponent(workId)}`, { method: 'DELETE' });
      close();
      if (state.view === 'work' && state.workId === workId) {
        state.view = 'works';
        state.workId = null;
      }
      await rerender();
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.classList.remove('hidden');
      btn.disabled = false;
      btn.textContent = '确认删除';
    }
  });
}

/** 作品设置：章节数、字数、主角、硬规则、人称视角。 */

async function showTrashDialog() {
  let works = [];
  try {
    const r = await api('/api/works/trash');
    works = r.works || [];
  } catch (error) {
    alert('读取回收站失败：' + (error.message || error));
    return;
  }
  const dialog = document.createElement('dialog');
  dialog.style.width = 'min(680px, 94vw)';
  dialog.innerHTML = `<h3>回收站</h3>
    ${works.length
      ? `<div style="margin-top:10px">${works.map((w) => `<div class="row" style="justify-content:space-between;align-items:center;border-bottom:1px solid var(--line);padding:8px 0">
          <span>${esc(w.name)}</span>
          <span class="row" style="gap:6px"><button class="btn small" data-restore="${esc(w.id)}">恢复</button><button class="btn small danger" data-purge="${esc(w.id)}" data-name="${esc(w.name)}">彻底删除</button></span>
        </div>`).join('')}</div>`
      : '<div class="muted" style="margin-top:10px">回收站为空。</div>'}
    <div class="actions"><button class="btn" id="trash-close">关闭</button></div>`;
  document.body.appendChild(dialog);
  dialog.showModal();
  dialog.querySelector('#trash-close').addEventListener('click', () => { dialog.close(); dialog.remove(); });
  dialog.querySelectorAll('[data-restore]').forEach((btn) => btn.addEventListener('click', async () => {
    try {
      await api(`/api/works/${encodeURIComponent(btn.dataset.restore)}/restore`, { method: 'POST', body: {} });
      dialog.close(); dialog.remove();
      await showTrashDialog();
      await rerender();
    } catch (error) { alert('恢复失败：' + (error.message || error)); }
  }));
  dialog.querySelectorAll('[data-purge]').forEach((btn) => btn.addEventListener('click', async () => {
    if (!confirm(`彻底删除《${btn.dataset.name}》？此操作不可恢复。`)) return;
    try {
      await api(`/api/works/${encodeURIComponent(btn.dataset.purge)}/purge`, { method: 'DELETE', body: {} });
      dialog.close(); dialog.remove();
      await showTrashDialog();
    } catch (error) { alert('删除失败：' + (error.message || error)); }
  }));
}

function showNewWorkDialog() {
  const COUNTS = [
    ['character', '人物', 6], ['location', '地点', 4], ['faction', '势力', 3],
    ['item', '道具', 3], ['secret', '秘密', 3], ['event', '事件', 5], ['foreshadow', '伏笔', 4],
  ];
  const dialog = document.createElement('dialog');
  dialog.style.width = 'min(720px, 96vw)';
  dialog.innerHTML = `
    <h3>新建作品</h3>

    <label class="field"><span>一句话灵感（可选，填了可直接让 AI 补全）</span>
      <textarea name="inspiration" placeholder="例如：摆渡人接到一封迟到二十年的信"></textarea>
    </label>
    <div class="row" style="justify-content:flex-end;margin-bottom:12px">
      <button class="btn small" id="draft-ai">用灵感补全设定</button>
    </div>

    <div class="row">
      <label class="field" style="flex:1"><span>书名</span><input name="name" placeholder="空着可由 AI 补全" /></label>
      <label class="field" style="flex:1"><span>类型</span><input name="genre" placeholder="古风 / 玄幻 / 悬疑…" /></label>
    </div>
    <label class="field"><span>主角</span><input name="protagonist" placeholder="姓名与身份，可留空" /></label>
    <label class="field"><span>核心冲突</span><input name="premise" placeholder="想要什么、被什么拦住" /></label>

    <div class="row">
      <label class="field" style="flex:1"><span>计划章节数</span><input name="planChapters" type="number" value="60" min="1" max="2000" /></label>
      <label class="field" style="flex:1"><span>每章字数</span><input name="targetWords" type="number" value="3000" min="200" /></label>
    </div>
    <div class="muted" id="total-hint" style="margin:-6px 0 10px">预计全书约 18.0 万字</div>

    <div class="row">
      <label class="field" style="flex:1"><span>人称</span>
        <select name="narrativePerson"><option value="third">第三人称</option><option value="first">第一人称</option></select>
      </label>
      <label class="field" style="flex:1"><span>视角</span>
        <select name="narrativeVoice"><option value="limited">限制视角</option><option value="omniscient">全知视角</option></select>
      </label>
    </div>

    <label class="field"><span>世界硬规则（每行一条，可留空）</span>
      <textarea name="hardRules" placeholder="例如：重生者的记忆不会随时间衰减&#10;改历史必付代价"></textarea>
    </label>

    <div class="card" style="margin:6px 0 12px;padding:12px">
      <strong style="font-size:13px">AI 生成初始资料的数量</strong>
      <div class="muted" style="font-size:12px;margin-top:4px">建书时按这些数量生成人物、地点、世界规则等，之后可再让助手增补。</div>
      <div class="row" style="flex-wrap:wrap;gap:8px;margin-top:10px">
        ${COUNTS.map(([key, label, def]) => `
          <label class="field" style="flex:0 0 88px;margin:0">
            <span style="font-size:12px">${label}</span>
            <input name="cnt_${key}" type="number" value="${def}" min="0" max="60" style="padding:6px 8px" />
          </label>`).join('')}
      </div>
      <div class="row" style="margin-top:8px">
        <button class="btn small" id="cnt-reset" type="button">恢复默认</button>
        <button class="btn small" id="cnt-none" type="button">全部不生成</button>
      </div>
    </div>

    <label class="field"><span>参考文章（可选，至少 60 字）</span>
      <textarea name="styleSample" placeholder="粘贴一段你喜欢的文字，提取文风"></textarea>
    </label>
    <div class="row" style="justify-content:flex-end;margin-bottom:8px">
      <button class="btn small" id="style-ai">提取文风</button>
    </div>
    <div id="style-preview" class="card hidden" style="margin:0 0 12px;padding:12px">
      <div class="row" style="justify-content:space-between;align-items:baseline;gap:10px">
        <strong style="font-size:13px">文风设定（可修改，随作品保存）</strong>
        <span class="muted" style="font-size:12px">保存后注入写手/润色者提示词与章节上下文</span>
      </div>
      <label class="field" style="margin-top:8px"><span>一句话总结</span><input name="st_summary" /></label>
      <div class="row" style="flex-wrap:wrap;gap:8px">
        <label class="field" style="flex:1 1 45%;margin:0"><span>整体基调</span><input name="st_tone" /></label>
        <label class="field" style="flex:1 1 45%;margin:0"><span>句式特征</span><input name="st_sentence" /></label>
        <label class="field" style="flex:1 1 45%;margin:0"><span>对话特征</span><input name="st_dialogue" /></label>
        <label class="field" style="flex:1 1 45%;margin:0"><span>意象与描写</span><input name="st_imagery" /></label>
      </div>
      <label class="field"><span>应避免（顿号/逗号分隔，最多 3 条）</span><input name="st_taboos" /></label>
      <details style="margin-top:4px">
        <summary class="muted" style="font-size:12px;cursor:pointer">更多文风维度（词汇 / 结构 / 视角 / 对话比例 / 描写密度 / 节奏 / 修辞 / 仿写指南）</summary>
        <div class="row" style="flex-wrap:wrap;gap:8px;margin-top:8px">
          <label class="field" style="flex:1 1 45%;margin:0"><span>词汇偏好</span><input name="st_vocabulary" /></label>
          <label class="field" style="flex:1 1 45%;margin:0"><span>句式结构</span><input name="st_structure" /></label>
          <label class="field" style="flex:1 1 45%;margin:0"><span>叙事视角</span><input name="st_pov" /></label>
          <label class="field" style="flex:1 1 45%;margin:0"><span>对话比例</span><input name="st_dialogueRatio" /></label>
          <label class="field" style="flex:1 1 45%;margin:0"><span>描写密度</span><input name="st_density" /></label>
          <label class="field" style="flex:1 1 45%;margin:0"><span>节奏控制</span><input name="st_pacing" /></label>
          <label class="field" style="flex:1 1 45%;margin:0"><span>修辞特色</span><input name="st_rhetoric" /></label>
        </div>
        <label class="field" style="margin-bottom:0"><span>仿写指南</span><input name="st_guide" /></label>
      </details>
    </div>

    <label class="field"><span>模型</span><input name="model" id="model-input" placeholder="加载中…" /></label>
    <label class="row" style="align-items:center;gap:8px;margin:2px 0 6px">
      <input type="checkbox" id="start-now" style="width:auto" />
      <span>创建后立即开始生成（不用再点「写下一章」）</span>
    </label>
    <label class="field hidden" id="start-chapters-field"><span>生成章数（1-100）</span><input name="startChapters" type="number" min="1" max="100" value="3" /></label>
    <div id="dialog-error" class="error hidden"></div>
    <div class="actions">
      <button class="btn" id="cancel">取消</button>
      <button class="btn primary" id="create">创建</button>
    </div>`;
  document.body.appendChild(dialog);
  dialog.showModal();

  const get = (name) => dialog.querySelector(`[name="${name}"]`).value.trim();
  const setVal = (name, value) => {
    const el = dialog.querySelector(`[name="${name}"]`);
    if (el && value !== undefined && value !== null && value !== '') el.value = value;
  };
  const errorBox = () => dialog.querySelector('#dialog-error');
  const fail = (message) => {
    const box = errorBox();
    box.textContent = message;
    box.classList.remove('hidden');
    toast(message, 'error');
  };

  // 收集当前表单里的文风结构；全空则视为未设置
  const readStyle = () => {
    const style = {
      tone: get('st_tone'),
      sentence: get('st_sentence'),
      dialogue: get('st_dialogue'),
      imagery: get('st_imagery'),
      taboos: get('st_taboos').split(/[、,，;；]/).map((x) => x.trim()).filter(Boolean).slice(0, 3),
      summary: get('st_summary'),
      vocabulary: get('st_vocabulary'),
      structure: get('st_structure'),
      pov: get('st_pov'),
      dialogueRatio: get('st_dialogueRatio'),
      density: get('st_density'),
      pacing: get('st_pacing'),
      rhetoric: get('st_rhetoric'),
      guide: get('st_guide'),
    };
    const has = Object.values(style).some((value) => (Array.isArray(value) ? value.length > 0 : Boolean(value)));
    return has ? style : null;
  };

  // 全书字数实时提示
  const updateTotal = () => {
    const n = Number(get('planChapters')) || 0;
    const w = Number(get('targetWords')) || 0;
    const total = (n * w) / 10000;
    dialog.querySelector('#total-hint').textContent = total > 0
      ? `预计全书约 ${total.toFixed(1)} 万字`
      : '预计全书字数：未设置';
  };
  dialog.querySelector('[name="planChapters"]').addEventListener('input', updateTotal);
  dialog.querySelector('[name="targetWords"]').addEventListener('input', updateTotal);
  updateTotal();

  // 数量设置快捷操作
  dialog.querySelector('#cnt-reset').addEventListener('click', () => {
    for (const [key, , def] of COUNTS) setVal(`cnt_${key}`, def);
  });
  dialog.querySelector('#cnt-none').addEventListener('click', () => {
    for (const [key] of COUNTS) setVal(`cnt_${key}`, 0);
  });

  api('/api/models')
    .then((payload) => {
      const input = dialog.querySelector('#model-input');
      const active = (payload.providers ?? []).find((p) => p.isActive === 1);
      if (active) {
        input.value = active.model;
        input.placeholder = active.model;
      } else {
        input.value = payload.default || '';
        input.placeholder = '先在「账号 → 我的模型」配置';
      }
    })
    .catch(() => {
      dialog.querySelector('#model-input').placeholder = '先在「账号 → 我的模型」配置';
    });

  const close = () => { dialog.close(); dialog.remove(); };
  dialog.querySelector('#cancel').addEventListener('click', close);
  dialog.querySelector('#start-now').addEventListener('change', (event) => {
    dialog.querySelector('#start-chapters-field').classList.toggle('hidden', !event.target.checked);
  });

  dialog.querySelector('#draft-ai').addEventListener('click', async () => {
    errorBox().classList.add('hidden');
    const inspiration = get('inspiration');
    if (!inspiration) {
      fail('先写一句灵感，再让 AI 补全。');
      dialog.querySelector('[name="inspiration"]').focus();
      return;
    }
    const btn = dialog.querySelector('#draft-ai');
    btn.disabled = true;
    btn.textContent = '补全中…';
    const pending = toast('AI 正在补全设定，通常需要 10–30 秒…', 'busy');
    try {
      const entityCounts = {};
      for (const [key] of COUNTS) entityCounts[key] = Number(get(`cnt_${key}`)) || 0;
      const result = await api('/api/works/draft', {
        method: 'POST',
        body: { inspiration, entityCounts },
      });
      const d = result.draft;
      setVal('name', d.title);
      setVal('genre', d.genre);
      setVal('protagonist', d.protagonist);
      setVal('premise', d.premise);
      setVal('planChapters', d.planChapters);
      setVal('targetWords', d.targetWords);
      setVal('narrativePerson', d.narrativePerson);
      setVal('narrativeVoice', d.narrativeVoice);
      if (Array.isArray(d.hardRules) && d.hardRules.length) {
        dialog.querySelector('[name="hardRules"]').value = d.hardRules.join('\n');
      }
      updateTotal();
      // 暂存 AI 生成的初始资料，创建时一并落库
      if (Array.isArray(d.entities)) dialog.dataset.draftEntities = JSON.stringify(d.entities);
      pending.close();
      const count = Array.isArray(d.entities) ? d.entities.length : 0;
      toast(`已补全：《${d.title || '未命名'}》· ${d.planChapters || '?'} 章 / 每章 ${d.targetWords || '?'} 字 · ${d.hardRules?.length ?? 0} 条硬规则${count ? ` · ${count} 条初始资料` : ''}`, 'ok', 5000);
    } catch (error) {
      pending.close();
      fail(`补全失败：${error.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '用灵感补全设定';
    }
  });

  dialog.querySelector('#style-ai').addEventListener('click', async () => {
    errorBox().classList.add('hidden');
    const sample = get('styleSample');
    if (sample.length < 60) {
      fail('参考文章太短，至少 60 字。');
      return;
    }
    const btn = dialog.querySelector('#style-ai');
    btn.disabled = true;
    btn.textContent = '提取中…';
    const pending = toast('正在提取文风…', 'busy');
    try {
      const { style } = await api('/api/works/style', { method: 'POST', body: { sample } });
      pending.close();
      const preview = dialog.querySelector('#style-preview');
      preview.classList.remove('hidden');
      setVal('st_summary', style?.summary);
      setVal('st_tone', style?.tone);
      setVal('st_sentence', style?.sentence);
      setVal('st_dialogue', style?.dialogue);
      setVal('st_imagery', style?.imagery);
      if (Array.isArray(style?.taboos) && style.taboos.length) {
        dialog.querySelector('[name="st_taboos"]').value = style.taboos.join('、');
      }
      for (const name of ['st_vocabulary', 'st_structure', 'st_pov', 'st_dialogueRatio', 'st_density', 'st_pacing', 'st_rhetoric', 'st_guide']) {
        const el = dialog.querySelector(`[name="${name}"]`);
        if (el) el.value = style?.[name.replace('st_', '')] ?? '';
      }
      toast('文风已提取，可在下方修改后再创建', 'ok', 5000);
    } catch (error) {
      pending.close();
      fail(`文风提取失败：${error.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '提取文风';
    }
  });

  dialog.querySelector('#create').addEventListener('click', async () => {
    errorBox().classList.add('hidden');
    const btn = dialog.querySelector('#create');
    btn.disabled = true;
    btn.textContent = '创建中…';
    try {
      const entityCounts = {};
      for (const [key] of COUNTS) entityCounts[key] = Number(get(`cnt_${key}`)) || 0;
      const hardRules = get('hardRules').split('\n').map((x) => x.trim()).filter(Boolean);
      const payload = await api('/api/works', {
        method: 'POST',
        body: {
          name: get('name') || '未命名作品',
          genre: get('genre') || null,
          premise: get('premise') || null,
          model: get('model'),
          targetWords: Number(get('targetWords')) || 3000,
          planChapters: Number(get('planChapters')) || 60,
          protagonist: get('protagonist') || null,
          inspiration: get('inspiration') || null,
          narrativePerson: get('narrativePerson'),
          narrativeVoice: get('narrativeVoice'),
          hardRules,
          styleSample: get('styleSample') || null,
          styleJson: readStyle() ?? undefined,
          entityCounts,
          entities: (() => {
            try {
              const raw = dialog.dataset.draftEntities;
              return raw ? JSON.parse(raw) : undefined;
            } catch { return undefined; }
          })(),
        },
      });
      close();
      if (dialog.querySelector('#start-now')?.checked) {
        const chapters = Math.min(100, Math.max(1, Number(get('startChapters')) || 3));
        const job = await api('/api/jobs', {
          method: 'POST',
          body: { workId: payload.work.id, chapters, planFirst: true },
        });
        toast(`已创建《${payload.work.name}》，开始生成 ${chapters} 章`, 'ok');
        state.view = 'job';
        state.jobId = job.jobId;
        await rerender();
        return;
      }
      toast(`已创建《${payload.work.name}》`, 'ok');
      openWork(payload.work.id);
    } catch (error) {
      fail(`创建失败：${error.message}`);
      btn.disabled = false;
      btn.textContent = '创建';
    }
  });
}

// ---------------- 作品详情 ----------------


async function openWork(workId) {
  state.view = 'work';
  state.workId = workId;
  await rerender();
}


export { renderWorks, openWork, showNewWorkDialog };
