import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * UI 冒烟测试（静态结构 + 接口契约）：
 * 不跑浏览器，只断言「页面元素存在、调用的接口存在、没有明显断链」。
 * 真正的交互验证靠 `server.web.test.ts` 的 API 用例与手工验收。
 */

const webFiles = [
  'web/app.js',
  'web/shell.js',
  'web/apiClient.js',
  'web/stream.js',
  'web/views/works.js',
  'web/views/workspace.js',
  'web/views/jobs.js',
  'web/views/feedback.js',
  'web/views/account.js',
];
const app = webFiles.map((file) => readFileSync(join(process.cwd(), file), 'utf8')).join('\n');
const html = readFileSync(join(process.cwd(), 'web', 'index.html'), 'utf8');
const css = readFileSync(join(process.cwd(), 'web', 'app.css'), 'utf8');
const serverFiles = [
  'server/http.ts',
  'server/jobs.ts',
  'server/routes/works.ts',
  'server/routes/workEditor.ts',
  'server/routes/workExtras.ts',
  'server/routes/jobs.ts',
  'server/routes/feedback.ts',
  'server/routes/admin.ts',
  'server/routes/authoring.ts',
];
const http = serverFiles.map((file) => readFileSync(join(process.cwd(), file), 'utf8')).join('\n');

describe('控制台页面清单', () => {
  it('导航包含 作品/作业/反馈/账号', () => {
    expect(app).toContain("['works', '作品']");
    expect(app).toContain("['jobs', '作业']");
    expect(app).toContain("['feedback', '反馈']");
    expect(app).toContain("['account', '账号']");
  });

  it('作品详情工作区包含创作/写作/大纲/设定/参考/检查/提示词/任务', () => {
    // 标签由 WORK_TABS 定义动态渲染
    expect(app).toContain('WORK_TABS');
    for (const key of ["story", "writing", "outline", "library", "references", "check", "prompts", "tasks"]) {
      expect(app).toContain(`key: '${key}'`);
    }
    expect(app).toContain('data-tab="${tab.key}"');
  });

  it('导出用按钮 + blob 下载（不用裸 <a href>，避免 SPA 路由干扰）', () => {
    expect(app).toContain('data-download');
    expect(app).toContain('URL.createObjectURL');
    expect(app).toContain("link.download");
  });

  it('检查点有回滚入口且带二次确认', () => {
    expect(app).toContain('data-restore');
    expect(app).toContain("confirm: true");
    expect(app).toContain('安全检查点');
  });

  it('每个页面渲染函数都存在', () => {
    for (const fn of [
      'renderLogin',
      'renderWorks',
      'renderWork',
      'renderJobs',
      'renderJob',
      'renderFeedback',
      'renderAccount',
    ]) {
      expect(app).toContain(`function ${fn}(`);
    }
  });

  it('反馈相关函数齐全', () => {
    for (const fn of ['renderFeedback', 'showFeedbackDialog', 'showFeedbackDetail']) {
      expect(app).toContain(`function ${fn}(`);
    }
    expect(app).toContain('loadFeedbackList');
    expect(app).toContain('showFeedbackDialog');
    expect(app).toContain('showFeedbackDetail');
  });

  it('静态资源引用正确', () => {
    expect(html).toContain('/app.js');
    expect(html).toContain('/app.css');
    expect(css.length).toBeGreaterThan(2000);
  });

  it('创作流程采用中文步骤名，提示词用中文标题', () => {
    expect(app).toContain('DECISION_STEP_LABELS');
    expect(app).toContain("chapter_final: '最终正文'");
    expect(app).toContain('【】标题和输出格式受保护');
    expect(app).not.toContain('英文标记中文说明');
    expect(app).not.toContain('promptGlossary');
  });

  it('打开章节正文后收起下方工作区，且章名不重复编号', () => {
    expect(app).toContain('chapterHeadingText');
    expect(app).toContain("classList.toggle('chapter-reading'");
    expect(css).toContain('.work-main.chapter-reading #work-tabs');
  });

  it('设定档案按人物、地点等分类合并，点开看变化历程', () => {
    expect(app).toContain('ARCHIVE_GROUPS');
    expect(app).toContain('ARCHIVE_CATEGORIES');
    expect(app).toContain('renderArchiveDetail');
    expect(app).toContain('showArchiveHistoryDialog');
    expect(app).toContain('mm-tree');
    expect(css).toContain('.archive-card');
    expect(app).toContain('DOSSIER_FIELD_LABELS');
    expect(app).toContain('profileEntriesForKind');
    expect(app).toContain('变化历程');
    expect(app).toContain('交际与关系');
  });

  it('创作过程用白话步骤卡片展示，不堆技术字段', () => {
    expect(app).toContain('RUN_STAGE_DESC');
    expect(app).toContain('RUN_SECTION_LABEL');
    expect(app).toContain('写作前参考了这些资料');
    expect(app).toContain('runDurationText');
    expect(app).toContain('friendlyRunError');
  });

  it('大纲默认只露简介，出场/伏笔/节拍折叠，摘要走独立弹窗', () => {
    expect(app).toContain('class="outline-goal"');
    expect(app).toContain('details class="outline-fold"');
    expect(app).toContain('data-outline-digest');
    expect(app).toContain('function showOutlineDigestDialog');
    expect(app).toContain('class="outline-digest-body"');
    expect(app).not.toContain('<strong>章摘要：</strong>');
    expect(css).toContain('.outline-fold');
    expect(css).toContain('.outline-digest-body');
  });

  it('大纲的出场与伏笔按分类折叠，点击走树状弹窗而非跳页', () => {
    expect(app).toContain('data-outline-entity');
    expect(app).toContain('data-outline-foreshadow');
    expect(app).toContain('outline-chip-group');
    expect(app).toContain('showArchiveHistoryDialog(entry, label)');
    expect(app).toContain("showArchiveHistoryDialog(entry, '伏笔')");
    expect(app).not.toContain('data-jump-entity');
    expect(app).not.toContain('data-jump-foreshadow');
    expect(css).toContain('.outline-chip-group');
  });

  it('伏笔流转展示埋设与回收说明', () => {
    expect(app).toContain('setupDescription');
    expect(app).toContain('payoffDescription');
    expect(app).toContain('埋设：');
    expect(app).toContain('回收：');
    expect(http).toContain('setupDescription');
    expect(http).toContain('payoffDescription');
  });

  it('大纲左栏提供阶段导航、一键规划和分章跳转', () => {
    expect(app).toContain('renderOutlineRail');
    expect(app).toContain('data-outline-stage');
    expect(app).toContain('data-outline-jump');
    expect(app).toContain('outline-stage-select');
    expect(app).toContain('outline-stage-note');
    expect(app).toContain('outline-plan-mode');
    expect(app).toContain('outline-plan-count');
    expect(app).toContain('outline-plan-guidance');
    expect(app).toContain('/lifecycle/generate');
    expect(css).toContain('.outline-console');
    expect(css).toContain('.outline-rail-actions');
  });
});

describe('前端调用的接口都必须存在于后端', () => {
  const endpoints = [
    '/api/auth/login',
    '/api/auth/me',
    '/api/auth/logout',
    '/api/works',
    '/api/jobs',
    '/api/models',
    '/api/feedback',
    '/api/admin/users',
    '/api/admin/patrol',
    '/api/health',
  ];

  it.each(endpoints)('%s 在 http.ts 里有对应路由', (endpoint) => {
    expect(http).toContain(endpoint);
  });

  it('作品子资源接口齐全（chapters/entities/facts/checkpoints/acceptance/drift）', () => {
    for (const suffix of ['chapters', 'entities', 'facts', 'checkpoints', 'acceptance', 'drift']) {
      expect(http).toContain(`/${suffix}`);
    }
  });

  it('导出下载接口存在', () => {
    // 路由是正则字面量：/export\/([^/]+)$/
    expect(http).toContain('export');
    expect(http).toContain('Content-Disposition');
  });
});

describe('反馈 UI 的交互契约', () => {
  it('提交时带 CSRF 头（走统一 api 封装）', () => {
    expect(app).toContain("'X-CSRF-Token'");
  });

  it('状态标签覆盖全部状态', () => {
    for (const status of ['open', 'triaged', 'accepted', 'fixed', 'rejected', 'duplicate']) {
      expect(app).toContain(`${status}:`);
    }
  });

  it('分类标签覆盖五类', () => {
    for (const category of ['bug', 'ux', 'content', 'feature', 'other']) {
      expect(app).toContain(`${category}:`);
    }
  });

  it('详情页展示判定证据与处理轨迹', () => {
    expect(app).toContain('巡检判定');
    expect(app).toContain('处理轨迹');
    expect(app).toContain('verdict.evidence');
  });

  it('修复队列与待复核队列有入口和渲染', () => {
    expect(app).toContain('data-queue="repair"');
    expect(app).toContain('data-queue="review"');
    expect(app).toContain('loadQueue');
    expect(app).toContain('showReviewDialog');
    expect(app).toContain('标记已修复');
  });

  it('账号页可配置自己的模型（Key 脱敏）', () => {
    expect(app).toContain('renderModelPanel');
    expect(app).toContain('apiKeyMasked');
    expect(app).toContain('我的模型');
    expect(app).toContain('测试连通性');
  });

  it('作品页助手是右侧常驻侧栏，不是独立标签', () => {
    expect(app).toContain('renderAssistant');
    expect(app).toContain('/chat');
    expect(app).toContain('work-assistant');
    expect(app).toContain('assistant-body');
    expect(css).toContain('.work-assistant');
    // 助手已经移出标签栏，不应再作为 data-panel 存在
    expect(css).not.toContain('.ai-fab');
  });

  it('助手输出走 SSE 流式，并实时显示工具调用', () => {
    expect(app).toContain('text/event-stream');
    expect(app).toContain('tool_start');
    expect(app).toContain('tool_end');
    expect(app).toContain('chat-tool-line');
  });

  it('助手页有快捷提问', () => {
    expect(app).toContain('as-quick');
    expect(app).toContain('QUICK');
  });

  it('作品可删除：卡片与详情页都有入口，且需输名确认', () => {
    expect(app).toContain('data-delete-work');
    expect(app).toContain('id="delete-work"');
    expect(app).toContain('async function deleteWork');
    expect(app).toContain('书名不一致');
    // 删除按钮不能冒泡进作品详情
    expect(app).toContain('event.stopPropagation()');
  });

  it('管理员才有「立即巡检」按钮', () => {
    expect(app).toContain("data-patrol");
    expect(app).toContain('isAdmin');
  });
});
