// 作品工作台视图（从 app.js 拆出）：详情/大纲/资料/任务/助手/章节工作台。
import { state } from '../store.js';
import { api, csrfToken } from '../apiClient.js';
import { esc, fmtTime, fmtNum, statusTag } from '../lib/format.js';
import { toast } from '../lib/toast.js';
import { rerender } from '../bus.js';

async function showWorkSettings(work) {
  let detail = work;
  try {
    const res = await api(`/api/works/${encodeURIComponent(work.id)}`);
    detail = { ...work, ...res.work };
  } catch (error) {
    toast(`读取设置失败：${error.message}`, 'error');
    return;
  }
  // 作品库里的完整字段（planChapters / hardRules / protagonist）
  let full = {};
  try {
    full = await api(`/api/works/${encodeURIComponent(work.id)}/settings`);
  } catch {
    full = {};
  }
  const hardRules = Array.isArray(full.hardRules) ? full.hardRules.join('\n') : '';
  const styleRaw = (() => {
    let value = full.styleJson;
    if (typeof value === 'string') {
      try { value = JSON.parse(value); } catch { value = null; }
    }
    return value && typeof value === 'object' ? value : {};
  })();
  const styleTaboos = Array.isArray(styleRaw.taboos) ? styleRaw.taboos.join('、') : '';

  const dialog = document.createElement('dialog');
  dialog.style.width = 'min(640px, 96vw)';
  dialog.innerHTML = `
    <h3>作品设置 · ${esc(work.name)}</h3>
    <div class="row">
      <label class="field" style="flex:1"><span>书名</span><input name="name" value="${esc(detail.name ?? '')}" /></label>
      <label class="field" style="flex:1"><span>类型</span><input name="genre" value="${esc(detail.genre ?? '')}" /></label>
    </div>
    <label class="field"><span>主角</span><input name="protagonist" value="${esc(full.protagonist ?? '')}" /></label>
    <label class="field"><span>核心冲突</span><input name="premise" value="${esc(detail.premise ?? '')}" /></label>
    <div class="row">
      <label class="field" style="flex:1"><span>计划章节数</span><input name="planChapters" type="number" min="1" max="2000" value="${full.planChapters ?? 60}" /></label>
      <label class="field" style="flex:1"><span>每章字数</span><input name="targetWords" type="number" min="200" value="${detail.targetWords ?? 3000}" /></label>
    </div>
    <div class="muted" id="ws-total" style="margin:-6px 0 10px"></div>
    <div class="row">
      <label class="field" style="flex:1"><span>人称</span>
        <select name="narrativePerson">
          <option value="third"${full.narrativePerson === 'first' ? '' : ' selected'}>第三人称</option>
          <option value="first"${full.narrativePerson === 'first' ? ' selected' : ''}>第一人称</option>
        </select>
      </label>
      <label class="field" style="flex:1"><span>视角</span>
        <select name="narrativeVoice">
          <option value="limited"${full.narrativeVoice === 'omniscient' ? '' : ' selected'}>限制视角</option>
          <option value="omniscient"${full.narrativeVoice === 'omniscient' ? ' selected' : ''}>全知视角</option>
        </select>
      </label>
    </div>
    <label class="field"><span>世界硬规则（每行一条）</span><textarea name="hardRules" style="min-height:90px">${esc(hardRules)}</textarea></label>
    <label class="field"><span>设定锁（每行一条，任何续写都不能改变）</span><textarea name="locks" style="min-height:70px" placeholder="例如：主角不会武功&#10;世界没有超自然力量">${esc((Array.isArray(full.locks) ? full.locks : []).join('\n'))}</textarea></label>
    <div class="card" style="margin:6px 0 12px;padding:12px">
      <strong style="font-size:13px">文风约束</strong>
      <div class="muted" style="font-size:12px;margin-top:4px">保存后注入写手/润色者提示词，并以「文风」写入每次生成前的章节上下文。</div>
      <label class="field" style="margin-top:8px"><span>一句话总结</span><input name="st_summary" value="${esc(styleRaw.summary ?? '')}" /></label>
      <div class="row" style="flex-wrap:wrap;gap:8px">
        <label class="field" style="flex:1 1 45%;margin:0"><span>整体基调</span><input name="st_tone" value="${esc(styleRaw.tone ?? '')}" /></label>
        <label class="field" style="flex:1 1 45%;margin:0"><span>句式特征</span><input name="st_sentence" value="${esc(styleRaw.sentence ?? '')}" /></label>
        <label class="field" style="flex:1 1 45%;margin:0"><span>对话特征</span><input name="st_dialogue" value="${esc(styleRaw.dialogue ?? '')}" /></label>
        <label class="field" style="flex:1 1 45%;margin:0"><span>意象与描写</span><input name="st_imagery" value="${esc(styleRaw.imagery ?? '')}" /></label>
      </div>
      <label class="field"><span>应避免（顿号/逗号分隔，最多 3 条）</span><input name="st_taboos" value="${esc(styleTaboos)}" /></label>
      <details>
        <summary class="muted" style="font-size:12px;cursor:pointer">更多文风维度（词汇 / 结构 / 视角 / 对话比例 / 描写密度 / 节奏 / 修辞 / 仿写指南）</summary>
        <div class="row" style="flex-wrap:wrap;gap:8px;margin-top:8px">
          <label class="field" style="flex:1 1 45%;margin:0"><span>词汇偏好</span><input name="st_vocabulary" value="${esc(styleRaw.vocabulary ?? '')}" /></label>
          <label class="field" style="flex:1 1 45%;margin:0"><span>句式结构</span><input name="st_structure" value="${esc(styleRaw.structure ?? '')}" /></label>
          <label class="field" style="flex:1 1 45%;margin:0"><span>叙事视角</span><input name="st_pov" value="${esc(styleRaw.pov ?? '')}" /></label>
          <label class="field" style="flex:1 1 45%;margin:0"><span>对话比例</span><input name="st_dialogueRatio" value="${esc(styleRaw.dialogueRatio ?? '')}" /></label>
          <label class="field" style="flex:1 1 45%;margin:0"><span>描写密度</span><input name="st_density" value="${esc(styleRaw.density ?? '')}" /></label>
          <label class="field" style="flex:1 1 45%;margin:0"><span>节奏控制</span><input name="st_pacing" value="${esc(styleRaw.pacing ?? '')}" /></label>
          <label class="field" style="flex:1 1 45%;margin:0"><span>修辞特色</span><input name="st_rhetoric" value="${esc(styleRaw.rhetoric ?? '')}" /></label>
        </div>
        <label class="field" style="margin-bottom:0"><span>仿写指南</span><input name="st_guide" value="${esc(styleRaw.guide ?? '')}" /></label>
      </details>
      <label class="field"><span>参考文章（粘贴后可重新提取文风）</span>
        <textarea name="st_sample" style="min-height:70px" placeholder="至少 60 字">${esc(full.styleSample ?? '')}</textarea>
      </label>
      <div class="row" style="justify-content:flex-end;gap:8px">
        <button class="btn small" id="st-clear" type="button">清空文风</button>
        <button class="btn small" id="st-extract" type="button">重新提取文风</button>
      </div>
      <div id="style-inject" class="muted" style="font-size:12px;margin-top:8px;line-height:1.7"></div>
    </div>
    <label class="field"><span>模型</span><input name="model" value="${esc(detail.model ?? '')}" /></label>
    <div id="ws-error" class="error hidden"></div>
    <div class="actions">
      <button class="btn" id="ws-cancel">取消</button>
      <button class="btn primary" id="ws-save">保存</button>
    </div>`;
  document.body.appendChild(dialog);
  dialog.showModal();

  const get = (n) => dialog.querySelector(`[name="${n}"]`).value.trim();
  const updateTotal = () => {
    const n = Number(get('planChapters')) || 0;
    const w = Number(get('targetWords')) || 0;
    dialog.querySelector('#ws-total').textContent = n && w ? `预计全书约 ${((n * w) / 10000).toFixed(1)} 万字` : '';
  };
  dialog.querySelector('[name="planChapters"]').addEventListener('input', updateTotal);
  dialog.querySelector('[name="targetWords"]').addEventListener('input', updateTotal);
  updateTotal();

  const readStyle = () => {
    const taboos = get('st_taboos').split(/[、,，;；]/).map((x) => x.trim()).filter(Boolean).slice(0, 3);
    const style = {
      tone: get('st_tone'),
      sentence: get('st_sentence'),
      dialogue: get('st_dialogue'),
      imagery: get('st_imagery'),
      taboos,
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
  const fillStyle = (style) => {
    const put = (name, value) => {
      const el = dialog.querySelector(`[name="${name}"]`);
      if (el) el.value = value ?? '';
    };
    put('st_summary', style?.summary);
    put('st_tone', style?.tone);
    put('st_sentence', style?.sentence);
    put('st_dialogue', style?.dialogue);
    put('st_imagery', style?.imagery);
    put('st_taboos', Array.isArray(style?.taboos) ? style.taboos.join('、') : '');
    put('st_vocabulary', style?.vocabulary);
    put('st_structure', style?.structure);
    put('st_pov', style?.pov);
    put('st_dialogueRatio', style?.dialogueRatio);
    put('st_density', style?.density);
    put('st_pacing', style?.pacing);
    put('st_rhetoric', style?.rhetoric);
    put('st_guide', style?.guide);
    updateInject();
  };
  const updateInject = () => {
    const style = readStyle();
    const box = dialog.querySelector('#style-inject');
    if (!style) {
      box.innerHTML = '当前未设置文风：写作提示词不会包含文风约束。';
      return;
    }
    const bits = [
      style.tone ? `基调：${esc(style.tone)}` : '',
      style.sentence ? `句式：${esc(style.sentence)}` : '',
      style.dialogue ? `对话：${esc(style.dialogue)}` : '',
      style.imagery ? `意象：${esc(style.imagery)}` : '',
      style.taboos.length ? `避免：${esc(style.taboos.join('、'))}` : '',
      style.vocabulary ? `词汇：${esc(style.vocabulary)}` : '',
      style.structure ? `结构：${esc(style.structure)}` : '',
      style.pov ? `视角：${esc(style.pov)}` : '',
      style.dialogueRatio ? `对话比例：${esc(style.dialogueRatio)}` : '',
      style.density ? `描写密度：${esc(style.density)}` : '',
      style.pacing ? `节奏：${esc(style.pacing)}` : '',
      style.rhetoric ? `修辞：${esc(style.rhetoric)}` : '',
      style.guide ? `仿写指南：${esc(style.guide)}` : '',
    ].filter(Boolean);
    box.innerHTML = `注入内容：文风：${bits.join('；')}<br>注入位置：写手/润色者通过 read_work_brief 读取；规划/写手/校验/润色共用章节上下文。`;
  };
  for (const name of ['st_summary', 'st_tone', 'st_sentence', 'st_dialogue', 'st_imagery', 'st_taboos', 'st_vocabulary', 'st_structure', 'st_pov', 'st_dialogueRatio', 'st_density', 'st_pacing', 'st_rhetoric', 'st_guide']) {
    dialog.querySelector(`[name="${name}"]`).addEventListener('input', updateInject);
  }
  updateInject();

  dialog.querySelector('#st-clear').addEventListener('click', () => fillStyle(null));
  dialog.querySelector('#st-extract').addEventListener('click', async () => {
    const sample = get('st_sample');
    if (sample.length < 60) {
      toast('参考文章太短，至少 60 字。', 'error');
      return;
    }
    const btn = dialog.querySelector('#st-extract');
    btn.disabled = true;
    btn.textContent = '提取中…';
    const pending = toast('正在提取文风…', 'busy');
    try {
      const { style } = await api('/api/works/style', { method: 'POST', body: { sample } });
      pending.close();
      fillStyle(style);
      toast('文风已提取，可直接修改后保存', 'ok');
    } catch (error) {
      pending.close();
      toast(`文风提取失败：${error.message}`, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = '重新提取文风';
    }
  });

  const close = () => { dialog.close(); dialog.remove(); };
  dialog.querySelector('#ws-cancel').addEventListener('click', close);
  dialog.querySelector('#ws-save').addEventListener('click', async () => {
    const box = dialog.querySelector('#ws-error');
    box.classList.add('hidden');
    const btn = dialog.querySelector('#ws-save');
    btn.disabled = true;
    btn.textContent = '保存中…';
    try {
      await api(`/api/works/${encodeURIComponent(work.id)}`, {
        method: 'PATCH',
        body: {
          name: get('name'),
          genre: get('genre') || null,
          premise: get('premise') || null,
          protagonist: get('protagonist') || null,
          planChapters: Number(get('planChapters')) || 60,
          targetWords: Number(get('targetWords')) || 3000,
          narrativePerson: get('narrativePerson'),
          narrativeVoice: get('narrativeVoice'),
          hardRules: get('hardRules').split('\n').map((x) => x.trim()).filter(Boolean),
          locks: get('locks').split('\n').map((x) => x.trim()).filter(Boolean),
          styleSample: get('st_sample') || undefined,
          styleJson: readStyle(),
          model: get('model'),
        },
      });
      close();
      toast('设置已保存', 'ok');
      await rerender();
    } catch (error) {
      box.textContent = error.message;
      box.classList.remove('hidden');
      toast(`保存失败：${error.message}`, 'error');
      btn.disabled = false;
      btn.textContent = '保存';
    }
  });
}

const WORK_TABS = [
  { key: 'story', label: '创作' },
  { key: 'writing', label: '写作' },
  { key: 'outline', label: '大纲' },
  { key: 'library', label: '设定' },
  { key: 'references', label: '参考' },
  { key: 'check', label: '检查' },
  { key: 'prompts', label: '提示词' },
  { key: 'tasks', label: '任务' },
];

const DECISION_STEP_LABELS = {
  story_design: '故事设计',
  book_route: '全书路线',
  volume_design: '分卷设计',
  chapter_batch: '五章章纲批次',
  chapter_blueprint: '单章蓝图',
  chapter_final: '最终正文',
  fact_change: '既有资料修改',
  completion: '完本结果',
};

const DECISION_STEP_DESCS = {
  story_design: '确认主角欲望、缺陷、对抗力量与终局条件。',
  book_route: '确认主线、人物弧线、阶段转折与终局准备。',
  volume_design: '确认本卷冲突、人物选择、支线职责与伏笔职责。',
  chapter_batch: '确认未来五章的剧情因果与推进方向。',
  chapter_blueprint: '确认单章场景节拍、出场实体与章末落点。',
  chapter_final: '确认最终正文可以写入正式版本。',
  fact_change: '确认对既有事实、人物状态或伏笔账本的修改。',
  completion: '确认核心承诺、关键选择与必收线索已经落地。',
};

const PROMPT_ROLE_LABELS = {
  planner: '规划者',
  writer: '写手',
  critic: '校验者',
  polisher: '润色者',
  statekeeper: '状态回写者',
  assistant: '助手',
};

const PROMPT_ROLE_DESCS = {
  planner: '把灵感拆成章节蓝图：目标、场景节拍与出场实体。',
  writer: '按蓝图写本章正文，并提交结构化变更。',
  critic: '检查目标达成、事实一致与禁忌，产出审稿意见。',
  polisher: '降低套路感、改善表达，不改情节与事实。',
  statekeeper: '把本章变更写回事实快照与伏笔账本。',
  assistant: '自然语言问答、改设定，并给出影响范围。',
};

function chapterHeadingText(idx, title) {
  const prefix = `第${idx}章`;
  const raw = String(title || '').trim();
  if (!raw) return prefix;
  return raw.startsWith(prefix) ? raw : `${prefix} ${raw}`;
}

const LEGACY_TAB_MAP = {
  chapters: 'writing',
  entities: 'library',
  facts: 'library',
  checkpoints: 'tasks',
  exports: 'tasks',
};

function normalizeWorkTab(tab) {
  if (WORK_TABS.some((item) => item.key === tab)) return tab;
  return LEGACY_TAB_MAP[tab] ?? 'writing';
}

function chapterRailContent(chapters) {
  const groups = [
    { key: 'planned', label: '已规划' },
    { key: 'writing', label: '写作中' },
    { key: 'canonical', label: '已落地' },
  ];
  const statusOf = (ch) =>
    ch.status === 'canonical'
      ? 'canonical'
      : ch.status === 'planned' || ch.status === 'blueprint_ready'
        ? 'planned'
        : 'writing';
  const body = chapters.length
    ? groups
        .map((group) => {
          const items = chapters.filter((ch) => statusOf(ch) === group.key);
          if (!items.length) return '';
          return (
            `<div class="tree-group">${group.label}（${items.length}）</div>` +
            items
              .map((chapter) => {
                const hasText = Boolean(chapter.revisionId);
                const title = chapter.title || `第${chapter.idx}章`;
                return `<button class="tree-item" ${hasText ? `data-preview data-preview-chapter="${esc(chapter.chapterId)}" data-preview-idx="${chapter.idx}" data-preview-title="${esc(title)}"` : 'disabled'} title="${esc(title)}">
                  <span class="ti-idx">${chapter.idx}</span>
                  <span class="ti-title">${esc(title)}</span>
                  <span class="ti-words">${chapter.words ? fmtNum(chapter.words) : ''}</span>
                </button>`;
              })
              .join('')
          );
        })
        .join('')
    : '<div class="tree-empty">还没有章节。点「写下一章」开始。</div>';
  return `<div class="chapter-tree-head"><span>章节（${chapters.length}）</span></div><div class="chapter-tree-list">${body}</div>`;
}

function restoreChapterRail() {
  const rail = document.getElementById('chapter-tree');
  if (!rail) return;
  rail.onclick = null;
  rail.innerHTML = chapterRailContent(state.chapters || []);
}

const OUTLINE_RAIL_STAGES = [
  ['story_design', '故事设计'],
  ['book_route', '全书路线'],
  ['opening_prep', '开篇准备'],
  ['serialization', '连载规划'],
  ['finale', '终局筹备'],
];

function renderOutlineRail(workId, lifecycle, chapters) {
  const rail = document.getElementById('chapter-tree');
  if (!rail) return;
  const active = lifecycle?.stage || 'idea';
  const stageItems = OUTLINE_RAIL_STAGES.map(
    ([key, label]) =>
      `<button class="tree-item outline-stage-item${key === active ? ' active' : ''}" data-outline-stage="${key}">
        <span class="ti-title">${label}</span>
        <span class="ti-words">${key === active ? '当前' : ''}</span>
      </button>`
  ).join('');
  const chapterItems = (chapters || [])
    .slice(0, 300)
    .map(
      (chapter) =>
        `<button class="tree-item" data-outline-jump="${chapter.idx}">
          <span class="ti-idx">${chapter.idx}</span>
          <span class="ti-title">${esc(chapter.title || `第${chapter.idx}章`)}</span>
          <span class="ti-words">${chapter.words ? fmtNum(chapter.words) : ''}</span>
        </button>`
    )
    .join('');
  rail.innerHTML = `<div class="chapter-tree-head"><span>大纲导航</span></div>
    <div class="outline-rail-actions">
      <button class="btn small primary" data-outline-action="plan">一键规划</button>
      <button class="btn small" data-outline-action="stage">阶段设定</button>
    </div>
    <div class="tree-group">创作阶段</div>
    <div class="chapter-tree-list" style="max-height:34vh">${stageItems}</div>
    <div class="tree-group">章节跳转</div>
    <div class="chapter-tree-list">${chapterItems || '<div class="tree-empty">还没有章节。</div>'}</div>`;
  rail.onclick = (event) => {
    const stage = event.target.closest('[data-outline-stage]');
    if (stage) {
      const target = document.querySelector('#outline-stage-console');
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const select = document.querySelector('#outline-stage-select');
      if (select) {
        select.value = stage.dataset.outlineStage;
        select.dispatchEvent(new Event('change'));
      }
      return;
    }
    const jump = event.target.closest('[data-outline-jump]');
    if (jump) {
      const target = document.querySelector(`.outline-card[data-outline-idx="${jump.dataset.outlineJump}"]`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.add('dim-focus');
        setTimeout(() => target.classList.remove('dim-focus'), 1400);
      }
      return;
    }
    const action = event.target.closest('[data-outline-action]');
    if (action) {
      if (action.dataset.outlineAction === 'plan') {
        document.querySelector('#outline-plan-run')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else {
        document.querySelector('#outline-stage-console')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      return true;
    }
    return false;
  };
}

async function renderWork(main) {
  const [{ work }, { chapters }, { jobs }] = await Promise.all([
    api(`/api/works/${encodeURIComponent(state.workId)}`),
    api(`/api/works/${encodeURIComponent(state.workId)}/chapters`),
    api('/api/jobs?limit=100'),
  ]);
  state.work = work;
  state.chapters = chapters;
  const related = jobs.filter((job) => job.workId === work.id);
  const latest = related.find((job) => job.status === 'running' || job.status === 'queued');

  const totalWords = chapters.reduce((sum, chapter) => sum + (chapter.words || 0), 0);
  const canonical = chapters.filter((chapter) => chapter.status === 'canonical').length;
  const activeTab = normalizeWorkTab(state.workTab ?? 'writing');

  main.innerHTML = `
    <div class="page-head">
      <div>
        <h2>${esc(work.name)}</h2>
        <p>${esc(work.genre || '未设类型')} · ${canonical} 章已落地 · 共 ${fmtNum(totalWords)} 字 · 目标 ${fmtNum(work.targetWords)} 字/章</p>
      </div>
      <div class="row">
        <button class="btn" id="back">← 返回</button>
        <button class="btn primary" id="generate">写下一章</button>
        <button class="btn" id="generate-batch">一键生成</button>
        <button class="btn" id="search">查找</button>
        <button class="btn" id="work-settings" title="修改章节数、字数、硬规则等">设置</button>
        <button class="btn danger" id="delete-work" title="删除这本作品">删除</button>
      </div>
    </div>
    <div class="studio${state.assistantOpen === false ? ' assistant-collapsed' : ''}" id="work-shell">
      <aside class="chapter-tree" id="chapter-tree">
        ${chapterRailContent(chapters)}
      </aside>
      <div class="work-main">
        <div class="chapter-tabbar" id="chapter-tabbar"></div>
        <div class="chapter-preview reader hidden" id="chapter-preview"></div>
        <div class="tabs" id="work-tabs">
          ${WORK_TABS.map((tab) => `<button data-tab="${tab.key}"${tab.key === activeTab ? ' class="active"' : ''}>${tab.label}</button>`).join('')}
        </div>
        <div id="work-panel"></div>
        <div class="card" data-panel="chapters">
          <div class="row" style="align-items:center;justify-content:space-between">
            <div>
              <strong>章节（${chapters.length}）</strong>
              <div class="muted">${latest ? `当前作业：${statusTag(latest.status)} ${esc(latest.id)}` : '没有进行中的作业'}</div>
            </div>
            <a class="btn small" href="#/jobs">查看作业</a>
          </div>
          <table style="margin-top:14px">
            <thead><tr><th class="num">章</th><th>标题</th><th>状态</th><th class="num">字数</th><th></th></tr></thead>
            <tbody id="chapter-rows"></tbody>
          </table>
        </div>
        <div class="card" data-panel="chapters">
          <div class="row" style="align-items:center;justify-content:space-between">
            <strong>作业记录</strong>
          </div>
          <table style="margin-top:14px">
            <thead><tr><th>时间</th><th class="num">章数</th><th>状态</th><th class="num">tokens</th><th></th></tr></thead>
            <tbody>${related
              .slice(0, 10)
              .map(
                (job) => `<tr>
                  <td class="mono">${fmtTime(job.createdAt)}</td>
                  <td class="num">${fmtNum(job.chapters)}</td>
                  <td>${statusTag(job.status)}${job.error ? `<div class="muted">${esc(job.error)}</div>` : ''}</td>
                  <td class="num">${fmtNum(job.totalOutputTokens)}</td>
<td class="num">${job.status === 'paused' ? `<button class="btn small primary" data-resume="${esc(job.id)}">继续</button> ` : ''}<a class="btn small" href="#/job/${esc(job.id)}">详情</a></td>
                </tr>`
              )
              .join('') || '<tr><td colspan="5" class="muted">暂无作业</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
      <aside class="work-assistant" id="work-assistant" aria-label="AI 助手">
        <div class="assistant-head">
          <strong>AI 助手</strong>
          <button class="btn small" id="assistant-toggle" title="收起/展开">收起</button>
        </div>
        <div class="assistant-body" id="assistant-body"></div>
      </aside>
    </div>`;

  document.getElementById('back').addEventListener('click', () => {
    state.view = 'works';
    state.workTab = null;
    rerender();
  });
  document.getElementById('generate').addEventListener('click', async () => {
    const btn = document.getElementById('generate');
    btn.disabled = true;
    btn.textContent = '生成中…';
    try {
      const payload = await api('/api/jobs', { method: 'POST', body: { workId: work.id, chapters: 1 } });
      toast('已开始写下一章', 'ok');
      state.view = 'job';
      state.jobId = payload.jobId;
      rerender();
    } catch (error) {
      alert('生成失败：' + (error.message || error));
      btn.disabled = false;
      btn.textContent = '写下一章';
    }
  });
  document.getElementById('generate-batch').addEventListener('click', () => showBatchGenerate(work));
  document.getElementById('search').addEventListener('click', () => openSearchDialog());
  document.getElementById('delete-work').addEventListener('click', () => deleteWork(work.id, work.name));
  document.getElementById('work-settings').addEventListener('click', () => showWorkSettings(work));
  document.getElementById('work-tabs').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-tab]');
    if (!button) return;
    const next = normalizeWorkTab(button.dataset.tab);
    state.workTab = next;
    for (const btn of document.querySelectorAll('#work-tabs button')) btn.classList.toggle('active', btn === button || normalizeWorkTab(btn.dataset.tab) === next);
    showWorkPanel(next);
  });
  document.getElementById('assistant-toggle').addEventListener('click', () => {
    setAssistantCollapsed(!document.getElementById('work-shell').classList.contains('assistant-collapsed'));
  });

  const rows = document.getElementById('chapter-rows');
  if (chapters.length === 0) {
    rows.innerHTML = '<tr><td colspan="5" class="muted">还没有章节。点「写下一章」开始写作。</td></tr>';
  } else {
    rows.innerHTML = chapters
      .map(
        (chapter) => `<tr>
          <td class="num">${chapter.idx}</td>
          <td>${esc(chapter.title || `第${chapter.idx}章`)}</td>
          <td>${statusTag(chapter.status)}</td>
          <td class="num">${fmtNum(chapter.words)}</td>
          <td class="num">${
            chapter.revisionId
              ? `<button class="btn small" data-read="${esc(latest?.id || related[0]?.id || '')}" data-work="${esc(work.id)}" data-chapter="${esc(chapter.chapterId)}">阅读</button>`
              : ''
          }</td>
        </tr>`
      )
      .join('');
  }

  // 章节多标签预览（OpenFic 风格，可同时打开多章）
  document.getElementById('chapter-tree')?.addEventListener('click', (event) => {
    const item = event.target.closest('[data-preview]');
    if (!item) return;
    const chapterId = item.dataset.previewChapter;
    if (!state.openTabs.some((t) => t.chapterId === chapterId)) {
      state.openTabs.push({ chapterId, idx: Number(item.dataset.previewIdx), title: item.dataset.previewTitle });
    }
    state.activeChapterId = chapterId;
    void refreshChapterPreview();
  });
  document.getElementById('chapter-tabbar')?.addEventListener('click', (event) => {
    const close = event.target.closest('[data-ctab-close]');
    if (close) {
      event.stopPropagation();
      state.openTabs = state.openTabs.filter((t) => t.chapterId !== close.dataset.ctabClose);
      if (state.activeChapterId === close.dataset.ctabClose) state.activeChapterId = state.openTabs[0]?.chapterId ?? null;
      void refreshChapterPreview();
      return;
    }
    const open = event.target.closest('[data-ctab-open]');
    if (open) { state.activeChapterId = open.dataset.ctabOpen; void refreshChapterPreview(); }
  });
  void refreshChapterPreview();

  await mountAssistant(work.id);
  await showWorkPanel(activeTab);
}

function openSearchDialog() {
  const dialog = document.createElement('dialog');
  dialog.style.width = 'min(760px, 96vw)';
  dialog.innerHTML = `
    <h3>查找</h3>
    <div class="row" style="gap:8px;align-items:flex-end">
      <label class="field" style="flex:1;margin:0"><span>关键词</span><input name="q" placeholder="输入人物、地名或句子" /></label>
      <label class="row" style="align-items:center;gap:6px;margin-bottom:10px">
        <input type="checkbox" name="scope" style="width:auto" checked />
        <span>仅当前作品</span>
      </label>
      <button class="btn" id="search-run" style="margin-bottom:1px">查找</button>
    </div>
    <div id="search-results" class="muted" style="margin-top:10px;font-size:13px">输入关键词后回车。</div>
    <details style="margin-top:12px">
      <summary class="muted" style="font-size:12.5px;cursor:pointer">在当前作品里替换</summary>
      <div class="row" style="gap:8px;align-items:flex-end;margin-top:8px">
        <label class="field" style="flex:1;margin:0"><span>查找</span><input name="find" /></label>
        <label class="field" style="flex:1;margin:0"><span>替换为</span><input name="replace" /></label>
        <button class="btn" id="replace-run">替换</button>
      </div>
    </details>
    <div class="actions"><button class="btn" id="search-close">关闭</button></div>`;
  document.body.appendChild(dialog);
  dialog.showModal();
  const close = () => { dialog.close(); dialog.remove(); };
  dialog.querySelector('#search-close').addEventListener('click', close);
  const results = dialog.querySelector('#search-results');
  const run = async () => {
    const q = dialog.querySelector('[name="q"]').value.trim();
    if (!q) { results.textContent = '输入关键词后再查找。'; return; }
    results.textContent = '查找中…';
    try {
      const scope = dialog.querySelector('[name="scope"]').checked;
      const payload = await api(`/api/search?q=${encodeURIComponent(q)}${scope && state.workId ? `&workId=${encodeURIComponent(state.workId)}` : ''}`);
      const matches = payload.matches ?? [];
      if (matches.length === 0) { results.textContent = '没有找到。'; return; }
      results.classList.remove('muted');
      results.innerHTML = matches
        .map((m) => `<div class="card" style="margin:0 0 8px;padding:8px 10px">
          <div class="row" style="justify-content:space-between;align-items:baseline">
            <strong style="font-size:13px">${m.workId === state.workId ? esc(chapterHeadingText(m.idx, m.title)) : `${esc(m.workTitle)} · 第${m.idx}章`}</strong>
            <span class="muted mono" style="font-size:12px">${fmtNum(m.count)} 处</span>
          </div>
          <div class="muted" style="font-size:12px;margin-top:4px">${esc(m.excerpt)}</div>
          ${m.workId === state.workId ? `<div class="row" style="justify-content:flex-end;margin-top:6px"><button class="btn small" data-open-match="${esc(m.chapterId)}" data-idx="${m.idx}">打开</button></div>` : ''}
        </div>`)
        .join('');
      results.querySelectorAll('[data-open-match]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const chapterId = btn.dataset.openMatch;
          const idx = Number(btn.dataset.idx);
          const exists = (state.chapters || []).find((c) => c.chapterId === chapterId);
          state.openTabs = [...(state.openTabs || []).filter((t) => t.chapterId !== chapterId), { chapterId, idx, title: exists?.title ?? '' }];
          state.activeChapterId = chapterId;
          close();
          void refreshChapterPreview();
        });
      });
    } catch (error) {
      results.textContent = `查找失败：${error.message}`;
    }
  };
  dialog.querySelector('#search-run').addEventListener('click', run);
  dialog.querySelector('[name="q"]').addEventListener('keydown', (event) => { if (event.key === 'Enter') run(); });
  dialog.querySelector('#replace-run').addEventListener('click', async () => {
    const find = dialog.querySelector('[name="find"]').value;
    const replacement = dialog.querySelector('[name="replace"]').value;
    if (!find) { toast('先填查找内容', 'error'); return; }
    if (!confirm(`在当前作品里把「${find}」替换为「${replacement}」？此操作会改写正文。`)) return;
    try {
      const r = await api(`/api/works/${encodeURIComponent(state.workId)}/replace`, { method: 'POST', body: { find, replace: replacement } });
      toast(`已替换 ${r.chapters} 章 / ${r.occurrences} 处`, 'ok');
      close();
      rerender();
    } catch (error) {
      toast(`替换失败：${error.message}`, 'error');
    }
  });
  dialog.querySelector('[name="q"]').focus();
}

function showBatchGenerate(work) {
  const dialog = document.createElement('dialog');
  dialog.style.width = 'min(520px, 94vw)';
  dialog.innerHTML = `
    <h3>一键生成 · ${esc(work.name)}</h3>
    <div class="muted" style="font-size:12.5px;line-height:1.8">
      一次提交多章，按「规划蓝图 → 写正文 → 校验 → 润色 → 状态回写」连续执行。
      每章都会落库并推进事实快照，失败会停在当前章，不会污染后续剧情。
    </div>
    <label class="field" style="margin-top:12px"><span>生成章数（1-100）</span><input name="chapters" type="number" min="1" max="100" value="3" /></label>
    <label class="row" style="align-items:center;gap:8px;margin-top:4px">
      <input type="checkbox" name="planFirst" checked style="width:auto" />
      <span>先让规划者生成蓝图（推荐）</span>
    </label>
    <label class="row" style="align-items:center;gap:8px;margin-top:6px">
      <input type="checkbox" name="parallelPlanning" style="width:auto" />
      <span>并进模式：先备 5 章蓝图，正文时并行预排后续蓝图</span>
    </label>
    <label class="field" style="margin-top:6px"><span>并进蓝图缓冲（1-10 章）</span><input name="planBuffer" type="number" min="1" max="10" value="5" /></label>
    <label class="row" style="align-items:center;gap:8px;margin-top:6px">
      <input type="checkbox" name="stepMode" style="width:auto" />
      <span>每章完成后暂停，等我确认再写下一章</span>
    </label>
    <div id="batch-error" class="error hidden" style="margin-top:10px"></div>
    <div class="actions">
      <button class="btn" id="batch-cancel">取消</button>
      <button class="btn primary" id="batch-start">开始生成</button>
    </div>`;
  document.body.appendChild(dialog);
  dialog.showModal();
  const close = () => { dialog.close(); dialog.remove(); };
  dialog.querySelector('#batch-cancel').addEventListener('click', close);
  dialog.querySelector('#batch-start').addEventListener('click', async () => {
    const btn = dialog.querySelector('#batch-start');
    const chapters = Number(dialog.querySelector('[name="chapters"]').value) || 1;
    const planBuffer = Number(dialog.querySelector('[name="planBuffer"]').value) || 5;
    const box = dialog.querySelector('#batch-error');
    if (chapters < 1 || chapters > 100) {
      box.textContent = '章数需在 1-100 之间。';
      box.classList.remove('hidden');
      return;
    }
    btn.disabled = true;
    btn.textContent = '提交中…';
    try {
      const payload = await api('/api/jobs', {
        method: 'POST',
        body: {
          workId: work.id,
          chapters,
          planFirst: dialog.querySelector('[name="planFirst"]').checked,
          parallelPlanning: dialog.querySelector('[name="parallelPlanning"]').checked,
          planBuffer,
          mode: dialog.querySelector('[name="stepMode"]').checked ? 'step' : 'auto',
        },
      });
      close();
      toast(`已提交生成 ${chapters} 章`, 'ok');
      state.view = 'job';
      state.jobId = payload.jobId;
      rerender();
    } catch (error) {
      box.textContent = error.message || String(error);
      box.classList.remove('hidden');
      btn.disabled = false;
      btn.textContent = '开始生成';
    }
  });
}

const RUN_STAGE_LABEL = {
  draft: '起草正文',
  gate: '检查格式与硬规则',
  critic: '校对内容',
  polish: '润色表达',
  land: '写入正式章节',
  snapshot: '更新人物与剧情档案',
};

const RUN_STAGE_DESC = {
  draft: '根据本章蓝图和前面的剧情，写出完整正文。',
  gate: '检查字数、格式、人物出场和不能违反的规则。',
  critic: '检查人物、伏笔、时间和前后剧情是否一致。',
  polish: '调整语言和节奏，让正文更好读。',
  land: '把检查通过的正文保存为正式版本。',
  snapshot: '把这一章发生的变化记进人物、地点和伏笔档案。',
};

const RUN_STATUS_LABEL = {
  done: ['已完成', 'ok'],
  failed: ['未通过', 'danger'],
  error: ['出错', 'danger'],
  running: ['正在进行', 'run'],
  aborted: ['已取消', ''],
  interrupted: ['被中断', 'warn'],
  cancelled: ['已取消', ''],
};

const RUN_SECTION_LABEL = {
  hard_rules: '作品硬规则',
  blueprint: '本章蓝图',
  snapshot: '人物与剧情现状',
  foreshadows: '待回收伏笔',
  digests: '前情摘要',
  prev_tail: '上一章结尾',
  character_events: '人物已发生事件',
  semantic_recall: '相关旧情节',
  reference_rules: '参考写作规则',
};

function runDurationText(start, finish) {
  if (!start || !finish) return '';
  const seconds = Math.max(0, Math.round((finish - start) / 1000));
  if (seconds < 1) return '不到 1 秒';
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  const restSeconds = seconds % 60;
  if (minutes < 60) return restSeconds ? `${minutes} 分 ${restSeconds} 秒` : `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  return restMinutes ? `${hours} 小时 ${restMinutes} 分钟` : `${hours} 小时`;
}

function friendlyRunError(error) {
  if (!error) return '';
  if (/timeout|timed out|超时/i.test(error)) return '模型响应太久，这次尝试被系统主动中止。';
  if (/G009|同一章对同一字段/.test(error)) return '同一处设定在一次里写出了两个不同结果，需要合并后重写。';
  if (/G003|CHANGES/.test(error)) return '这一版缺少必要的结构化变更，系统没法继续采用。';
  return '这次尝试没有顺利完成，系统保留了记录并继续处理。';
}

function runSectionName(key) {
  return RUN_SECTION_LABEL[key] || '相关资料';
}

async function showChapterRuns(workId, chapterId, idx) {
  const dialog = document.createElement('dialog');
  dialog.style.width = 'min(760px, 96vw)';
  dialog.innerHTML = `
    <h3>第${idx}章 · 创作过程</h3>
    <div class="muted" style="margin-bottom:10px;line-height:1.7">这里用大白话记录这一章是怎么写出来的：写了几次、每次用了多久、写作前参考了哪些资料。</div>
    <div id="runs-body" class="muted">加载中…</div>
    <div class="actions"><button class="btn" id="runs-close">关闭</button></div>`;
  document.body.appendChild(dialog);
  dialog.showModal();
  dialog.querySelector('#runs-close').addEventListener('click', () => { dialog.close(); dialog.remove(); });
  const body = dialog.querySelector('#runs-body');
  try {
    const { runs } = await api(`/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(chapterId)}/runs`);
    if (!runs || runs.length === 0) {
      body.innerHTML = '<div class="card" style="margin:0"><strong>暂时没有过程记录</strong><div class="muted" style="margin-top:6px">这一章可能是旧版流程写的，或者还没有开始创作。</div></div>';
      return;
    }
    const ordered = runs.slice().sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0));
    const doneCount = ordered.filter((run) => run.status === 'done').length;
    const useAttemptNumbers = ordered.length > 1 && new Set(ordered.map((run) => run.attempt)).size > 1;
    body.classList.remove('muted');
    body.innerHTML = `
      <div class="run-overview">共记录 <strong>${ordered.length}</strong> 次创作过程${doneCount ? `，其中 <strong>${doneCount}</strong> 次完成` : ''}。</div>
      ${ordered
        .map((run, index) => {
          const stage = RUN_STAGE_LABEL[run.stage] || '创作过程';
          const stageDesc = RUN_STAGE_DESC[run.stage] || '记录这一阶段的处理结果。';
          const [statusText, statusClass] = RUN_STATUS_LABEL[run.status] || ['已记录', ''];
          const roundText = ordered.length === 1
            ? '本次记录'
            : useAttemptNumbers ? `第 ${run.attempt || index + 1} 次尝试` : `第 ${index + 1} 次记录`;
          const duration = runDurationText(run.startedAt, run.finishedAt);
          const sections = (run.sections || []).filter((section) => section.included !== false).map((section) => runSectionName(section.key));
          const dropped = (run.dropped || []).map(runSectionName);
          const trimmed = run.overBudget || run.snapshotTrimmed;
          return `<div class="card run-card">
            <div class="run-card-head">
              <div><span class="run-round">${esc(roundText)}</span><strong>${esc(stage)}</strong></div>
              <span class="tag ${statusClass}">${esc(statusText)}</span>
            </div>
            <div class="run-desc">${esc(stageDesc)}</div>
            ${duration ? `<div class="run-meta">用时：${esc(duration)}</div>` : ''}
            ${sections.length ? `<div class="run-block"><div class="run-block-title">写作前参考了这些资料</div><div class="run-chips">${sections.map((label) => `<span>${esc(label)}</span>`).join('')}</div></div>` : ''}
            ${dropped.length ? `<div class="run-block"><div class="run-block-title">因篇幅限制没有放入</div><div class="run-chips muted-chips">${dropped.map((label) => `<span>${esc(label)}</span>`).join('')}</div></div>` : ''}
            ${trimmed ? '<div class="run-note">参考资料较多，系统自动保留了最相关的部分。</div>' : ''}
            ${run.error ? `<div class="run-error"><strong>${esc(friendlyRunError(run.error))}</strong><details><summary>查看技术原因</summary><div>${esc(run.error)}</div></details></div>` : ''}
          </div>`;
        })
        .join('')}`;
  } catch (error) {
    body.innerHTML = `<div class="error">${esc(error.message)}</div>`;
  }
}

async function refreshChapterPreview() {
  const workId = state.workId;
  const chapters = state.chapters || [];
  const tabs = (state.openTabs || []).filter((t) => chapters.some((c) => c.chapterId === t.chapterId));
  state.openTabs = tabs;
  if (state.activeChapterId && !tabs.some((t) => t.chapterId === state.activeChapterId)) {
    state.activeChapterId = tabs[0]?.chapterId ?? null;
  }
  const bar = document.getElementById('chapter-tabbar');
  const preview = document.getElementById('chapter-preview');
  if (!bar || !preview) return;
  const workMain = preview.closest('.work-main');
  const setReading = (open) => workMain?.classList.toggle('chapter-reading', Boolean(open));
  bar.innerHTML = tabs.length
    ? tabs.map((t) => `<button class="chapter-tab${t.chapterId === state.activeChapterId ? ' active' : ''}" data-ctab-open="${esc(t.chapterId)}">${esc(chapterHeadingText(t.idx, t.title))}<span class="ctab-x" data-ctab-close="${esc(t.chapterId)}">×</span></button>`).join('')
    : '<span class="muted" style="font-size:12px">点击左侧章节可直接预览，可同时打开多章</span>';
  if (!state.activeChapterId) { preview.classList.add('hidden'); setReading(false); return; }
  const tab = tabs.find((t) => t.chapterId === state.activeChapterId);
  if (!tab) { preview.classList.add('hidden'); setReading(false); return; }
  preview.classList.remove('hidden');
  setReading(true);
  preview.innerHTML = '<div class="muted">加载中…</div>';
  try {
    const { revisions } = await api(`/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(tab.chapterId)}/revisions`);
    if (!revisions || !revisions.length) { preview.innerHTML = '<div class="muted">本章还没有正文。</div>'; return; }
    const { content } = await api(`/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(tab.chapterId)}/revisions/${encodeURIComponent(revisions[0].revisionId)}`);
    preview.innerHTML = `
      <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:10px">
        <strong style="font-size:13px">${esc(chapterHeadingText(tab.idx, tab.title))}</strong>
        <div class="row" style="gap:6px">
          <button class="btn small" id="chapter-rewrite">重写本章</button>
          <button class="btn small" id="chapter-run-log">创作过程</button>
        </div>
      </div>
      <div id="chapter-body"></div>`;
    preview.querySelector('#chapter-body').textContent = content;
    preview.querySelector('#chapter-run-log').addEventListener('click', () => showChapterRuns(workId, tab.chapterId, tab.idx));
    preview.querySelector('#chapter-rewrite').addEventListener('click', async () => {
      if (!confirm(`重新生成第${tab.idx}章？会走完整流程（校验 + 润色），原版本仍保留在历史里。`)) return;
      const btn = preview.querySelector('#chapter-rewrite');
      btn.disabled = true;
      btn.textContent = '生成中…';
      const pending = toast('正在重写本章，可能需要 1-3 分钟…', 'busy');
      try {
        const result = await api(`/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(tab.chapterId)}/rewrite`, { method: 'POST' });
        pending.close();
        toast(`本章已重写：${result.status}${result.words ? ` · ${fmtNum(result.words)} 字` : ''}`, 'ok', 6000);
        await rerender();
      } catch (error) {
        pending.close();
        toast(`重写失败：${error.message}`, 'error');
        btn.disabled = false;
        btn.textContent = '重写本章';
      }
    });
  } catch (error) {
    preview.innerHTML = `<div class="error">${esc(error.message)}</div>`;
  }
}

function setAssistantCollapsed(collapsed) {
  state.assistantOpen = !collapsed;
  const shell = document.getElementById('work-shell');
  if (!shell) return;
  shell.classList.toggle('assistant-collapsed', collapsed);
  const btn = document.getElementById('assistant-toggle');
  if (btn) btn.textContent = collapsed ? '展开' : '收起';
}

async function mountAssistant(workId) {
  const body = document.getElementById('assistant-body');
  if (!body) return;
  await renderAssistant(body, workId);
  setAssistantCollapsed(state.assistantOpen === false);
}

const STATUS_ICON = { pass: '✅', warn: '⚠️', fail: '❌', missing: '❔' };
const STATUS_TEXT = { pass: '通过', warn: '告警', fail: '失败', missing: '缺证据' };

async function showAcceptance(work, landedHint) {
  const dialog = document.createElement('dialog');
  dialog.style.width = 'min(920px, 96vw)';
  dialog.innerHTML = `
    <h3>连贯性验收 · ${esc(work.name)}</h3>
    <div id="acc-body" class="muted">正在检查 ${landedHint} 章的 19 项纬度…</div>
    <div class="actions">
      <button class="btn" id="acc-close">关闭</button>
      <button class="btn" id="acc-download">下载报告</button>
    </div>`;
  document.body.appendChild(dialog);
  dialog.showModal();
  const close = () => {
    dialog.close();
    dialog.remove();
  };
  dialog.querySelector('#acc-close').addEventListener('click', close);
  dialog.querySelector('#acc-download').addEventListener('click', () => {
    window.location.href = `/api/works/${encodeURIComponent(work.id)}/acceptance.md`;
  });

  const body = dialog.querySelector('#acc-body');
  try {
    const { report } = await api(
      `/api/works/${encodeURIComponent(work.id)}/acceptance?expected=${landedHint || ''}`
    );
    const rows = report.phases
      .flatMap((phase) =>
        phase.metrics.map(
          (metric) => `<tr>
            <td>${esc(phase.phase)}</td>
            <td>${STATUS_ICON[metric.status]} ${STATUS_TEXT[metric.status]}</td>
            <td>${esc(metric.name)}</td>
            <td class="num">${esc(metric.value)}</td>
            <td class="muted">${esc(metric.threshold)}</td>
          </tr>`
        )
      )
      .join('');
    const problems = report.metrics.filter((metric) => metric.status !== 'pass');
    body.className = '';
    body.innerHTML = `
      <div class="notice" style="margin:0 0 12px">
        ${STATUS_ICON[report.overall]} <strong>${esc(report.verdict)}</strong>
      </div>
      <div class="reader" style="max-height:52vh;padding:0;border:none">
        <table>
          <thead><tr><th>阶段</th><th>判定</th><th>指标</th><th class="num">实测</th><th>阈值</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      ${
        problems.length > 0
          ? `<h4 style="margin:16px 0 8px">需要关注</h4>` +
            problems
              .map(
                (metric) => `<div class="muted" style="line-height:1.8">
                  ${STATUS_ICON[metric.status]} <strong>${esc(metric.name)}</strong>：${esc(metric.value)}
                  ${(metric.samples ?? []).map((sample) => `<div>· ${esc(sample)}</div>`).join('')}
                </div>`
              )
              .join('')
          : ''
      }`;
  } catch (error) {
    body.className = '';
    body.innerHTML = `<div class="error">${esc(error.message)}</div>`;
  }
}

async function showSubmissionCheck(workId) {
  try {
    const r = await api(`/api/works/${encodeURIComponent(workId)}/submission-check`);
    const dialog = document.createElement('dialog');
    dialog.style.width = 'min(680px, 94vw)';
    const issueHtml = (r.issues || []).length
      ? r.issues.map((i) => `<div class="muted" style="margin:3px 0">${i.level === 'error' ? '✕' : i.level === 'warn' ? '!' : '·'} ${esc(i.message)}</div>`).join('')
      : '<div class="muted">未发现明显缺口。</div>';
    const rd = r.reader || {};
    const sample = (s) => (s && s.length ? `（${s.map((x) => esc(x)).join('，')}）` : '');
    dialog.innerHTML = `
      <h3>交稿检查</h3>
      <div class="notice" style="margin:0 0 12px">${r.ready ? '可以交稿：未发现阻断问题。' : '尚有阻断问题，建议先处理。'}</div>
      ${issueHtml}
      <h4 style="margin:16px 0 8px">读者视角</h4>
      <div class="muted">章节 ${rd.canonical ?? 0}/${rd.chapters ?? 0} 已定稿${(rd.weakEndings || []).length ? ` · 断章偏弱：第 ${rd.weakEndings.join('、')} 章` : ''}</div>
      <div class="muted">爽点命中 ${rd.delight?.count ?? 0}${sample(rd.delight?.samples)}</div>
      <div class="muted">毒点命中 ${rd.poison?.count ?? 0}${sample(rd.poison?.samples)}</div>
      <div class="muted">敏感词命中 ${rd.sensitive?.count ?? 0}${sample(rd.sensitive?.samples)}</div>
      <div class="actions"><button class="btn" id="submission-close">关闭</button></div>`;
    document.body.appendChild(dialog);
    dialog.showModal();
    dialog.querySelector('#submission-close').addEventListener('click', () => { dialog.close(); dialog.remove(); });
  } catch (error) {
    alert('交稿检查失败：' + (error.message || error));
  }
}

async function showDrift(work) {
  const dialog = document.createElement('dialog');
  dialog.style.width = 'min(980px, 96vw)';
  dialog.innerHTML = `
    <h3>漂移分析 · ${esc(work.name)}</h3>
    <div id="drift-body" class="muted">正在统计目标兑现、AI 味与重复率…</div>
    <div class="actions"><button class="btn" id="drift-close">关闭</button></div>`;
  document.body.appendChild(dialog);
  dialog.showModal();
  dialog.querySelector('#drift-close').addEventListener('click', () => {
    dialog.close();
    dialog.remove();
  });
  const body = dialog.querySelector('#drift-body');
  try {
    const { report } = await api(`/api/works/${encodeURIComponent(work.id)}/drift?window=10`);
    const trendText = {
      improving: '变好',
      stable: '平稳',
      worsening: '变差',
    };
    body.className = '';
    body.innerHTML = `
      <div class="notice" style="margin:0 0 12px">
        ${STATUS_ICON[report.overall]} ${report.landedChapters}/${report.totalChapters} 章已落地 ·
        目标兑现 ${trendText[report.trends.goalCoverage]} · AI 味 ${trendText[report.trends.aiFlavor]} · 字数 ${trendText[report.trends.avgWords]}
      </div>
      <div class="reader" style="max-height:40vh;padding:0;border:none">
        <table>
          <thead><tr><th>窗口</th><th class="num">目标兑现</th><th class="num">AI味/千字</th><th class="num">前5章重复</th><th class="num">平均字数</th><th class="num">未落地</th></tr></thead>
          <tbody>${report.windows
            .map(
              (w) => `<tr>
                <td>${w.from}–${w.to}</td>
                <td class="num">${(w.goalCoverage * 100).toFixed(0)}%</td>
                <td class="num">${w.aiFlavorPerK.toFixed(1)}</td>
                <td class="num">${(w.crossOverlap * 100).toFixed(1)}%</td>
                <td class="num">${Math.round(w.avgWords)}</td>
                <td class="num">${w.notCanonical}</td>
              </tr>`
            )
            .join('')}</tbody>
        </table>
      </div>
      <h4 style="margin:16px 0 8px">五类漂移</h4>
      ${report.findings
        .map(
          (f) => `<div class="muted" style="line-height:1.8">
            ${STATUS_ICON[f.severity]} <strong>${esc(f.kind)}</strong>：${esc(f.message)}
            ${(f.samples ?? []).map((s) => `<div>· ${esc(s)}</div>`).join('')}
          </div>`
        )
        .join('')}`;
  } catch (error) {
    body.className = '';
    body.innerHTML = `<div class="error">${esc(error.message)}</div>`;
  }
}

/** 作品页标签切换：chapters 用静态 DOM，其余按需拉数据渲染到 #work-panel。 */
/** 助手对话：自然语言改设定 / 伏笔 / 蓝图，并给出影响分析。 */
async function renderAssistant(panel, workId) {
  const QUICK = [
    '这本书现在有哪几个人物？他们的欲望和恐惧是什么？',
    '有哪些还没回收的伏笔？分别在哪个章节埋的？',
    '把主角的欲望改得更具体一点，改完告诉我影响了哪些章节。',
    '第1章的蓝图现在是什么？帮我补两条场景节拍。',
    '帮我重写第1章，让开头更抓人。',
  ];
  panel.innerHTML = `
    <div class="assistant-card">
      <div class="muted" style="font-size:12px;line-height:1.8">
        它会先读你的作品数据再动手；每次改完会告诉你影响了哪些章节。
      </div>
      <div id="as-quick" class="row" style="margin-top:10px;flex-wrap:wrap;gap:6px"></div>
      <div id="as-messages" class="assistant-messages"></div>
      <div id="as-impact" style="margin-top:10px"></div>
      <div class="row assistant-compose">
        <input id="as-input" placeholder="例如：把沈舟的欲望改成找回旧船" style="flex:1" />
        <button class="btn primary" id="as-send">发送</button>
      </div>
      <div id="as-msg" class="muted" style="margin-top:8px"></div>
    </div>`;

  const list = panel.querySelector('#as-messages');
  const input = panel.querySelector('#as-input');
  const sendBtn = panel.querySelector('#as-send');
  const msg = panel.querySelector('#as-msg');
  const impactBox = panel.querySelector('#as-impact');

  // 快捷提问
  const quick = panel.querySelector('#as-quick');
  for (const text of QUICK) {
    const chip = document.createElement('button');
    chip.className = 'btn small';
    chip.type = 'button';
    chip.textContent = text.length > 18 ? text.slice(0, 18) + '…' : text;
    chip.title = text;
    chip.addEventListener('click', () => {
      input.value = text;
      input.focus();
    });
    quick.appendChild(chip);
  }

  const bubble = (role, text, tools) => {
    const div = document.createElement('div');
    div.className = `chat-bubble ${role === 'user' ? 'chat-user' : 'chat-assistant'}`;
    div.textContent = text;
    if (tools && tools.length) {
      const t = document.createElement('div');
      t.className = 'chat-tools';
      t.textContent = tools.map((x) => `${x.ok ? '✓' : '✕'} ${x.name}`).join(' · ');
      div.appendChild(t);
    }
    list.appendChild(div);
    list.scrollTop = list.scrollHeight;
    return div;
  };

  /** 创建一条“正在生成”的助手气泡，返回更新句柄。 */
  const openStreamingBubble = () => {
    const div = document.createElement('div');
    div.className = 'chat-bubble chat-assistant';
    const toolsBox = document.createElement('div');
    toolsBox.className = 'chat-tool-live';
    const textBox = document.createElement('div');
    textBox.className = 'chat-text';
    const cursor = document.createElement('span');
    cursor.className = 'chat-cursor';
    cursor.textContent = '▍';
    textBox.appendChild(cursor);
    div.appendChild(toolsBox);
    div.appendChild(textBox);
    list.appendChild(div);
    list.scrollTop = list.scrollHeight;
    let text = '';
    const toolLines = new Map();
    return {
      text() {
        return text;
      },
      appendText(delta) {
        text += delta;
        textBox.textContent = text;
        textBox.appendChild(cursor);
        list.scrollTop = list.scrollHeight;
      },
      toolStart(name, args) {
        const line = document.createElement('div');
        line.className = 'chat-tool-line running';
        line.textContent = `⚙ 正在调用 ${name}${args ? ` · ${args}` : ''}`;
        toolsBox.appendChild(line);
        toolLines.set(name + '|' + (args || ''), line);
        list.scrollTop = list.scrollHeight;
      },
      toolEnd(name, args, ok, error) {
        const line = toolLines.get(name + '|' + (args || ''));
        if (line) {
          line.className = `chat-tool-line ${ok ? 'ok' : 'fail'}`;
          line.textContent = `${ok ? '✓' : '✕'} ${name}${ok ? '' : ` · ${error || '失败'}`}`;
        }
        list.scrollTop = list.scrollHeight;
      },
      finish(finalText, tools) {
        if (finalText && !text) textBox.textContent = finalText;
        else cursor.remove();
        if (tools && tools.length) {
          const t = document.createElement('div');
          t.className = 'chat-tools';
          t.textContent = tools.map((x) => `${x.ok ? '✓' : '✕'} ${x.name}`).join(' · ');
          div.appendChild(t);
        }
        list.scrollTop = list.scrollHeight;
      },
      error(message) {
        cursor.remove();
        const err = document.createElement('div');
        err.className = 'error';
        err.textContent = message;
        div.appendChild(err);
      },
    };
  };

  try {
    const { messages } = await api(`/api/works/${encodeURIComponent(workId)}/chat`);
    if (!messages.length) {
      const hint = document.createElement('div');
      hint.className = 'muted';
      hint.textContent = '可以直接说想改什么，或问这本书的任何设定。';
      list.appendChild(hint);
    }
    for (const m of messages) bubble(m.role, m.content, m.tools);
  } catch (error) {
    msg.className = 'error';
    msg.textContent = error.message;
  }

  const send = async () => {
    const text = input.value.trim();
    if (!text) return;
    bubble('user', text);
    input.value = '';
    sendBtn.disabled = true;
    msg.className = 'muted';
    msg.textContent = '';
    impactBox.innerHTML = '';
    const stream = openStreamingBubble();

    try {
      const res = await fetch(`/api/works/${encodeURIComponent(workId)}/chat`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken(),
          Accept: 'text/event-stream',
        },
        body: JSON.stringify({ text, stream: true }),
      });
      if (!res.ok) {
        let detail = '';
        try {
          const payload = await res.json();
          detail = payload && payload.error;
        } catch {
          /* 忽略 */
        }
        throw new Error(detail || `请求失败（${res.status}）`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finished = false;
      while (!finished) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split('\n\n');
        buffer = chunks.pop() ?? '';
        for (const chunk of chunks) {
          const line = chunk.split('\n').find((item) => item.startsWith('data: '));
          if (!line) continue;
          let event = null;
          try {
            event = JSON.parse(line.slice(6));
          } catch {
            continue;
          }
          if (event.type === 'text') stream.appendText(event.delta ?? '');
          else if (event.type === 'tool_start') stream.toolStart(event.name, event.args);
          else if (event.type === 'tool_end') stream.toolEnd(event.name, event.args, event.ok, event.error);
          else if (event.type === 'result') {
            stream.finish(stream.text(), event.tools);
            if (event.impact && event.impact.length) {
              impactBox.innerHTML = `<div class="card" style="margin-top:7px">
                <strong style="font-size:13px">以下章节可能需要联动修改</strong>
                <div class="muted" style="margin-top:6px;line-height:1.8">${event.impact.map((line) => `<div>· ${esc(line)}</div>`).join('')}</div>
              </div>`;
            }
          } else if (event.type === 'error') {
            stream.error(event.message || '生成失败');
          } else if (event.type === 'end') {
            finished = true;
          }
        }
      }
      msg.textContent = '';
    } catch (error) {
      stream.error(error.message);
    } finally {
      sendBtn.disabled = false;
    }
  };

  sendBtn.addEventListener('click', send);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(); }
  });
}

function showCheckIntro(kind) {
  const work = state.work;
  const chapters = state.chapters || [];
  const meta = {
    acceptance: { title: '连贯性验收', desc: '统计全书的目标兑现、AI 味、前文重复率、平均字数与未落地章节，给出分窗口指标。' },
    submission: { title: '交稿检查', desc: '检查缺正文/未定稿/字数偏差/未收伏笔，并给出读者视角（断章钩子、爽点、毒点、敏感词）。' },
    drift: { title: '漂移分析', desc: '分析人物、设定与节奏随章节的变化趋势，标出需要关注的漂移窗口。' },
  }[kind];
  if (!meta) return;
  const dialog = document.createElement('dialog');
  dialog.style.width = 'min(520px, 92vw)';
  dialog.innerHTML = `<h3>${meta.title}</h3>
    <p class="muted" style="line-height:1.8;margin:10px 0 16px">${meta.desc}</p>
    <div class="actions"><button class="btn" id="ci-cancel">取消</button><button class="btn primary" id="ci-run">开始检查</button></div>`;
  document.body.appendChild(dialog);
  dialog.showModal();
  dialog.querySelector('#ci-cancel').addEventListener('click', () => { dialog.close(); dialog.remove(); });
  dialog.querySelector('#ci-run').addEventListener('click', () => {
    dialog.close();
    dialog.remove();
    if (kind === 'acceptance') showAcceptance(work, chapters.length);
    else if (kind === 'drift') showDrift(work);
    else showSubmissionCheck(work.id);
  });
}

function renderCheckPanel(panel) {
  const work = state.work;
  const chapters = state.chapters || [];
  panel.innerHTML = `<div class="card">
    <strong>检查</strong>
    <div class="muted" style="margin-top:6px">连贯性验收、漂移分析、交稿检查与读者视角。</div>
    <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn" data-check="acceptance">连贯性验收</button>
      <button class="btn" data-check="drift">漂移分析</button>
      <button class="btn" data-check="submission">交稿检查</button>
    </div>
  </div>`;
  panel.querySelectorAll('[data-check]').forEach((btn) => btn.addEventListener('click', () => showCheckIntro(btn.dataset.check)));
}

async function renderPromptsPanel(panel, workId) {
  panel.innerHTML = `<div class="card muted">加载中…</div>`;
  try {
    const { prompts } = await api(`/api/works/${encodeURIComponent(workId)}/prompts`);
    panel.innerHTML = `<div class="card"><strong>角色提示词（${prompts.length}）</strong>
      <div class="muted" style="margin-top:6px">每个阶段的提示词可单独修改；【】标题和输出格式受保护，改动会被拒绝。</div>
      <div style="margin-top:10px">${prompts.map((p) => {
        const roleLabel = PROMPT_ROLE_LABELS[p.role] || p.role;
        return `<details style="margin-bottom:10px"><summary><strong>${esc(roleLabel)}</strong> <span class="muted">${p.version ? `第 ${p.version} 版` : '内置版本'}</span><div class="muted" style="margin-top:4px;font-size:12.5px">${esc(PROMPT_ROLE_DESCS[p.role] || '')}</div></summary>
        <textarea data-prompt-role="${esc(p.role)}" spellcheck="false" style="width:100%;min-height:40vh;margin-top:8px;padding:12px;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:13px;line-height:1.5;white-space:pre-wrap">${esc(p.content)}</textarea>
        <div style="margin-top:8px;display:flex;gap:8px"><button class="btn small" data-save-prompt="${esc(p.role)}">保存</button><button class="btn small danger" data-reset-prompt="${esc(p.role)}">恢复默认</button></div></details>`;
      }).join('')}</div></div>`;
    panel.onclick = async (event) => {
      const saveBtn = event.target.closest('[data-save-prompt]');
      if (saveBtn) {
        const role = saveBtn.dataset.savePrompt;
        const roleLabel = PROMPT_ROLE_LABELS[role] || role;
        const area = panel.querySelector(`textarea[data-prompt-role="${role}"]`);
        if (!area) return;
        try {
          await api(`/api/works/${encodeURIComponent(workId)}/prompts/${encodeURIComponent(role)}`, { method: 'PUT', body: { content: area.value } });
          toast(`「${roleLabel}」提示词已保存`, 'ok');
        } catch (error) {
          alert('保存失败：' + (error.message || error));
        }
        return;
      }
      const resetBtn = event.target.closest('[data-reset-prompt]');
      if (resetBtn) {
        const role = resetBtn.dataset.resetPrompt;
        const roleLabel = PROMPT_ROLE_LABELS[role] || role;
        if (!confirm(`恢复「${roleLabel}」为内置默认提示词？`)) return;
        try {
          await api(`/api/works/${encodeURIComponent(workId)}/prompts/${encodeURIComponent(role)}/reset`, { method: 'POST', body: {} });
          toast(`「${roleLabel}」已恢复默认`, 'ok');
          await renderPromptsPanel(panel, workId);
        } catch (error) {
          alert('恢复失败：' + (error.message || error));
        }
        return;
      }
    };
  } catch (error) {
    panel.innerHTML = `<div class="card"><div class="error">${esc(error.message)}</div></div>`;
  }
}

async function showWorkPanel(tab) {
  const panel = document.getElementById('work-panel');
  if (!panel) return;
  const normalized = normalizeWorkTab(tab);
  if (normalized === 'outline') {
    const rail = document.getElementById('chapter-tree');
    if (rail) rail.innerHTML = '<div class="chapter-tree-head"><span>大纲导航</span></div><div class="tree-empty">加载中…</div>';
  } else {
    restoreChapterRail();
  }
  const staticPanels = document.querySelectorAll('[data-panel="chapters"]');
  const showStatic = normalized === 'writing';
  for (const node of staticPanels) node.classList.toggle('hidden', !showStatic);
  if (showStatic) {
    panel.innerHTML = '';
    return;
  }
  if (normalized === 'assistant') {
    panel.innerHTML = '';
    return;
  }
  const workId = state.workId;
  panel.innerHTML = `<div class="card muted">加载中…</div>`;
  try {
    if (normalized === 'story') {
      await renderCreationPanel(panel, workId);
      return;
    }

    if (normalized === 'outline') {
      await renderOutlinePanel(panel, workId);
      return;
    }

    if (normalized === 'library') {
      await renderLibraryTabPanel(panel, workId);
      return;
    }

    if (normalized === 'references') {
      await renderReferencePanel(panel, workId);
      return;
    }

    if (normalized === 'check') {
      renderCheckPanel(panel);
      return;
    }

    if (normalized === 'prompts') {
      await renderPromptsPanel(panel, workId);
      return;
    }

    if (normalized === 'tasks') {
      await renderTasksPanel(panel, workId);
      return;
    }
  } catch (error) {
    panel.innerHTML = `<div class="card"><div class="error">${esc(error.message)}</div></div>`;
  }
}

const CREATION_STAGE_LABELS = {
  idea: '创作立项',
  story_design: '故事设计',
  book_route: '全书路线',
  opening_prep: '开篇准备',
  opening_trial: '开篇试写',
  serialization: '连载推进',
  volume_review: '卷末复盘',
  finale: '终局筹备',
  completed: '完本归档',
};

function nextCreationStage(stage) {
  return {
    idea: 'story_design',
    story_design: 'book_route',
    book_route: 'opening_prep',
    opening_prep: 'serialization',
    opening_trial: 'opening_trial',
    serialization: 'serialization',
    volume_review: 'volume_review',
    finale: 'finale',
    completed: null,
  }[stage] || null;
}

async function renderCreationPanel(panel, workId) {
  const [{ lifecycle }, { policies }, { proposals }, completion] = await Promise.all([
    api(`/api/works/${encodeURIComponent(workId)}/lifecycle`),
    api(`/api/works/${encodeURIComponent(workId)}/decision-policies`),
    api(`/api/works/${encodeURIComponent(workId)}/proposals`),
    api(`/api/works/${encodeURIComponent(workId)}/completion`).catch(() => ({ report: null })),
  ]);
  const stageLabel = CREATION_STAGE_LABELS[lifecycle.stage] || lifecycle.stage;
  const targetStage = nextCreationStage(lifecycle.stage);
  const pending = proposals.filter((item) => item.status === 'pending');
  const recent = proposals.filter((item) => item.status !== 'pending').slice(0, 8);
  const policyLabels = {
    auto: '自动采用（默认）',
    wait_accept: '等待，超时接受',
    wait_reject: '等待，超时拒绝',
  };
  panel.innerHTML = `
    <div class="card">
      <div class="row" style="justify-content:space-between;align-items:flex-start;gap:12px">
        <div>
          <div class="hero-kicker">当前阶段</div>
          <strong style="font-size:18px">${esc(stageLabel)}</strong>
          <div class="muted" style="margin-top:5px">${esc(lifecycle.nextAction || '')}</div>
        </div>
        <div class="row" style="gap:6px;flex-wrap:wrap;justify-content:flex-end">
          ${targetStage ? `<button class="btn primary small" id="lifecycle-generate">生成${esc(CREATION_STAGE_LABELS[targetStage])}候选</button>` : ''}
          ${lifecycle.stage === 'opening_prep' ? `<button class="btn small" id="lifecycle-open-trial">进入开篇试写</button>` : ''}
          <button class="btn small" id="reader-review">读者体验检查</button>
          <button class="btn small" id="lifecycle-review">完本检查</button>
        </div>
      </div>
      ${lifecycle.blockers?.length ? `<div class="error" style="margin-top:10px">${lifecycle.blockers.map(esc).join('；')}</div>` : ''}
    </div>
    ${pending.length ? `<div class="card"><strong>待确认候选（${pending.length}）</strong>
      ${pending.map((item) => `<div style="border-top:1px solid var(--line);padding:10px 0;margin-top:8px">
        <div class="row" style="justify-content:space-between;gap:8px">
          <span>${esc(DECISION_STEP_LABELS[item.step] || item.step)} · ${esc(item.chapterId || '作品级')}</span>
          <span class="muted">${item.deadlineAt ? `截止 ${fmtTime(item.deadlineAt)}` : '无等待'}</span>
        </div>
        <pre class="muted" style="white-space:pre-wrap;max-height:150px;overflow:auto;font-size:12px">${esc(JSON.stringify(item.effect, null, 2))}</pre>
        <div class="actions"><button class="btn small" data-proposal-reject="${esc(item.id)}">拒绝</button><button class="btn small primary" data-proposal-accept="${esc(item.id)}">采用</button></div>
      </div>`).join('')}
    </div>` : ''}
    <div class="card">
      <div class="row" style="justify-content:space-between"><strong>剧情承诺（${lifecycle.promises.length}）</strong><button class="btn small" id="promise-add">添加承诺</button></div>
      <div class="muted" style="margin:8px 0 4px">完本不看写了多少章，只看主线、终局和人物选择是否有正文证据。</div>
      ${lifecycle.promises.map((item) => `<div class="row" style="justify-content:space-between;gap:10px;border-top:1px solid var(--line);padding:8px 0">
        <span><b>${esc(item.title)}</b><br /><span class="muted">${esc(item.kind)} · ${esc(item.description)}</span></span>
        <span class="row" style="gap:6px;align-items:center"><span class="muted">${esc(item.status)}${item.targetChapter ? ` · 第${item.targetChapter}章` : ''}</span>${item.status === 'open' ? `<button class="btn small" data-promise-fulfill="${esc(item.id)}">标记兑现</button>` : ''}</span>
      </div>`).join('') || '<div class="muted">暂无承诺。开书前要明确终局会回答什么。</div>'}
    </div>
    <div class="card">
      <strong>采用策略</strong>
      <div class="muted" style="margin-top:5px">默认关键步骤等待 10 分钟，超时采用仍有效且通过硬校验的候选。</div>
      <div style="margin-top:10px;display:grid;gap:7px">
        ${policies.map((item) => `<div class="row" style="justify-content:space-between;gap:12px;align-items:center">
          <span style="min-width:0">
            <strong style="font-size:13px">${esc(DECISION_STEP_LABELS[item.step] || item.step)}</strong>
            <span class="muted" style="display:block;font-size:12px;line-height:1.5;margin-top:2px">${esc(DECISION_STEP_DESCS[item.step] || '')}</span>
          </span>
          <select data-policy-step="${esc(item.step)}" style="min-width:180px">
            ${Object.entries(policyLabels).map(([value, label]) => `<option value="${value}"${item.mode === value ? ' selected' : ''}>${label}</option>`).join('')}
          </select>
        </div>`).join('')}
      </div>
    </div>
    <div class="card">
      <strong>最近决策</strong>
      ${recent.map((item) => `<div class="row" style="justify-content:space-between;gap:8px;border-top:1px solid var(--line);padding:7px 0">
        <span>${esc(DECISION_STEP_LABELS[item.step] || item.step)}</span><span class="muted">${esc(item.status === 'accepted' ? '已采用' : item.status === 'rejected' ? '已拒绝' : item.status === 'pending' ? '待确认' : item.status)} · ${esc(item.decisionSource === 'timeout_accept' ? '超时接受' : item.decisionSource === 'timeout_reject' ? '超时拒绝' : item.decisionSource === 'auto' ? '自动采用' : item.decisionSource || '')}</span>
      </div>`).join('') || '<div class="muted">暂无</div>'}
    </div>
    <div id="completion-report"></div>`;

  panel.querySelector('#lifecycle-generate')?.addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    btn.disabled = true;
    btn.textContent = '生成中…';
    try {
      const result = await api(`/api/works/${encodeURIComponent(workId)}/lifecycle/generate`, {
        method: 'POST',
        body: { stage: targetStage, authorInput: '' },
      });
      toast(result.proposalStatus === 'accepted' ? '候选已自动采用' : '候选已生成，等待确认', 'ok');
      await showWorkPanel('story');
    } catch (error) {
      btn.disabled = false;
      btn.textContent = '重新生成';
      alert('生成失败：' + (error.message || error));
    }
  });
  panel.querySelector('#lifecycle-open-trial')?.addEventListener('click', async () => {
    await api(`/api/works/${encodeURIComponent(workId)}/lifecycle/stage`, {
      method: 'PATCH',
      body: { stage: 'opening_trial' },
    });
    await showWorkPanel('story');
  });
  panel.querySelector('#reader-review')?.addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    btn.disabled = true;
    btn.textContent = '审阅中…';
    try {
      const result = await api(`/api/works/${encodeURIComponent(workId)}/reader-review`, {
        method: 'POST',
        body: { authorFocus: '开篇抓手、人物主动性、冲突升级、阶段兑现' },
      });
      toast(`读者体验候选已生成：${result.review?.findings?.length || 0} 条发现`, 'ok');
      await showWorkPanel('story');
    } catch (error) {
      alert('审阅失败：' + (error.message || error));
      btn.disabled = false;
      btn.textContent = '读者体验检查';
    }
  });
  panel.querySelector('#lifecycle-review')?.addEventListener('click', () => {
    const report = completion.report;
    panel.querySelector('#completion-report').innerHTML = `<div class="card"><strong>完本检查：${report?.ready ? '通过' : '未通过'}</strong>
      <div class="muted" style="margin-top:5px">正式章节 ${report?.chapters?.canonical || 0}/${report?.chapters?.total || 0}；承诺 ${report?.promises?.fulfilled || 0} 已兑现，${report?.promises?.open || 0} 未处理；伏笔 ${report?.foreshadows?.open || 0} 未处理。</div>
      ${(report?.blockers || []).map((item) => `<div class="error" style="margin-top:6px">${esc(item.code)} · ${esc(item.message)}</div>`).join('')}
      ${report?.ready ? '<div class="actions"><button class="btn primary" id="completion-adopt">冻结为完本版本</button></div>' : ''}
    </div>`;
    panel.querySelector('#completion-adopt')?.addEventListener('click', async () => {
      if (!confirm('完本后普通续写会被冻结。确认归档？')) return;
      try {
        await api(`/api/works/${encodeURIComponent(workId)}/completion/adopt`, {
          method: 'POST',
          body: { confirm: true },
        });
        toast('作品已完本归档', 'ok');
        await showWorkPanel('story');
      } catch (error) {
        alert('归档失败：' + (error.message || error));
      }
    });
  });
  panel.querySelectorAll('[data-proposal-accept],[data-proposal-reject]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const accept = btn.hasAttribute('data-proposal-accept');
      const id = btn.dataset.proposalAccept || btn.dataset.proposalReject;
      btn.disabled = true;
      try {
        const result = await api(`/api/works/${encodeURIComponent(workId)}/proposals/${encodeURIComponent(id)}/decide`, {
          method: 'POST',
          body: { accept },
        });
        if (!accept || result.status === 'accepted') toast(accept ? '已采用候选' : '已拒绝候选', 'ok');
        else toast('候选采用失败：' + JSON.stringify(result.result), 'error');
        await showWorkPanel('story');
      } catch (error) {
        alert('处理失败：' + (error.message || error));
      }
    });
  });
  panel.querySelectorAll('[data-policy-step]').forEach((select) => {
    select.addEventListener('change', async () => {
      try {
        await api(`/api/works/${encodeURIComponent(workId)}/decision-policies/${encodeURIComponent(select.dataset.policyStep)}`, {
          method: 'PUT',
          body: { mode: select.value },
        });
        toast('策略已保存', 'ok');
      } catch (error) {
        alert('保存策略失败：' + (error.message || error));
      }
    });
  });
  panel.querySelectorAll('[data-promise-fulfill]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const quote = prompt('粘贴正文中的兑现证据（逐字引用一句）');
      if (!quote) return;
      try {
        await api(`/api/works/${encodeURIComponent(workId)}/promises/${encodeURIComponent(btn.dataset.promiseFulfill)}`, {
          method: 'PATCH',
          body: { status: 'fulfilled', evidence: [{ quote }] },
        });
        toast('承诺已标记兑现', 'ok');
        await showWorkPanel('story');
      } catch (error) {
        alert('更新失败：' + (error.message || error));
      }
    });
  });
  panel.querySelector('#promise-add')?.addEventListener('click', async () => {
    const title = prompt('承诺标题，例如：查清父亲旧船失踪');
    if (!title) return;
    const description = prompt('承诺说明：最终要怎样兑现？');
    if (!description) return;
    const kind = prompt('类型：mainline / ending / character_arc / mystery / foreshadow / open_ending', 'mainline');
    if (!kind) return;
    await api(`/api/works/${encodeURIComponent(workId)}/promises`, {
      method: 'POST',
      body: { kind, title, description },
    });
    await showWorkPanel('story');
  });
}

async function renderReferencePanel(panel, workId) {
  const { sources } = await api(`/api/works/${encodeURIComponent(workId)}/references`);
  panel.innerHTML = `
    <div class="card">
      <div class="row" style="justify-content:space-between;align-items:flex-start;gap:10px">
        <div><strong>参考素材（${sources.length}）</strong><div class="muted">只拆解剧情、人物、对白、叙述和节奏方法，不把参考原文当故事事实。</div></div>
        <div class="row" style="gap:6px"><button class="btn small" id="ref-rebuild">重建语义索引</button><button class="btn primary small" id="ref-add">导入参考</button></div>
      </div>
    </div>
    ${sources.map((source) => `<div class="card">
      <div class="row" style="justify-content:space-between"><strong>${esc(source.title)}</strong><span class="muted">${esc(source.rights)} · ${source.chapterCount} 段 · ${source.rawRetained ? '保留原文' : '仅保留分析'}</span></div>
      ${source.insights.map((item) => `<div style="border-top:1px solid var(--line);padding:8px 0">
        <div class="row" style="justify-content:space-between;gap:8px">
          <span><span class="muted">[${esc(item.dimension)}]</span> ${esc(item.rule)}</span>
          <span class="row" style="gap:6px">
            <label class="muted"><input type="checkbox" data-ref-enabled="${esc(item.id)}"${item.enabled ? ' checked' : ''} /> 启用</label>
            <select data-ref-weight="${esc(item.id)}" title="参考权重" style="width:72px">
              ${[0.3,0.5,0.8,1].map((value) => `<option value="${value}"${Math.abs(Number(item.weight) - value) < 0.05 ? ' selected' : ''}>${value}</option>`).join('')}
            </select>
          </span>
        </div>
        <div class="muted" style="font-size:12px;margin-top:4px">证据：${esc(item.evidenceQuote)} ${item.evidenceLocation ? `（${esc(item.evidenceLocation)}）` : ''}</div>
      </div>`).join('')}
    </div>`).join('') || '<div class="card muted">还没有参考素材。</div>'}`;

  panel.querySelector('#ref-rebuild')?.addEventListener('click', async (event) => {
    event.currentTarget.disabled = true;
    try {
      const result = await api(`/api/works/${encodeURIComponent(workId)}/semantic/rebuild`, { method: 'POST' });
      toast(`索引完成：${result.chapters} 章 / ${result.digests} 摘要（${result.model}${result.degraded ? '，已降级' : ''}）`, 'ok');
    } catch (error) {
      alert('重建失败：' + (error.message || error));
    } finally {
      event.currentTarget.disabled = false;
    }
  });
  panel.querySelector('#ref-add')?.addEventListener('click', () => showReferenceImport(workId));
  panel.querySelectorAll('[data-ref-enabled]').forEach((input) => {
    input.addEventListener('change', async () => {
      try {
        await api(`/api/works/${encodeURIComponent(workId)}/references/insights/${encodeURIComponent(input.dataset.refEnabled)}`, {
          method: 'PATCH',
          body: { enabled: input.checked },
        });
      } catch (error) {
        alert('更新参考规则失败：' + (error.message || error));
      }
    });
  });
  panel.querySelectorAll('[data-ref-weight]').forEach((select) => {
    select.addEventListener('change', async () => {
      try {
        await api(`/api/works/${encodeURIComponent(workId)}/references/insights/${encodeURIComponent(select.dataset.refWeight)}`, {
          method: 'PATCH',
          body: { weight: Number(select.value) },
        });
      } catch (error) {
        alert('更新参考权重失败：' + (error.message || error));
      }
    });
  });
}

function showReferenceImport(workId) {
  const dialog = document.createElement('dialog');
  dialog.style.width = 'min(760px,96vw)';
  dialog.innerHTML = `<h3>导入参考素材</h3>
    <label class="field"><span>来源标题</span><input name="title" placeholder="例如：我的旧稿 / 已购写作教程" /></label>
    <div class="row">
      <label class="field" style="flex:1"><span>权属</span><select name="rights"><option value="owned">本人作品</option><option value="authorized">已获授权</option><option value="third_party">第三方参考（只留分析）</option></select></label>
      <label class="field" style="flex:1"><span>格式</span><select name="format"><option value="txt">TXT</option><option value="md">Markdown</option></select></label>
    </div>
    <label class="field"><span>文件（TXT / Markdown，可选）</span><input name="file" type="file" accept=".txt,.md,text/plain,text/markdown" /></label>
    <label class="field"><span>参考文本</span><textarea name="text" style="min-height:220px" placeholder="至少 60 字。长文本会按章节拆解。"></textarea></label>
    <div class="muted">拆解维度：
      <label><input type="checkbox" name="dim" value="plot" checked /> 剧情</label>
      <label><input type="checkbox" name="dim" value="narrative" checked /> 叙述</label>
      <label><input type="checkbox" name="dim" value="dialogue" checked /> 对白</label>
      <label><input type="checkbox" name="dim" value="character" checked /> 人物</label>
      <label><input type="checkbox" name="dim" value="pacing" checked /> 节奏</label>
    </div>
    <div class="actions"><button class="btn" id="ref-cancel">取消</button><button class="btn primary" id="ref-submit">分析并保存</button></div>`;
  document.body.appendChild(dialog);
  dialog.showModal();
  const close = () => { dialog.close(); dialog.remove(); };
  dialog.querySelector('#ref-cancel').addEventListener('click', close);
  dialog.querySelector('[name="file"]').addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    dialog.querySelector('[name="text"]').value = await file.text();
    if (!dialog.querySelector('[name="title"]').value) {
      dialog.querySelector('[name="title"]').value = file.name.replace(/\.(txt|md)$/i, '');
    }
    dialog.querySelector('[name="format"]').value = /\.md$/i.test(file.name) ? 'md' : 'txt';
  });
  dialog.querySelector('#ref-submit').addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      const dimensions = [...dialog.querySelectorAll('[name="dim"]:checked')].map((item) => item.value);
      const result = await api(`/api/works/${encodeURIComponent(workId)}/references`, {
        method: 'POST',
        body: {
          title: dialog.querySelector('[name="title"]').value,
          rights: dialog.querySelector('[name="rights"]').value,
          format: dialog.querySelector('[name="format"]').value,
          text: dialog.querySelector('[name="text"]').value,
          dimensions,
        },
      });
      close();
      toast(`已拆解 ${result.insights} 条规则${result.rawRetained ? '' : '；第三方原文已丢弃'}`, 'ok');
      await showWorkPanel('references');
    } catch (error) {
      btn.disabled = false;
      alert('导入失败：' + (error.message || error));
    }
  });
}

const OUTLINE_STAGE_KEYS = ['story_design', 'book_route', 'opening_prep', 'serialization', 'finale'];

function outlineStageNotes(workId) {
  try {
    return JSON.parse(localStorage.getItem(`novel-forge.outline-stage-notes.${workId}`) || '{}');
  } catch {
    return {};
  }
}

function saveOutlineStageNote(workId, stage, text) {
  const notes = outlineStageNotes(workId);
  notes[stage] = text;
  localStorage.setItem(`novel-forge.outline-stage-notes.${workId}`, JSON.stringify(notes));
}

function outlineStageLabel(stage) {
  return CREATION_STAGE_LABELS[stage] || stage;
}

/** 大纲：章节蓝图 + 章纲概览 */
async function renderOutlinePanel(panel, workId) {
  const [{ chapters }, { entries }, facts, { entities }, graphRes, settings, { lifecycle }] = await Promise.all([
    api(`/api/works/${encodeURIComponent(workId)}/chapters`),
    api(`/api/works/${encodeURIComponent(workId)}/library`).catch(() => ({ entries: [] })),
    api(`/api/works/${encodeURIComponent(workId)}/facts`).catch(() => ({ foreshadows: [], timeline: [], digests: [] })),
    api(`/api/works/${encodeURIComponent(workId)}/entities`).catch(() => ({ entities: [] })),
    api(`/api/works/${encodeURIComponent(workId)}/graph`).catch(() => ({ relations: [], timeline: [], arcs: [] })),
    api(`/api/works/${encodeURIComponent(workId)}/settings`).catch(() => ({ hardRules: [] })),
    api(`/api/works/${encodeURIComponent(workId)}/lifecycle`).catch(() => ({ lifecycle: null })),
  ]);
  renderOutlineRail(workId, lifecycle, chapters);
  // 建索引：实体名 -> 条目；伏笔按埋设/回收章节归组；章摘要按章归组
  const entityByName = new Map();
  for (const item of entries || []) {
    if (item.kind === 'foreshadow') continue;
    entityByName.set(item.name, item);
  }
  const foreshadowByChapter = new Map();
  for (const f of facts.foreshadows || []) {
    for (const idx of [f.setupAt, f.payoffAt]) {
      if (!idx) continue;
      const list = foreshadowByChapter.get(idx) || [];
      list.push(f);
      foreshadowByChapter.set(idx, list);
    }
  }
  const digestByChapter = new Map();
  for (const d of facts.digests || []) digestByChapter.set(d.chapterIdx, d.content);
  const graph = graphRes || { relations: [], timeline: [], arcs: [] };
  const archiveCache = new Map();
  const outlineArchiveEntries = (key) => {
    if (!archiveCache.has(key)) archiveCache.set(key, archiveEntries(key, entities || [], facts, graph, settings || {}));
    return archiveCache.get(key);
  };

  const rows = await Promise.all(
    chapters.slice(0, 60).map(async (chapter) => {
      let blueprint = null;
      try {
        const res = await api(`/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(chapter.chapterId)}/blueprint`);
        blueprint = res.blueprint;
      } catch {
        blueprint = null;
      }
      return { chapter, blueprint };
    })
  );

  const lastIdx = chapters.length ? Math.max(...chapters.map((chapter) => Number(chapter.idx) || 0)) : 0;
  const activeOutlineStage = OUTLINE_STAGE_KEYS.includes(lifecycle?.stage)
    ? lifecycle.stage
    : 'story_design';
  let stageNotes = { ...outlineStageNotes(workId), ...(settings?.stageNotes || {}) };
  const stageOptions = OUTLINE_STAGE_KEYS.map(
    (key) =>
      `<option value="${key}"${key === activeOutlineStage ? ' selected' : ''}>${esc(outlineStageLabel(key))}</option>`
  ).join('');
  const consoleHtml = `<div class="card outline-console" id="outline-stage-console" data-outline-console-stage="${esc(activeOutlineStage)}">
    <div class="row" style="justify-content:space-between;align-items:flex-start;gap:10px">
      <div><strong>阶段设定</strong><div class="muted" style="margin-top:4px">当前阶段：${esc(outlineStageLabel(lifecycle?.stage || 'story_design'))}</div></div>
      <span class="muted" style="font-size:12px">每个阶段的设定会随一键生成一起交给 AI</span>
    </div>
    <div class="row" style="margin-top:12px;align-items:flex-end">
      <label class="field" style="flex:0 1 220px"><span>要编辑的阶段</span><select id="outline-stage-select">${stageOptions}</select></label>
      <button class="btn primary small" id="outline-stage-generate">AI 生成此阶段</button>
      <button class="btn small" id="outline-stage-work">修改作品基础设定</button>
    </div>
    <label class="field" style="margin-top:10px"><span>本阶段设定与作者意见</span><textarea id="outline-stage-note" style="min-height:96px" placeholder="例如：故事设计阶段要保留的现实感、主角缺陷、终局承诺；全书路线阶段的分卷节奏和必须兑现的冲突。">${esc(stageNotes[activeOutlineStage] || '')}</textarea></label>
    <div class="row" style="margin-top:8px"><button class="btn small" id="outline-stage-save">保存阶段设定</button><span id="outline-stage-msg" class="muted"></span></div>
  </div>
  <div class="card outline-console" id="outline-plan-console">
    <div class="row" style="justify-content:space-between;align-items:flex-start;gap:10px">
      <div><strong>一键分段规划</strong><div class="muted" style="margin-top:4px">从第 ${lastIdx + 1} 章开始，分段生成可编辑的小说蓝图</div></div>
      <span class="muted" style="font-size:12px">落地的是章纲与蓝图，不直接写正文</span>
    </div>
    <div class="row" style="margin-top:12px;align-items:flex-end">
      <label class="field" style="flex:0 1 220px"><span>规划范围</span><select id="outline-plan-mode"><option value="chapters">后续 X 章</option><option value="ending">到大结局</option></select></label>
      <label class="field" style="flex:0 1 180px"><span id="outline-plan-count-label">后续章数</span><input id="outline-plan-count" type="number" min="1" max="5000" value="10" /></label>
    </div>
    <label class="field" style="margin-top:10px"><span>后续剧情走向建议与意见</span><textarea id="outline-plan-guidance" style="min-height:86px" placeholder="例如：下一段先收掉旧船线，减少新增人物；第 20 章前完成第一次反转；主角每次接近真相都要付出代价。"></textarea></label>
    <div class="row" style="margin-top:8px"><button class="btn primary" id="outline-plan-run">一键分段规划</button><span id="outline-plan-progress" class="muted"></span></div>
  </div>`;

  panel.innerHTML = consoleHtml + (rows.length ? rows
    .map(({ chapter, blueprint }) => {
      const entityGroups = new Map();
      for (const e of blueprint?.entities || []) {
        const matched = entityByName.get(e.name);
        const kind = matched ? matched.kind : (e.kind || 'character');
        const label = ARCHIVE_CATEGORIES[kind]?.label || '实体';
        const list = entityGroups.get(label) || [];
        list.push(
          `<button class="dim-chip" data-outline-entity="${esc(e.name)}" data-outline-kind="${esc(kind)}" title="查看${esc(label)}树的初始、变化与当前">${esc(e.name)}${e.role ? `<span class="dim-chip-role">${esc(e.role)}</span>` : ''}</button>`
        );
        entityGroups.set(label, list);
      }
      const entityChips = [...entityGroups.entries()]
        .map(
          ([label, chips]) =>
            `<div class="outline-chip-group"><span class="outline-chip-group-label">${esc(label)}</span><div class="dim-row">${chips.join('')}</div></div>`
        )
        .join('');
      const fsList = foreshadowByChapter.get(chapter.idx) || [];
      const fsGroups = new Map();
      for (const f of fsList) {
        const label = f.status === 'paid' ? '已收' : f.status === 'dropped' ? '已弃' : '未收';
        const list = fsGroups.get(label) || [];
        list.push(
          `<button class="dim-chip fs" data-outline-foreshadow="${esc(f.code)}" title="${esc(f.note || '')}">${esc(f.code)}</button>`
        );
        fsGroups.set(label, list);
      }
      const fsChips = [...fsGroups.entries()]
        .map(
          ([label, chips]) =>
            `<div class="outline-chip-group"><span class="outline-chip-group-label">${esc(label)}</span><div class="dim-row">${chips.join('')}</div></div>`
        )
        .join('');
      const digest = digestByChapter.get(chapter.idx);
      return `<div class="card outline-card" data-chapter="${esc(chapter.chapterId)}" data-outline-idx="${chapter.idx}">
        <div class="row" style="justify-content:space-between;align-items:center">
          <strong>${esc(chapterHeadingText(chapter.idx, chapter.title))}</strong>
          <div class="row" style="gap:6px">
            ${statusTag(chapter.status)}
            <button class="btn small" data-jump-chapter="${esc(chapter.chapterId)}">写作</button>
          </div>
        </div>
        <div class="outline-goal">${esc(blueprint?.goal || '（还没有本章蓝图）')}</div>
        ${entityChips ? `<details class="outline-fold"><summary>出场 <span class="outline-fold-count">${blueprint.entities.length}</span></summary><div class="outline-fold-body">${entityChips}</div></details>` : ''}
        ${fsChips ? `<details class="outline-fold"><summary>伏笔 <span class="outline-fold-count">${fsList.length}</span></summary><div class="outline-fold-body">${fsChips}</div></details>` : ''}
        ${blueprint?.beats?.length ? `<details class="outline-fold"><summary>场景节拍 <span class="outline-fold-count">${blueprint.beats.length}</span></summary><ol class="outline-fold-body outline-beats">${blueprint.beats.map((b) => `<li>${esc(b)}</li>`).join('')}</ol></details>` : ''}
        ${digest ? `<button class="outline-digest-btn" type="button" data-outline-digest="${esc(chapter.idx)}"><span>章摘要</span><span>弹窗查看 →</span></button>` : ''}
        <div class="muted" style="margin-top:8px">${fmtNum(chapter.words)} 字</div>
      </div>`;
    })
    .join('') : '<div class="card empty">还没有章节。先用上面的「一键分段规划」生成章纲和蓝图。</div>');

  panel.onclick = (event) => {
    const entityBtn = event.target.closest('[data-outline-entity]');
    if (entityBtn) {
      const name = entityBtn.dataset.outlineEntity;
      const kind = entityBtn.dataset.outlineKind || 'character';
      const label = ARCHIVE_CATEGORIES[kind]?.label || '实体';
      const entry =
        outlineArchiveEntries(kind).find((item) => item.name === name) ||
        {
          name,
          history: [
            {
              chapterIdx: 0,
              field: '档案',
              value: entries.find((item) => item.name === name)?.summary || '暂无档案记录',
            },
          ],
          relations: [],
          notes: [],
        };
      showArchiveHistoryDialog(entry, label);
      return;
    }
    const fsBtn = event.target.closest('[data-outline-foreshadow]');
    if (fsBtn) {
      const code = fsBtn.dataset.outlineForeshadow;
      const fact = (facts.foreshadows || []).find((item) => item.code === code);
      const entry =
        outlineArchiveEntries('foreshadow').find((item) => item.name === code) ||
        {
          name: code,
          history: [
            {
              chapterIdx: fact?.setupAt || 0,
              field: '伏笔流转',
              value: `埋设：${fact?.setupDescription || fact?.note || '正文埋下线索'}`,
            },
            ...(fact?.payoffAt
              ? [{
                  chapterIdx: fact.payoffAt,
                  field: '伏笔流转',
                  value: `回收：${fact?.payoffDescription || '正文完成回收'}`,
                }]
              : []),
          ],
          relations: [],
          notes: fact?.note ? [fact.note] : [],
        };
      showArchiveHistoryDialog(entry, '伏笔');
      return;
    }
    const chapterBtn = event.target.closest('[data-jump-chapter]');
    if (chapterBtn) {
      window.location.hash = `#/work/${encodeURIComponent(workId)}/write?chapterId=${encodeURIComponent(chapterBtn.dataset.jumpChapter)}`;
      toast('写作页在 App 端提供；Web 端可先用助手改写本章。', 'info');
      return;
    }
    const digestBtn = event.target.closest('[data-outline-digest]');
    if (digestBtn) {
      const idx = Number(digestBtn.dataset.outlineDigest);
      const row = rows.find((item) => item.chapter.idx === idx);
      const digest = digestByChapter.get(idx);
      if (row && digest) showOutlineDigestDialog(row.chapter, digest);
    }
  };

  const stageSelect = panel.querySelector('#outline-stage-select');
  const stageNote = panel.querySelector('#outline-stage-note');
  const stageMsg = panel.querySelector('#outline-stage-msg');
  const stageConsole = panel.querySelector('#outline-stage-console');
  const syncStageEditor = () => {
    if (!stageSelect || !stageNote) return;
    const stage = stageSelect.value;
    stageNote.value = stageNotes[stage] || '';
    if (stageConsole) stageConsole.dataset.outlineConsoleStage = stage;
    if (stageMsg) stageMsg.textContent = '';
  };
  stageSelect?.addEventListener('change', syncStageEditor);
  panel.querySelector('#outline-stage-save')?.addEventListener('click', async () => {
    if (!stageSelect || !stageNote) return;
    const stage = stageSelect.value;
    stageNotes[stage] = stageNote.value;
    saveOutlineStageNote(workId, stage, stageNote.value);
    try {
      await api(`/api/works/${encodeURIComponent(workId)}/settings`, {
        method: 'PUT',
        body: { stageNotes },
      });
      if (stageMsg) stageMsg.textContent = '已保存本阶段设定';
      toast('阶段设定已保存到作品', 'ok');
    } catch (error) {
      if (stageMsg) stageMsg.textContent = `保存失败：${error.message || error}`;
    }
  });
  panel.querySelector('#outline-stage-work')?.addEventListener('click', () => {
    if (state.work) showWorkSettings(state.work);
  });
  panel.querySelector('#outline-stage-generate')?.addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    if (!stageSelect || !stageNote) return;
    const stage = stageSelect.value;
    const authorInput = stageNote.value.trim();
    stageNotes[stage] = authorInput;
    saveOutlineStageNote(workId, stage, authorInput);
    btn.disabled = true;
    if (stageMsg) stageMsg.textContent = `正在生成${outlineStageLabel(stage)}…`;
    try {
      await api(`/api/works/${encodeURIComponent(workId)}/settings`, {
        method: 'PUT',
        body: { stageNotes },
      });
      const result = await api(`/api/works/${encodeURIComponent(workId)}/lifecycle/generate`, {
        method: 'POST',
        body: { stage, authorInput, chapterIdx: lastIdx + 1 },
      });
      const adopted = result.proposalStatus === 'accepted';
      if (stageMsg) stageMsg.textContent = adopted ? '候选已自动采用' : '候选已生成，等待确认';
      toast(`${outlineStageLabel(stage)}${adopted ? '已生成并采用' : '候选已生成'}`, 'ok');
      await renderOutlinePanel(panel, workId);
    } catch (error) {
      if (stageMsg) stageMsg.textContent = `生成失败：${error.message || error}`;
    } finally {
      btn.disabled = false;
    }
  });

  const planMode = panel.querySelector('#outline-plan-mode');
  const planCount = panel.querySelector('#outline-plan-count');
  const planCountLabel = panel.querySelector('#outline-plan-count-label');
  const planGuidance = panel.querySelector('#outline-plan-guidance');
  const planProgress = panel.querySelector('#outline-plan-progress');
  const planRun = panel.querySelector('#outline-plan-run');
  const syncPlanMode = () => {
    if (!planMode || !planCount || !planCountLabel) return;
    const ending = planMode.value === 'ending';
    planCountLabel.textContent = ending ? '目标完结章' : '后续章数';
    if (ending) {
      const target = Number(state.work?.planChapters) || Math.max(lastIdx + 50, 100);
      planCount.value = String(target);
    } else if (!planCount.value || Number(planCount.value) > 5000) {
      planCount.value = '10';
    }
  };
  planMode?.addEventListener('change', syncPlanMode);
  planRun?.addEventListener('click', async () => {
    if (!planMode || !planCount || !planGuidance || !planProgress || !planRun) return;
    const mode = planMode.value;
    const countValue = Math.max(1, Math.min(5000, Number(planCount.value) || 10));
    const target = mode === 'ending'
      ? Math.max(lastIdx + 1, countValue)
      : lastIdx + countValue;
    if (target <= lastIdx) {
      planProgress.textContent = '目标章节已到达，无需继续规划';
      return;
    }
    const guidance = planGuidance.value.trim();
    if (stageSelect && stageNote) stageNotes[stageSelect.value] = stageNote.value;
    const notes = stageNotes;
    const stageContext = OUTLINE_STAGE_KEYS
      .map((key) => (notes[key] ? `${outlineStageLabel(key)}设定：${notes[key]}` : ''))
      .filter(Boolean)
      .join('\n');
    planRun.disabled = true;
    planProgress.textContent = '准备分段规划…';
    let current = lastIdx;
    let segment = 0;
    const maxSegments = Math.max(2, target - current + 2);
    try {
      while (current < target && segment < maxSegments) {
        const segmentCount = Math.min(5, target - current);
        const stage = current === 0 && segmentCount >= 5 ? 'opening_prep' : 'serialization';
        const authorInput = [
          `本段规划第 ${current + 1} 到 ${current + segmentCount} 章，共 ${segmentCount} 章。`,
          mode === 'ending'
            ? `全书目标在第 ${target} 章附近收束到大结局；本段按阶段推进，主线必须向终局靠拢，不要新开无法收束的支线。`
            : `本段只推进后续 ${segmentCount} 章，保持与前一章因果衔接。`,
          stageContext ? `阶段设定：\n${stageContext}` : '',
          guidance ? `作者对后续剧情的建议与意见：\n${guidance}` : '',
          `已有章节到第 ${current} 章；本段从第 ${current + 1} 章继续，不得改写已落地正文。`,
        ].filter(Boolean).join('\n\n');
        planProgress.textContent = `第 ${segment + 1} 段：规划第 ${current + 1}–${current + segmentCount} 章…`;
        const result = await api(`/api/works/${encodeURIComponent(workId)}/lifecycle/generate`, {
          method: 'POST',
          body: { stage, authorInput, chapterIdx: current + 1 },
        });
        const latest = await api(`/api/works/${encodeURIComponent(workId)}/chapters`);
        const latestChapters = latest.chapters || [];
        const newLast = latestChapters.length
          ? Math.max(...latestChapters.map((chapter) => Number(chapter.idx) || 0))
          : current;
        if (newLast <= current) {
          planProgress.textContent = `第 ${segment + 1} 段没有新增章节，已停止`;
          break;
        }
        current = newLast;
        segment += 1;
        planProgress.textContent = `已规划到第 ${current} 章 / 目标 ${target}`;
        if (result.proposalStatus === 'pending') {
          planProgress.textContent += '；候选等待确认';
          break;
        }
      }
      if (current >= target) planProgress.textContent = `规划完成：蓝图已推进到第 ${current} 章`;
      else planProgress.textContent = `本轮到第 ${current} 章，目标 ${target}；可再次点击继续`;
      toast('分段规划任务已处理', 'ok');
      await renderOutlinePanel(panel, workId);
    } catch (error) {
      planProgress.textContent = `规划失败：${error.message || error}`;
    } finally {
      planRun.disabled = false;
    }
  });
}

function showOutlineDigestDialog(chapter, digest) {
  const dialog = document.createElement('dialog');
  dialog.className = 'outline-digest-dialog';
  dialog.style.width = 'min(680px, 94vw)';
  dialog.innerHTML = `<h3>${esc(chapterHeadingText(chapter.idx, chapter.title))} · 章摘要</h3>
    <div class="muted" style="margin-bottom:10px">${fmtNum(chapter.words)} 字 · 来源：已落地章节摘要</div>
    <div class="outline-digest-body">${esc(digest)}</div>
    <div class="actions"><button class="btn primary" id="outline-digest-close">关闭</button></div>`;
  document.body.appendChild(dialog);
  dialog.showModal();
  const close = () => {
    dialog.close();
    dialog.remove();
  };
  dialog.querySelector('#outline-digest-close').addEventListener('click', close);
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) close();
  });
  dialog.addEventListener('close', () => dialog.remove());
}

function syncWorkTabs(tab) {
  const normalized = normalizeWorkTab(tab);
  for (const btn of document.querySelectorAll('#work-tabs button')) {
    btn.classList.toggle('active', normalizeWorkTab(btn.dataset.tab) === normalized);
  }
}

const ARCHIVE_GROUPS = [
  { label: '人物与势力', desc: '人物和组织的状态、位置、外貌与关系变化', keys: ['character', 'faction'] },
  { label: '地点与物件', desc: '地点、物品和秘密的去向与变化', keys: ['location', 'item', 'secret'] },
  { label: '剧情与线索', desc: '冲突、事件、伏笔和时间线', keys: ['conflict', 'event', 'foreshadow', 'timeline'] },
  { label: '规则与约束', desc: '世界规则、誓约和截止条件', keys: ['rule', 'oath', 'deadline'] },
];

const ARCHIVE_CATEGORIES = {
  character: { label: '人物', unit: '位', noun: '人物', desc: '人物状态、位置、外貌与关系变化', kind: 'character' },
  location: { label: '地点', unit: '处', noun: '地点', desc: '地点状态与特征变化', kind: 'location' },
  faction: { label: '组织', unit: '个', noun: '组织', desc: '组织状态与行动变化', kind: 'faction' },
  item: { label: '物品', unit: '件', noun: '物品', desc: '物品去向与状态变化', kind: 'item' },
  secret: { label: '秘密', unit: '条', noun: '秘密', desc: '秘密揭示与认知变化', kind: 'secret' },
  conflict: { label: '冲突', unit: '个', noun: '冲突', desc: '冲突双方与局势变化', kind: 'conflict' },
  event: { label: '剧情节点', unit: '个', noun: '剧情节点', desc: '已发生事件与影响', kind: 'event' },
  oath: { label: '誓约', unit: '条', noun: '誓约', desc: '誓约约束与履行情况', kind: 'oath' },
  foreshadow: { label: '伏笔', unit: '条', noun: '伏笔', desc: '埋设、推进与回收' },
  timeline: { label: '时间线', unit: '条', noun: '记录', desc: '故事时间推进' },
  rule: { label: '世界规则', unit: '条', noun: '规则', desc: '作品硬约束' },
  deadline: { label: '截止', unit: '条', noun: '期限', desc: '倒计时与期限' },
};

const DOSSIER_FIELD_LABELS = {
  identity: '身份', age: '年龄', gender: '性别', appearance: '外貌', personality: '性格',
  surface: '表层性格', hidden: '隐藏面', desire: '欲望', motivation: '动机', fear: '恐惧',
  flaw: '缺陷', weakness: '弱点', skill: '能力', capability: '能力', ability: '能力',
  voice: '说话方式', speechStyle: '说话方式', habits: '习惯动作', habit: '习惯动作',
  values: '价值观', boundary: '能力边界', relationshipStart: '关系起点', resolve: '当前目标',
  background: '背景', occupation: '职业', temperament: '气质', manner: '举止', build: '体态',
  clothing: '衣着', distinguishingFeature: '辨识特征', secret: '秘密', goal: '目标',
  layout: '布局', atmosphere: '氛围', features: '特征', feature: '特征', landmark: '地标',
  function: '作用/用途', attitude: '态度', symbolism: '象征意义', rules: '规则', danger: '危险', resources: '资源',
  residents: '常驻者', condition: '状况', environment: '环境', geography: '地理', access: '进入方式',
  state: '状态', status: '状态', owner: '持有人', holder: '持有人', history: '来历',
  truth: '真相', knownBy: '知情者', unknownBy: '未知者', clue: '线索', stakes: '代价',
  parties: '双方', currentState: '当前局势', turningPoint: '转折点', cause: '起因',
  process: '经过', result: '结果', impact: '影响', content: '内容', cost: '代价',
  deadline: '期限', consequence: '违约后果', leader: '首领', publicFace: '公开形象',
  hiddenReality: '隐藏真相', methods: '手段', internalConflict: '内部矛盾',
};

function dossierFieldLabel(field) {
  return DOSSIER_FIELD_LABELS[field] || field || '记录';
}

const DOSSIER_FIELD_ORDER = [
  'identity', 'gender', 'age', 'appearance', 'personality', 'surface', 'hidden',
  'desire', 'fear', 'flaw', 'skill', 'boundary', 'voice', 'habits', 'values',
  'relationshipStart', 'goal',
];

function dossierFieldRank(field) {
  const index = DOSSIER_FIELD_ORDER.indexOf(field);
  return index === -1 ? 100 : index;
}

function relationRows(graph, entityName) {
  return (graph.relations || []).filter(
    (item) => item.source === entityName || item.target === entityName
  );
}

function arcEntriesByFilter(filter, graph) {
  const grouped = new Map();
  for (const arc of (graph.arcs || []).filter(filter)) {
    const mapKey = `${arc.entity}\u0000${arc.field}`;
    const entry = grouped.get(mapKey) ?? {
      name: arc.entity,
      field: arc.field,
      history: [],
      note: '',
    };
    entry.history.push({ chapterIdx: Number(arc.chapterIdx) || 0, value: arc.value });
    grouped.set(mapKey, entry);
  }
  return [...grouped.values()]
    .map((entry) => ({
      ...entry,
      history: entry.history.sort((a, b) => a.chapterIdx - b.chapterIdx),
      relations: relationRows(graph, entry.name),
    }))
    .sort((a, b) => `${a.name}${a.field}`.localeCompare(`${b.name}${b.field}`, 'zh-CN'));
}

function profileEntriesForKind(kind, entities, graph) {
  const skip = new Set(['summary', 'plannedChange', 'role']);
  return entities
    .filter((item) => item.kind === kind)
    .map((item) => {
      const rows = Object.entries(item.profile || {})
        .filter(([field, value]) => !skip.has(field) && value !== null && value !== undefined && value !== '')
        .map(([field, value]) => ({
          chapterIdx: item.firstChapterIdx || 0,
          field,
          value: Array.isArray(value) ? value.join('、') : typeof value === 'object' ? JSON.stringify(value) : String(value),
        }));
      if (!rows.length) return null;
      return {
        name: item.name,
        fields: [...new Set(rows.map((row) => row.field))],
        history: rows,
        relations: relationRows(graph, item.name),
        note: '初始档案',
      };
    })
    .filter(Boolean);
}

function foreshadowDimensionEntries(facts) {
  return (facts.foreshadows || []).map((item) => {
    const history = [];
    if (item.setupAt) {
      history.push({
        chapterIdx: item.setupAt,
        field: '伏笔流转',
        value: `埋设：${item.setupDescription || item.note || '正文埋下线索'}`,
      });
    }
    if (item.payoffAt) {
      history.push({
        chapterIdx: item.payoffAt,
        field: '伏笔流转',
        value: `回收：${item.payoffDescription || '正文完成回收'}`,
      });
    }
    if (!history.length) {
      history.push({
        chapterIdx: 0,
        field: '伏笔流转',
        value: item.status === 'paid' ? '已回收' : item.status === 'dropped' ? '已放弃' : '未回收',
      });
    }
    return {
      name: item.code,
      field: '伏笔流转',
      history,
      relations: [],
      note: item.note || '',
    };
  });
}

function timelineDimensionEntries(graph) {
  if (!(graph.timeline || []).length) return [];
  return [
    {
      name: '故事时间线',
      field: '逐章推进',
      history: graph.timeline.map((item) => ({
        chapterIdx: item.chapterIdx,
        value: item.day == null ? '时间未知' : `第 ${item.day} 日${item.slot ? ` · ${item.slot}` : ''}`,
      })),
      relations: [],
      note: '只记录时间推进',
    },
  ];
}

function ruleDimensionEntries(settings) {
  return (settings.hardRules || []).map((rule, index) => ({
    name: `硬规则 ${index + 1}`,
    field: '世界约束',
    history: [{ chapterIdx: 0, value: rule }],
    relations: [],
    note: '来自作品设置',
  }));
}

function mergeEntriesByName(lists, graph, notes = []) {
  const grouped = new Map();
  for (const list of lists) {
    for (const entry of list || []) {
      const target = grouped.get(entry.name) ?? {
        name: entry.name,
        fields: [],
        history: [],
        relations: [],
        notes: [...notes],
      };
      const fields = new Set(target.fields);
      for (const field of String(entry.field || '').split(' / ').map((item) => item.trim()).filter(Boolean)) {
        fields.add(field);
      }
      target.fields = [...fields];
      for (const row of entry.history || []) {
        target.history.push({
          chapterIdx: Number(row.chapterIdx) || 0,
          value: row.value,
          field: row.field || entry.field || '',
        });
      }
      if ((!target.relations || !target.relations.length) && entry.relations?.length) {
        target.relations = entry.relations;
      } else if (!target.relations?.length) {
        target.relations = relationRows(graph, entry.name);
      }
      if (entry.note && !target.notes.includes(entry.note)) target.notes.push(entry.note);
      grouped.set(entry.name, target);
    }
  }
  return [...grouped.values()]
    .map((entry) => ({
      ...entry,
      history: entry.history.sort((a, b) => a.chapterIdx - b.chapterIdx),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

function fallbackEntriesForKind(kind, entities, graph, existingNames) {
  return entities
    .filter((item) => item.kind === kind && !existingNames.has(item.name))
    .map((item) => {
      const rows = Object.entries(item.state || {}).map(([field, value]) => ({
        chapterIdx: item.firstChapterIdx || 0,
        field,
        value: String(value),
      }));
      if (!rows.length) {
        const summary = item.profile?.summary || item.profile?.plannedChange || item.profile?.description;
        if (typeof summary === 'string' && summary.trim()) {
          rows.push({ chapterIdx: item.firstChapterIdx || 0, field: '档案', value: summary });
        }
      }
      return {
        name: item.name,
        fields: [...new Set(rows.map((row) => row.field).filter(Boolean))],
        history: rows,
        relations: relationRows(graph, item.name),
        notes: [],
      };
    })
    .filter((entry) => entry.history.length);
}

function archiveEntries(key, entities, facts, graph, settings) {
  if (key === 'foreshadow') return mergeEntriesByName([foreshadowDimensionEntries(facts)], graph);
  if (key === 'timeline') return mergeEntriesByName([timelineDimensionEntries(graph)], graph);
  if (key === 'rule') return mergeEntriesByName([ruleDimensionEntries(settings)], graph);
  if (key === 'deadline') return [];
  const spec = ARCHIVE_CATEGORIES[key];
  if (!spec?.kind) return [];
  const lists = [
    // 人物、地点、组织、物品等都保留完整档案链：外貌、性格、欲望、缺陷、氛围、规则、代价等全部进入历史。
    arcEntriesByFilter((arc) => arc.kind === spec.kind && arc.dim !== 'relation', graph),
    profileEntriesForKind(spec.kind, entities, graph),
  ];
  const merged = mergeEntriesByName(lists, graph);
  const fallback = fallbackEntriesForKind(spec.kind, entities, graph, new Set(merged.map((entry) => entry.name)));
  return [...merged, ...fallback].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

function archiveSummary(key, entries) {
  if (!entries.length) return '暂无记录';
  const spec = ARCHIVE_CATEGORIES[key];
  if (key === 'timeline') return `${entries[0]?.history?.length || 0} 章记录`;
  if (key === 'foreshadow') {
    const paid = entries.filter((entry) => entry.history?.some((row) => String(row.value || '').startsWith('回收：'))).length;
    return `${entries.length} 条 · ${paid} 条已收`;
  }
  return `${entries.length} ${spec.unit}${spec.noun}`;
}

function snapshotByField(rows, latest) {
  const byField = new Map();
  for (const row of rows) {
    const field = row.field || '';
    if (latest) byField.set(field, row);
    else if (!byField.has(field)) byField.set(field, row);
  }
  return [...byField.entries()]
    .map(([field, row]) => `<div>${field ? `<span class="muted">${esc(dossierFieldLabel(field))}：</span>` : ''}${row.chapterIdx ? `<span class="muted">第${row.chapterIdx}章 · </span>` : ''}${esc(row.value)}</div>`)
    .join('');
}

function latestHistoryText(entry) {
  const history = entry.history || [];
  const last = history[history.length - 1];
  if (!last) return '暂时还没有记录';
  return `${last.field ? `${dossierFieldLabel(last.field)}：` : ''}${last.value}`;
}

function renderArchiveCard(entry, label) {
  return `<button class="card archive-card" data-archive-name="${esc(entry.name)}" data-archive-label="${esc(label)}">
    <div class="row" style="justify-content:space-between;gap:8px;align-items:center">
      <span class="tag">${esc(label)}</span>
      <span class="muted" style="font-size:12px">${entry.history?.length || 0} 条记录</span>
    </div>
    <div class="title">${esc(entry.name)}</div>
    <div class="muted archive-card-summary">${esc(latestHistoryText(entry))}</div>
  </button>`;
}

function renderArchiveDetail(key, entities, facts, graph, settings) {
  const spec = ARCHIVE_CATEGORIES[key];
  if (!spec) return '<div class="muted">没有找到这类档案。</div>';
  const entries = archiveEntries(key, entities, facts, graph, settings);
  return `<div class="dim-detail-head">
      <span><strong>${esc(spec.label)}</strong><span class="muted"> · ${esc(archiveSummary(key, entries))}</span></span>
      <span class="muted">点任意一张卡片，单独查看变化历程</span>
    </div>
    <div class="archive-card-grid">${entries.length ? entries.map((entry) => renderArchiveCard(entry, spec.label)).join('') : '<div class="muted" style="padding:12px 0">这类档案还没有记录。</div>'}</div>`;
}

function historyByField(history) {
  const grouped = new Map();
  for (const row of history) {
    const field = row.field || '记录';
    const list = grouped.get(field) ?? [];
    list.push(row);
    grouped.set(field, list);
  }
  return [...grouped.entries()];
}

function renderHistoryTree(entry, label) {
  const history = entry.history || [];
  const fields = historyByField(history);
  const relations = entry.relations || [];
  const rootFields = [...new Set([...(entry.fields || []), ...history.map((row) => row.field).filter(Boolean)])]
    .sort((a, b) => dossierFieldRank(a) - dossierFieldRank(b));
  const initial = snapshotByField(history, false);
  const current = snapshotByField(history, true);
  const changes = fields.map(([field, rows]) => `<div class="mm-series">
      <div class="mm-series-label">${esc(dossierFieldLabel(field))}</div>
      <div class="mm-chain">${rows.map((row, index) => `${index ? '<span class="mm-arrow-inline">→</span>' : ''}<div class="mm-node"><span class="mm-node-chapter">${row.chapterIdx ? `第${row.chapterIdx}章` : '初始'}</span><div>${esc(row.value)}</div></div>`).join('')}</div>
    </div>`).join('');
  return `<div class="mm-tree">
    <div class="mm-root"><div class="mm-root-tag">${esc(label)}</div><strong>${esc(entry.name)}</strong>${rootFields.length ? `<div class="mm-root-fields">${esc(rootFields.slice(0, 8).map(dossierFieldLabel).join(' · '))}</div>` : ''}</div>
    <div class="mm-branches">
      <section class="mm-branch"><div class="mm-branch-title">初始</div><div class="mm-branch-body">${initial || '<span class="muted">暂无</span>'}</div></section>
      <section class="mm-branch"><div class="mm-branch-title">变化历程</div><div class="mm-branch-body">${changes || '<span class="muted">还没有变化记录</span>'}</div></section>
      <section class="mm-branch"><div class="mm-branch-title">当前</div><div class="mm-branch-body">${current || '<span class="muted">暂无</span>'}</div></section>
      <section class="mm-branch"><div class="mm-branch-title">交际与关系</div><div class="mm-branch-body">${relations.length ? relations.slice(0, 40).map((item) => `<div class="mm-relation"><span>${esc(item.source)}</span><span class="mm-relation-arrow">—${esc(item.field)}→</span><span>${esc(item.target)}</span><span class="muted">第${item.chapterIdx}章</span></div>`).join('') : '<span class="muted">还没有关系记录</span>'}</div></section>
    </div>
  </div>`;
}

function showArchiveHistoryDialog(entry, label) {
  const dialog = document.createElement('dialog');
  dialog.className = 'archive-dialog';
  dialog.style.width = 'min(1040px, 96vw)';
  dialog.innerHTML = `
    <div class="row" style="justify-content:space-between;align-items:center;gap:10px">
      <div><h3 style="margin:0">${esc(entry.name)} · 变化历程</h3><div class="muted" style="margin-top:4px;font-size:12px">分类：${esc(label)} · 树状关系图</div></div>
      <button class="btn small archive-close">关闭</button>
    </div>
    ${entry.notes?.length ? `<div class="muted" style="margin-top:8px;font-size:12px">${entry.notes.map(esc).join('；')}</div>` : ''}
    <div class="mm-shell">${renderHistoryTree(entry, label)}</div>`;
  document.body.appendChild(dialog);
  dialog.showModal();
  const close = () => {
    dialog.close();
    dialog.remove();
  };
  dialog.querySelector('.archive-close').addEventListener('click', close);
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) close();
  });
  dialog.addEventListener('close', () => dialog.remove());
}

/** 资料：实体 + 资料库 + 伏笔/时间线/章摘要 */
async function renderLibraryTabPanel(panel, workId) {
  const [{ entities }, { entries }, facts, dimensionsRes, graphRes, settings] = await Promise.all([
    api(`/api/works/${encodeURIComponent(workId)}/entities`),
    api(`/api/works/${encodeURIComponent(workId)}/library`),
    api(`/api/works/${encodeURIComponent(workId)}/facts`).catch(() => ({ foreshadows: [], timeline: [], digests: [] })),
    api(`/api/works/${encodeURIComponent(workId)}/dimensions`).catch(() => ({ dimensions: [] })),
    api(`/api/works/${encodeURIComponent(workId)}/graph`).catch(() => ({ relations: [], timeline: [], arcs: [] })),
    api(`/api/works/${encodeURIComponent(workId)}/settings`).catch(() => ({ hardRules: [] })),
  ]);
  const KIND = { character: '人物', location: '地点', faction: '组织', item: '物品', secret: '秘密', conflict: '冲突', event: '剧情节点', oath: '誓约', foreshadow: '伏笔' };
  const sections = [];
  const focus = state.libraryFocus;
  const graph = graphRes || { relations: [], timeline: [], arcs: [] };
  const archiveCache = new Map();
  const cachedArchiveEntries = (key) => {
    if (!archiveCache.has(key)) archiveCache.set(key, archiveEntries(key, entities, facts, graph, settings));
    return archiveCache.get(key);
  };
  {
    const archiveCounts = Object.fromEntries(
      Object.keys(ARCHIVE_CATEGORIES).map((key) => [
        key,
        archiveSummary(key, cachedArchiveEntries(key)),
      ])
    );
    sections.push(`<div class="card dim-grid-card">
      <div class="row" style="justify-content:space-between;align-items:baseline">
        <strong>故事档案</strong>
        <span class="muted" style="font-size:12px">按人物、地点等分类；点开分类，再看每个对象的变化历程</span>
      </div>
      <div class="dim-groups">
        ${ARCHIVE_GROUPS.map((group) => {
          const items = group.keys.filter((key) => ARCHIVE_CATEGORIES[key]);
          return `<section class="dim-group">
            <div class="dim-group-head"><strong>${esc(group.label)}</strong><span>${esc(group.desc)}</span></div>
            <div class="dim-group-items">
              ${items.map((key) => {
                const spec = ARCHIVE_CATEGORIES[key];
                const summary = archiveCounts[key];
                const numeric = /^(\d+)/.exec(summary)?.[1] || '0';
                return `<button class="dim-item${focus && focus.kind === spec.kind ? ' active' : ''}" data-dim-key="${esc(key)}">
                  <span class="dim-item-top"><strong>${esc(spec.label)}</strong><span>${numeric === '0' ? '—' : fmtNum(Number(numeric))}</span></span>
                  <span class="dim-item-summary">${esc(summary)}${spec.desc ? ` · ${esc(spec.desc)}` : ''}</span>
                </button>`;
              }).join('')}
            </div>
          </section>`;
        }).join('')}
      </div>
      <div id="dim-detail" class="dim-detail hidden"></div>
      <div class="dim-extra"><span class="muted">结构：</span><button class="dim-chip" data-dim-extra="outline">章蓝图 · ${(() => {
        const bp = (dimensionsRes.dimensions || []).find((item) => item.key === 'blueprint');
        return bp?.count ? `${bp.count} 章` : '暂无';
      })()}</button></div>
    </div>`);
  }

  if (entries.length) {
    sections.push(`<details class="card library-all" data-library-block data-kinds="character,location,faction,item,secret,conflict,event,oath">
      <summary><strong>资料库（${entries.length}）</strong><span class="muted">点这里展开全部资料卡片</span></summary>
      <div style="margin-top:10px">
        <input id="lib-search" placeholder="搜索名字、档案、伏笔线索…" style="width:100%" />
      </div>
      <div id="lib-list" style="margin-top:10px">${entries
        .map(
          (item) => `<button class="card archive-card" data-lib-kind="${esc(item.kind)}" data-lib-name="${esc(item.name)}" data-lib-label="${esc(KIND[item.kind] ?? item.kind)}">
            <div class="row" style="justify-content:space-between;gap:8px;align-items:center">
              <span class="tag">${esc(KIND[item.kind] ?? item.kind)}</span>${item.status ? `<span class="muted" style="font-size:12px">${esc(item.status)}</span>` : ''}
            </div>
            <div class="title">${esc(item.name)}</div>
            <div class="muted archive-card-summary">${esc(item.summary || '点开查看变化历程')}</div>
          </button>`
        )
        .join('')}</div>
    </details>`);
  }

  if (facts.foreshadows?.length || facts.timeline?.length || facts.digests?.length) {
    const pending = (facts.foreshadows || []).filter((f) => f.status !== 'paid' && f.status !== 'dropped');
    const paid = (facts.foreshadows || []).filter((f) => f.status === 'paid');
    sections.push(`<div class="card" data-library-block data-kinds="foreshadow" style="margin-bottom:14px">
      <strong>伏笔（未收 ${pending.length} / 已收 ${paid.length}）</strong>
      <table style="margin-top:12px">
        <thead><tr><th>code</th><th>埋设</th><th>状态</th><th class="num">章龄</th><th>线索</th></tr></thead>
        <tbody>${(facts.foreshadows || [])
          .slice(0, 60)
          .map(
            (f) => `<tr><td class="mono">${esc(f.code)}</td><td class="num">${f.setupAt ?? '—'}</td><td>${
              f.status === 'paid' ? `<span class="tag ok">已收@${f.payoffAt ?? '?'}</span>` : f.status === 'dropped' ? '<span class="tag">已弃</span>' : '<span class="tag warn">未收</span>'
            }</td><td class="num">${f.age ?? '—'}</td><td class="muted">${esc(f.note ?? '')}</td></tr>`
          )
          .join('')}</tbody>
      </table>
    </div>`);
    if (facts.digests?.length) {
      sections.push(`<div class="card" data-library-block data-kinds="digest"><strong>章摘要（最近 ${Math.min(8, facts.digests.length)} / 共 ${facts.digests.length}）</strong>
        <div class="muted" style="margin-top:8px;line-height:1.9">${facts.digests
          .slice(-8)
          .map((d) => `<div>第${d.chapterIdx}章：${esc(d.content)}</div>`)
          .join('')}</div></div>`);
    }
  }

  panel.innerHTML = sections.join('') || '<div class="card empty">还没有资料。写到人物 / 伏笔时会自动汇总到这里。</div>';
  const input = panel.querySelector('#lib-search');
  if (input) {
    const list = panel.querySelector('#lib-list');
    input.addEventListener('input', () => {
      const q = input.value.trim().toLowerCase();
      list.querySelectorAll('.card').forEach((card) => {
        card.style.display = card.textContent.toLowerCase().includes(q) ? '' : 'none';
      });
    });
    if (focus && focus.name) input.value = focus.name;
  }

  // 分类点击：在“展开”和“收起”之间切换，不再默认展开。
  let openArchiveKey = null;
  const openDimension = (key) => {
    const detail = panel.querySelector('#dim-detail');
    if (!detail) return;
    if (openArchiveKey === key) {
      openArchiveKey = null;
      panel.querySelectorAll('.dim-item').forEach((item) => item.classList.remove('active'));
      detail.classList.add('hidden');
      detail.innerHTML = '';
      return;
    }
    openArchiveKey = key;
    panel.querySelectorAll('.dim-item').forEach((item) => item.classList.toggle('active', item.dataset.dimKey === key));
    detail.classList.remove('hidden');
    detail.innerHTML = renderArchiveDetail(key, entities, facts, graph, settings);
    detail.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };
  panel.querySelectorAll('.dim-item').forEach((item) => {
    item.addEventListener('click', () => openDimension(item.dataset.dimKey));
  });
  panel.onclick = (event) => {
    const archiveCard = event.target.closest('[data-archive-name]');
    if (archiveCard && openArchiveKey) {
      const entry = cachedArchiveEntries(openArchiveKey).find((item) => item.name === archiveCard.dataset.archiveName);
      if (entry) showArchiveHistoryDialog(entry, archiveCard.dataset.archiveLabel || ARCHIVE_CATEGORIES[openArchiveKey]?.label || '档案');
      return;
    }
    const libCard = event.target.closest('[data-lib-name]');
    if (libCard) {
      const kind = libCard.dataset.libKind || '';
      const name = libCard.dataset.libName || '';
      let entry = cachedArchiveEntries(kind).find((item) => item.name === name);
      if (!entry) {
        const raw = entries.find((item) => item.kind === kind && item.name === name);
        entry = {
          name,
          fields: ['档案'],
          history: [{ chapterIdx: 0, field: '档案', value: raw?.summary || '暂时没有变化记录' }],
          relations: [],
          notes: [],
        };
      }
      showArchiveHistoryDialog(entry, libCard.dataset.libLabel || KIND[kind] || kind || '档案');
    }
  };

  const extra = panel.querySelector('[data-dim-extra]');
  if (extra) {
    extra.addEventListener('click', () => {
      state.workTab = 'outline';
      syncWorkTabs('outline');
      showWorkPanel('outline');
    });
  }

}

/** 任务：检查点 + 提示词 + 导出 */
async function renderTasksPanel(panel, workId) {
  const [{ checkpoints }, { jobs }, { reference }] = await Promise.all([
    api(`/api/works/${encodeURIComponent(workId)}/checkpoints`),
    api('/api/jobs?limit=20'),
    api(`/api/works/${encodeURIComponent(workId)}/reference`),
  ]);
  const done = jobs.filter((job) => job.workId === workId && job.status === 'done');
  const blocks = [];

  blocks.push(`<div class="card" style="margin-bottom:14px">
    <strong>检查点（${checkpoints.length}）</strong>
    <div class="muted" style="margin-top:6px">回滚前会自动保存当前状态；若需撤销，可再回滚到安全检查点。</div>
    ${
      checkpoints.length
        ? `<table style="margin-top:12px"><thead><tr><th>时间</th><th>类型</th><th class="num">章</th><th>标签</th><th class="num">大小</th><th></th></tr></thead><tbody>${checkpoints
            .map(
              (c) => `<tr><td class="mono">${fmtTime(c.createdAt)}</td><td>${esc(c.kind)}</td><td class="num">${c.chapterIdx ?? '—'}</td><td>${esc(c.label ?? '')}</td><td class="num">${c.sizeBytes ? (c.sizeBytes / 1024).toFixed(0) + ' KB' : '—'}</td><td class="num"><button class="btn small danger" data-restore="${esc(c.id)}" data-label="${esc(c.label ?? c.kind)}">回滚</button></td></tr>`
            )
            .join('')}</tbody></table>`
        : '<div class="muted" style="margin-top:10px">还没有检查点。每章生成前后会自动创建。</div>'
    }
  </div>`);

  blocks.push(`<div class="card" style="margin-bottom:14px">
    <strong>导出</strong>
    <div class="muted" style="margin-top:6px">整本导出 Markdown / TXT（可限区间、仅定稿、附带大纲人物）；也可按作业下载该次生成的全书/汇总/成本。</div>
    <div class="muted" style="margin-top:14px;font-weight:600">整本导出</div>
    <div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      <select id="exp-format"><option value="md">Markdown</option><option value="txt">TXT</option></select>
      <input id="exp-from" placeholder="起始章" style="width:90px" />
      <input id="exp-to" placeholder="结束章" style="width:90px" />
      <label class="muted"><input type="checkbox" id="exp-canonical" checked/> 仅定稿</label>
      <label class="muted"><input type="checkbox" id="exp-outline"/> 附带大纲/人物</label>
      <button class="btn small primary" data-export-work>导出下载</button>
    </div>
    <div class="muted" style="margin-top:16px;font-weight:600">按作业导出</div>
    ${
      done.length
        ? `<table style="margin-top:10px"><thead><tr><th>时间</th><th class="num">章数</th><th></th></tr></thead><tbody>${done
            .map(
              (job) => `<tr><td class="mono">${fmtTime(job.createdAt)}</td><td class="num">${job.chapters}</td><td class="num">
                <button class="btn small" data-download="${esc(job.id)}|fulltext.md|md">正文 .md</button>
                <button class="btn small" data-download="${esc(job.id)}|summary.json|json">汇总 .json</button>
                <button class="btn small" data-download="${esc(job.id)}|cost.json|json">成本 .json</button>
              </td></tr>`
            )
            .join('')}</tbody></table>`
        : '<div class="muted" style="margin-top:10px">还没有已完成的作业，跑完一次生成就能按作业导出。</div>'
    }
  </div>`);

  // 导入：拆书参考 / 原稿续写
  const refText = (reference || []).length
    ? (reference || []).map((r) => `<div class="muted">· 第 ${r.chapterIdx} 章 ${esc(r.title || '')}（${r.content.length} 字）</div>`).join('')
    : '<div class="muted">暂无参考资料。</div>';
  blocks.push(`<div class="card" style="margin-bottom:14px">
    <strong>导入</strong>
    <div class="muted" style="margin-top:6px">「续写原稿」把已有章节导入为定稿，AI 接着写；「拆书参考」只存为参考资料，不混入正文。按「第 N 章 / Chapter N」自动拆章。</div>
    <div style="margin-top:10px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
      <input type="file" id="import-file" accept=".txt,.md,text/plain,text/markdown" />
      <select id="import-mode">
        <option value="manuscript">续写原稿（导入为定稿章节）</option>
        <option value="reference">拆书参考（仅存为资料）</option>
      </select>
    </div>
    <textarea id="import-text" placeholder="或直接粘贴全文，按“第N章 / Chapter N”自动拆章" style="width:100%;min-height:110px;margin-top:8px"></textarea>
    <div style="margin-top:8px"><button class="btn small primary" data-do-import>导入</button></div>
    <div style="margin-top:12px"><strong style="font-size:13px">参考资料（${(reference || []).length}）</strong>${refText}</div>
  </div>`);

  panel.innerHTML = blocks.join('');
  panel.onclick = async (event) => {
    const restore = event.target.closest('[data-restore]');
    if (restore) {
      const label = restore.dataset.label;
      if (!confirm(`回滚到「${label}」？\n\n当前章节、修订与快照会被覆盖（系统会先自动存一个安全检查点）。`)) return;
      restore.disabled = true;
      restore.textContent = '回滚中…';
      try {
        const result = await api(
          `/api/works/${encodeURIComponent(workId)}/checkpoints/${encodeURIComponent(restore.dataset.restore)}/restore`,
          { method: 'POST', body: { confirm: true } }
        );
        alert(`已回滚：章节 ${result.restored.chapters} / 修订 ${result.restored.revisions} / 快照 ${result.restored.snapshots}\n安全检查点：${result.safetyCheckpointId}`);
        rerender();
      } catch (error) {
        alert(error.message);
        restore.disabled = false;
        restore.textContent = '回滚';
      }
      return;
    }
    const expBtn = event.target.closest('[data-export-work]');
    if (expBtn) {
      const format = panel.querySelector('#exp-format')?.value || 'md';
      const from = (panel.querySelector('#exp-from')?.value || '').trim();
      const to = (panel.querySelector('#exp-to')?.value || '').trim();
      const onlyCanonical = panel.querySelector('#exp-canonical')?.checked;
      const includeOutline = panel.querySelector('#exp-outline')?.checked;
      const qs = new URLSearchParams({ format });
      if (from) qs.set('fromIdx', from);
      if (to) qs.set('toIdx', to);
      if (onlyCanonical) qs.set('onlyCanonical', '1');
      if (includeOutline) qs.set('includeOutline', '1');
      expBtn.disabled = true;
      try {
        const res = await fetch(`/api/works/${encodeURIComponent(workId)}/export?${qs.toString()}`, { credentials: 'same-origin' });
        if (!res.ok) throw new Error(`导出失败（${res.status}）`);
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${state.work?.name || '作品'}.${format}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } catch (error) {
        alert('导出失败：' + (error.message || error));
      } finally {
        expBtn.disabled = false;
      }
      return;
    }
    const download = event.target.closest('[data-download]');
    if (download) {
      const [jobId, name] = download.dataset.download.split('|');
      const original = download.textContent;
      download.disabled = true;
      download.textContent = '下载中…';
      try {
        const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/export/${encodeURIComponent(name)}`, { credentials: 'same-origin' });
        if (!res.ok) throw new Error(`下载失败（${res.status}）`);
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${jobId}-${name}`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
      } catch (error) {
        alert(error.message);
      } finally {
        download.disabled = false;
        download.textContent = original;
      }
    }
  };
}
// ---------------- 作业 ----------------

async function openChapterWorkspace(button) {
  const jobId = button.dataset.read;
  const workId = button.dataset.work;
  const chapterId = button.dataset.chapter;
  if (!jobId || !workId || !chapterId) return;
  try {
    const payload = await api(`/api/jobs/${encodeURIComponent(jobId)}/chapters/${encodeURIComponent(chapterId)}/output`);
    const dialog = document.createElement('dialog');
    dialog.style.width = 'min(960px, 96vw)';
    dialog.innerHTML = `
      <h3>第 ${payload.idx} 章 · ${esc(payload.status === 'canonical' ? '已落地' : payload.status)}</h3>
      <div class="row" style="margin:10px 0">
        <button class="btn small active" data-ctab="body">正文</button>
        <button class="btn small" data-ctab="blueprint">蓝图</button>
        <button class="btn small" data-ctab="revisions">版本</button>
        <button class="btn small" data-ctab="review">审稿</button>
        <button class="btn small" data-ctab="context">上下文</button>
        <button class="btn small" data-ctab="impact">影响</button>
      </div>
      <div id="cw-body"></div>
      <div class="actions"><button class="btn" id="cw-close">关闭</button></div>`;
    document.body.appendChild(dialog);
    dialog.showModal();

    const bodyBox = dialog.querySelector('#cw-body');
    const tabs = dialog.querySelectorAll('[data-ctab]');

    // ---- 正文 ----
    const renderBody = (content) => {
      tabs.forEach((t) => t.classList.toggle('active', t.dataset.ctab === 'body'));
      bodyBox.innerHTML = `
        <div class="row" style="justify-content:flex-end;margin-bottom:8px">
          <button class="btn small" id="cw-edit">编辑正文</button>
          <button class="btn small" id="cw-local">局部 AI 改稿</button>
        </div>
        <div class="reader" style="max-height:48vh;white-space:pre-wrap" id="cw-text">${esc(content)}</div>`;
      dialog.querySelector('#cw-edit').addEventListener('click', () => {
        const text = dialog.querySelector('#cw-text');
        text.contentEditable = true;
        text.focus();
        text.classList.add('editing');
        bodyBox.insertAdjacentHTML('afterbegin', `
          <div class="row" style="margin-bottom:8px">
            <button class="btn small primary" id="cw-save">保存新版本</button>
            <button class="btn small" id="cw-cancel">取消</button>
          </div>`);
        dialog.querySelector('#cw-save').addEventListener('click', async () => {
          const next = text.textContent;
          const result = await api(`/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(chapterId)}/content`, {
            method: 'PUT', body: { content: next, source: 'manual-edit' },
          });
          alert(`已保存为第 ${result.version} 个正文版本，旧版仍可回退。`);
          renderBody(next);
        });
        dialog.querySelector('#cw-cancel').addEventListener('click', () => renderBody(content));
      });
      dialog.querySelector('#cw-local').addEventListener('click', () => openLocalEdit(dialog, workId, chapterId, content, readCurrentText));
    };
    const readCurrentText = () => dialog.querySelector('#cw-text')?.textContent ?? '';

    // ---- 蓝图 ----
    const renderBlueprint = async () => {
      tabs.forEach((t) => t.classList.toggle('active', t.dataset.ctab === 'blueprint'));
      bodyBox.innerHTML = `<div class="muted">加载蓝图…</div>`;
      try {
        const { blueprint } = await api(`/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(chapterId)}/blueprint`);
        if (!blueprint) { bodyBox.innerHTML = `<div class="muted">本章还没有蓝图。</div>`; return; }
        bodyBox.innerHTML = `
          <div class="row" style="justify-content:space-between;align-items:center">
            <strong>本章蓝图 v${blueprint.version}</strong>
            <button class="btn small" id="bp-edit">编辑蓝图</button>
          </div>
          <p class="muted" style="margin:10px 0 2px">目标</p>
          <div class="reader" contenteditable="false" id="bp-goal" style="white-space:pre-wrap;min-height:40px">${esc(blueprint.goal || '')}</div>
          <p class="muted" style="margin:10px 0 2px">场景节拍（每行一个）</p>
          <div class="reader" id="bp-beats" style="white-space:pre-wrap;min-height:80px;font-family:monospace">${esc((blueprint.beats || []).join('\n'))}</div>
          <p class="muted" style="margin:10px 0 2px">出场实体（每行：名字 | 类型 | 变化）</p>
          <div class="reader" id="bp-entities" style="white-space:pre-wrap;min-height:60px;font-family:monospace">${esc((blueprint.entities || []).map((e) => `${e.name} | ${e.kind} | ${e.change || ''}`).join('\n'))}</div>`;
        dialog.querySelector('#bp-edit').addEventListener('click', async () => {
          const goal = dialog.querySelector('#bp-goal');
          const beats = dialog.querySelector('#bp-beats');
          const entities = dialog.querySelector('#bp-entities');
          for (const el of [goal, beats, entities]) { el.contentEditable = true; el.classList.add('editing'); }
          bodyBox.insertAdjacentHTML('afterbegin', `<div class="row" style="margin-bottom:8px"><button class="btn small primary" id="bp-save">保存新蓝图</button></div>`);
          dialog.querySelector('#bp-save').addEventListener('click', async () => {
            const entityTexts = entities.textContent.split('\n').map((s) => s.trim()).filter(Boolean);
            const entityList = entityTexts.map((line) => {
              const [name = '', kind = 'character', change = ''] = line.split('|').map((s) => s.trim());
              return { name, kind, change };
            });
            const result = await api(`/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(chapterId)}/blueprint`, {
              method: 'PUT',
              body: { goal: goal.textContent.trim(), beats: beats.textContent.split('\n').map((s) => s.trim()).filter(Boolean), entities: entityList, baseVersion: blueprint.version },
            });
            alert(`已保存蓝图 v${result.version}`);
            renderBlueprint();
          });
        });
      } catch (error) {
        bodyBox.innerHTML = `<div class="error">${esc(error.message)}</div>`;
      }
    };

    // ---- 审稿 ----
    const renderReview = async () => {
      tabs.forEach((t) => t.classList.toggle('active', t.dataset.ctab === 'review'));
      bodyBox.innerHTML = `<div class="muted">加载审稿意见…</div>`;
      try {
        const { reports, currentRevisionId } = await api(`/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(chapterId)}/gate-reports`);
        const withFindings = (reports || []).find((r) => (r.findings || []).length);
        const latest = withFindings || (reports || [])[0];
        if (!latest) { bodyBox.innerHTML = `<div class="muted">本章还没有审稿记录。</div>`; return; }
        const findings = latest.findings || [];
        if (!findings.length) { bodyBox.innerHTML = `<div class="muted">本章审稿通过，没有需要处理的意见。</div>`; return; }
        const stale = Boolean(latest.revisionId && currentRevisionId && latest.revisionId !== currentRevisionId);
        bodyBox.innerHTML = `
          <div class="muted" style="margin-bottom:8px">最近一次审稿 · ${latest.passed ? '通过' : '未通过'} · ${fmtTime(latest.createdAt)}</div>
          ${stale ? '<div class="notice" style="margin-bottom:8px">该审稿基于旧版本，正文其后已改动；建议重新审校后再按意见改写。</div>' : ''}
          <div style="margin-bottom:10px">${findings.map((f, i) => `<label style="display:flex;gap:8px;align-items:flex-start;margin-bottom:8px">
              <input type="checkbox" data-finding="${i}" checked />
              <span><strong>${esc(f.code || '')}</strong>${f.location ? ' · ' + esc(f.location) : ''}<br/><span class="muted">${esc(f.evidence || '')}${f.fix_hint ? ' → ' + esc(f.fix_hint) : ''}</span></span>
            </label>`).join('')}</div>
          <button class="btn small primary" id="cw-apply-findings">按选中意见改写本章</button>
          <div id="cw-diff" style="margin-top:12px"></div>`;
        dialog.querySelector('#cw-apply-findings').addEventListener('click', async () => {
          const picked = Array.from(bodyBox.querySelectorAll('[data-finding]'))
            .filter((c) => c.checked)
            .map((c) => findings[Number(c.dataset.finding)]);
          if (!picked.length) { alert('请至少勾选一条意见'); return; }
          const instruction = '请按以下审稿意见修改本章，只改必要之处，保持事实、人物与情节不变：\n'
            + picked.map((f) => `- [${f.code || ''}] ${f.evidence || ''} 修复：${f.fix_hint || ''}`).join('\n');
          const original = readCurrentText() || payload.content;
          const btn = dialog.querySelector('#cw-apply-findings');
          btn.disabled = true; btn.textContent = '改写中…';
          try {
            const result = await api(`/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(chapterId)}/local-edit`, {
              method: 'POST',
              body: { original, selectionStart: 0, selectionEnd: original.length, action: 'custom', instruction },
            });
            dialog.querySelector('#cw-diff').innerHTML = `
              <div class="muted" style="margin-bottom:6px">改写候选（红=删除，绿=新增），选择如何并入正文：</div>
              <div class="reader" style="max-height:40vh;white-space:pre-wrap">${paragraphDiffHtml(original, result.fullText)}</div>
              <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">
                <button class="btn small" id="cw-append">追加到末尾</button>
                <button class="btn small primary" id="cw-adopt">替换全文并保存</button>
                <button class="btn small" id="cw-discard">放弃</button>
              </div>`;
            const saveMode = async (mode) => {
              const content = mode === 'append' ? `${original}\n${result.candidate}` : result.fullText;
              const saved = await api(`/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(chapterId)}/content`, {
                method: 'PUT', body: { content, source: 'ai-candidate', baseContent: original },
              });
              alert(`已保存为第 ${saved.version} 个正文版本。`);
              renderBody(content);
            };
            dialog.querySelector('#cw-append').addEventListener('click', () => saveMode('append'));
            dialog.querySelector('#cw-adopt').addEventListener('click', () => saveMode('replace'));
            dialog.querySelector('#cw-discard').addEventListener('click', () => renderReview());
          } catch (error) {
            alert('改写失败：' + (error.message || error));
          } finally {
            btn.disabled = false; btn.textContent = '按选中意见改写本章';
          }
        });
      } catch (error) {
        bodyBox.innerHTML = `<div class="error">${esc(error.message)}</div>`;
      }
    };

    // ---- 上下文来源 ----
    const renderContext = async () => {
      tabs.forEach((t) => t.classList.toggle('active', t.dataset.ctab === 'context'));
      bodyBox.innerHTML = `<div class="muted">加载上下文来源…</div>`;
      try {
        const { context } = await api(`/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(chapterId)}/context`);
        if (!context) { bodyBox.innerHTML = `<div class="muted">本章还没有写作运行记录。</div>`; return; }
        bodyBox.innerHTML = `
          <div class="muted" style="margin-bottom:8px">估算上下文 ${context.contextTokens == null ? '—' : fmtNum(context.contextTokens)} tokens · ${context.overBudget ? '超出预算' : '在预算内'} · ${context.snapshotTrimmed ? '快照已裁剪' : '快照完整'}</div>
          <table><thead><tr><th>段</th><th class="num">tokens</th><th>状态</th></tr></thead><tbody>${(context.sections || []).map((s) => `<tr><td class="mono">${esc(s.key)}</td><td class="num">${fmtNum(s.tokens)}</td><td>${s.included ? (s.truncated ? '已截断' : '保留') : '丢弃'}</td></tr>`).join('')}</tbody></table>
          ${(context.dropped || []).length ? `<div class="muted" style="margin-top:8px">被丢弃：${context.dropped.map((d) => esc(d)).join('、')}</div>` : ''}`;
      } catch (error) {
        bodyBox.innerHTML = `<div class="error">${esc(error.message)}</div>`;
      }
    };

    // ---- 影响分析 ----
    const renderImpact = async () => {
      tabs.forEach((t) => t.classList.toggle('active', t.dataset.ctab === 'impact'));
      bodyBox.innerHTML = `<div class="muted">分析本章变化的影响…</div>`;
      try {
        const r = await api(`/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(chapterId)}/impact`);
        if (!r.count) { bodyBox.innerHTML = `<div class="muted">本章变化没有影响后续章节。</div>`; return; }
        bodyBox.innerHTML = `<div class="muted" style="margin-bottom:8px">本章变化可能影响 ${r.count} 处后续内容：</div>`
          + r.findings.map((f) => `<div class="muted">· ${esc(f)}</div>`).join('');
      } catch (error) {
        bodyBox.innerHTML = `<div class="error">${esc(error.message)}</div>`;
      }
    };

    // ---- 版本 ----
    const renderRevisions = async () => {
      tabs.forEach((t) => t.classList.toggle('active', t.dataset.ctab === 'revisions'));
      bodyBox.innerHTML = `<div class="muted">加载版本…</div>`;
      try {
        const { revisions } = await api(`/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(chapterId)}/revisions`);
        bodyBox.innerHTML = `
          <table>
            <thead><tr><th class="num">v</th><th>来源</th><th class="num">字数</th><th>时间</th><th></th></tr></thead>
            <tbody>${revisions.map((r) => `<tr>
                <td class="num">${r.version}</td>
                <td>${esc(r.source)}</td>
                <td class="num">${fmtNum(r.words)}</td>
                <td class="mono">${fmtTime(r.createdAt)}</td>
                <td class="num"><button class="btn small" data-rev="${esc(r.revisionId)}">查看</button> <button class="btn small" data-diff="${esc(r.revisionId)}">对比当前</button></td>
              </tr>`).join('')}</tbody>
          </table>`;
        bodyBox.querySelectorAll('[data-rev]').forEach((btn) => btn.addEventListener('click', async () => {
          const { content } = await api(`/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(chapterId)}/revisions/${encodeURIComponent(btn.dataset.rev)}`);
          const view = document.createElement('dialog');
          view.innerHTML = `<h3>旧版正文</h3><div class="reader" style="max-height:50vh;white-space:pre-wrap">${esc(content)}</div><div class="actions"><button class="btn" id="vr-close">关闭</button></div>`;
          document.body.appendChild(view); view.showModal();
          view.querySelector('#vr-close').addEventListener('click', () => { view.close(); view.remove(); });
        }));
        bodyBox.querySelectorAll('[data-diff]').forEach((btn) => btn.addEventListener('click', async () => {
          try {
            const { content } = await api(`/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(chapterId)}/revisions/${encodeURIComponent(btn.dataset.diff)}`);
            const cur = readCurrentText() || payload.content;
            const view = document.createElement('dialog');
            view.style.width = 'min(900px, 96vw)';
            view.innerHTML = `<h3>与当前版本对比（红=旧版删除，绿=当前新增）</h3><div class="reader" style="max-height:52vh;white-space:pre-wrap">${paragraphDiffHtml(content, cur)}</div><div class="actions"><button class="btn" id="vd-close">关闭</button></div>`;
            document.body.appendChild(view);
            view.showModal();
            view.querySelector('#vd-close').addEventListener('click', () => { view.close(); view.remove(); });
          } catch (error) {
            alert('对比失败：' + (error.message || error));
          }
        }));
      } catch (error) {
        bodyBox.innerHTML = `<div class="error">${esc(error.message)}</div>`;
      }
    };

    dialog.querySelectorAll('[data-ctab]').forEach((t) => t.addEventListener('click', () => {
      if (t.dataset.ctab === 'body') renderBody(readCurrentText() || payload.content);
      else if (t.dataset.ctab === 'blueprint') renderBlueprint();
      else if (t.dataset.ctab === 'review') renderReview();
      else if (t.dataset.ctab === 'context') renderContext();
      else if (t.dataset.ctab === 'impact') renderImpact();
      else renderRevisions();
    }));

    dialog.querySelector('#cw-close').addEventListener('click', () => { dialog.close(); dialog.remove(); });
    renderBody(payload.content);
  } catch (error) {
    alert(error.message);
  }
}

// 局部 AI 改稿：选中文本 → 候选 → 采用或放弃
/** AI 输出区：候选文本先展示，再选择 追加 / 插入到选区后 / 替换。 */
async function showCandidateOutput(opts) {
  const { workId, chapterId, original, candidate, fullText, endOffset, onSaved } = opts;
  const dialog = document.createElement('dialog');
  dialog.style.width = 'min(820px, 94vw)';
  dialog.innerHTML = `
    <h3>AI 输出区</h3>
    <div class="muted">选择如何并入正文（会基于当前正文做过期校验，并保存为新版本）：</div>
    <div class="reader" style="max-height:36vh;margin-top:10px;white-space:pre-wrap">${esc(candidate)}</div>
    <div class="actions" style="justify-content:space-between;flex-wrap:wrap;gap:8px">
      <div class="row" style="gap:8px">
        <button class="btn small" data-mode="append">追加到末尾</button>
        <button class="btn small" data-mode="insert">插入到选区后</button>
        <button class="btn small primary" data-mode="replace">替换选区/全文</button>
      </div>
      <button class="btn small" data-cancel>放弃</button>
    </div>`;
  document.body.appendChild(dialog);
  dialog.showModal();
  const doSave = async (mode) => {
    let content;
    if (mode === 'append') content = `${original}\n${candidate}`;
    else if (mode === 'insert') content = `${original.slice(0, endOffset)}\n${candidate}${original.slice(endOffset)}`;
    else content = fullText;
    try {
      const saved = await api(`/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(chapterId)}/content`, {
        method: 'PUT',
        body: { content, source: 'ai-candidate', baseContent: original },
      });
      alert(`已保存为第 ${saved.version} 个正文版本。`);
      dialog.close();
      dialog.remove();
      onSaved?.(content);
    } catch (error) {
      alert('保存失败：' + (error.message || error));
    }
  };
  dialog.querySelectorAll('[data-mode]').forEach((btn) => btn.addEventListener('click', () => doSave(btn.dataset.mode)));
  dialog.querySelector('[data-cancel]').addEventListener('click', () => { dialog.close(); dialog.remove(); });
}

async function openLocalEdit(dialog, workId, chapterId, original, readCurrentText) {
  const selection = window.getSelection?.();
  const selected = selection && !selection.isCollapsed ? selection.toString() : (readCurrentText() || '');
  const start = selected ? original.indexOf(selected) : -1;
  if (!selected || start < 0) { alert('先在正文里选中一段文字，再进行局部改稿。'); return; }
  const action = prompt('处理方式：rewrite=改写 / expand=扩写 / polish=润色 / continue=续写 / custom=自定义', 'polish');
  if (!action) return;
  const instruction = action === 'custom' ? (prompt('请写明要求：') || '') : '';
  try {
    const result = await api(`/api/works/${encodeURIComponent(workId)}/chapters/${encodeURIComponent(chapterId)}/local-edit`, {
      method: 'POST',
      body: { original, selectionStart: start, selectionEnd: start + selected.length, action, instruction },
    });
    await showCandidateOutput({
      workId,
      chapterId,
      original,
      candidate: result.candidate,
      fullText: result.fullText,
      endOffset: start + selected.length,
      onSaved: (content) => {
        const text = dialog.querySelector('#cw-text');
        if (text) text.textContent = content;
      },
    });
  } catch (error) {
    alert(error.message);
  }
}


function paragraphDiffHtml(oldText, newText) {
  const a = String(oldText || '').split('\n');
  const b = String(newText || '').split('\n');
  const n = a.length;
  const m = b.length;
  if (n * m > 400000) {
    return '<div class="muted">文本较长，已略过逐行 diff，直接查看下方候选。</div>';
  }
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push(esc(a[i])); i += 1; j += 1; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push(`<del style="background:#ffe0e0">${esc(a[i])}</del>`); i += 1; }
    else { out.push(`<ins style="background:#e0ffe0;text-decoration:none">${esc(b[j])}</ins>`); j += 1; }
  }
  while (i < n) { out.push(`<del style="background:#ffe0e0">${esc(a[i])}</del>`); i += 1; }
  while (j < m) { out.push(`<ins style="background:#e0ffe0;text-decoration:none">${esc(b[j])}</ins>`); j += 1; }
  return out.join('\n');
}

// ---------------- Ctrl+K 命令面板 ----------------

export { renderWork, openChapterWorkspace };
