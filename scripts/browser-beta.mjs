import { chromium } from 'playwright-core';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const evidence = process.env.BROWSER_REPORT_DIR ?? `${root}/docs/reports/browser-beta`;
await mkdir(evidence, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH ?? chromium.executablePath(),
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const report = { url: process.env.BROWSER_URL ?? 'http://127.0.0.1:18788', checks: [], consoleErrors: [], failedRequests: [] };
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const page = await context.newPage();
page.on('pageerror', (error) => report.consoleErrors.push(error.message));
page.on('console', (message) => { if (message.type() === 'error') report.consoleErrors.push(message.text()); });
page.on('response', (response) => { if (response.status() >= 400) report.failedRequests.push({ url: response.url(), status: response.status() }); });
page.on('dialog', async (dialog) => {
  console.log('DIALOG', dialog.message());
  report.dialogs ??= [];
  report.dialogs.push(dialog.message());
  await dialog.accept();
});
const check = (name, detail) => {
  report.checks.push({ name, result: 'PASS', detail });
  console.log(`PASS ${name}${detail ? ` ${JSON.stringify(detail)}` : ''}`);
};
const screenshot = async (name) => page.screenshot({ path: `${evidence}/${name}.png`, fullPage: true });
const overflow = async () => page.evaluate(() => ({
  viewport: innerWidth,
  document: document.documentElement.scrollWidth,
  body: document.body.scrollWidth,
}));
try {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const healthy = await page.goto(report.url, { waitUntil: 'domcontentloaded', timeout: 3000 }).then((response) => response?.ok()).catch(() => false);
    if (healthy) break;
    await page.waitForTimeout(100);
  }
  await page.locator('#login-form').waitFor({ timeout: 10000 });
  await screenshot('01-login-desktop');
  check('登录页加载', await page.title());
  await page.locator('[name="username"]').fill('admin');
  await page.locator('[name="password"]').fill(process.env.BROWSER_PASSWORD ?? 'beta-local-password');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.locator('#new-work').waitFor();
  await screenshot('02-works-empty-desktop');
  check('登录进入作品页');

  await page.locator('#new-work').click();
  await page.locator('dialog').waitFor();
  await page.locator('dialog [name="name"]').fill('浏览器 Beta 验收');
  await page.locator('dialog [name="genre"]').fill('现实');
  await page.locator('dialog [name="premise"]').fill('一位渡口看守人收到一封迟到二十年的信。');
  await page.locator('dialog [name="targetWords"]').fill('600');
  await page.waitForFunction(() => document.querySelector('dialog [name="model"]').value.length > 0);
  await screenshot('03-new-work-dialog');
  await page.locator('dialog #create').click();
  await page.locator('#generate').waitFor();
  check('页面创建作品并进入详情');
  await screenshot('04-work-empty');

  await page.locator('#generate').click();
  const chapterDialog = page.locator('dialog [name="chapters"]');
  const hasChapterDialog = await chapterDialog
    .waitFor({ state: 'visible', timeout: 1500 })
    .then(() => true)
    .catch(() => false);
  if (hasChapterDialog) {
    await chapterDialog.fill('1');
    await page.locator('dialog #submit').click();
  }
  await page.locator('#log').waitFor();
  await page.waitForFunction(() => document.querySelector('#log')?.textContent.includes('作业完成'), undefined, { timeout: 180000 });
  check('生成作业进度更新到完成');
  await page.waitForFunction(() => document.querySelector('.page-head')?.textContent.includes('完成'), undefined, { timeout: 60000 });
  await screenshot('05-job-complete');
  await page.getByRole('button', { name: '阅读', exact: true }).click();
  await page.locator('dialog .reader').waitFor();
  const content = await page.locator('dialog .reader').textContent();
  if (!content || content.trim().length < 100) throw new Error('阅读正文为空或过短');
  await screenshot('06-reading-dialog');
  check('页面打开章节阅读器', { characters: content.length });
  await page.locator('dialog #cw-close, dialog #close').first().click();

  await page.locator('a[href="#/works"]').first().click();
  await page.locator('.work-card').first().click();
  await page.locator('[data-tab="tasks"]').click();
  await page.locator('[data-download$="|fulltext.md|md"]').waitFor();
  const downloadEvent = page.waitForEvent('download');
  await page.locator('[data-download$="|fulltext.md|md"]').click();
  const download = await downloadEvent;
  const path = await download.path();
  const text = await readFile(path, 'utf8');
  if (!text.includes('## 第1章') || text.trim().length < 120) throw new Error('下载正文内容不正确');
  await download.saveAs(`${evidence}/browser-fulltext.md`);
  check('页面按钮下载正文', { filename: download.suggestedFilename(), bytes: text.length });

  for (const tab of ['library', 'tasks', 'prompts', 'check']) {
    await page.locator(`[data-tab="${tab}"]`).click();
    // 只要求面板渲染出内容；真实模型可能写入实体，固定文案并不稳定。
    await page.waitForFunction(() => {
      const panel = document.querySelector('#work-panel');
      return panel && panel.textContent.trim().length > 0 && !panel.textContent.includes('加载中');
    }, undefined, { timeout: 30000 });
    check(`作品标签页 ${tab} 可用`);
  }
  await page.locator('[data-tab="tasks"]').click();
  await page.waitForFunction(() => document.querySelector('#work-panel')?.textContent.includes('检查点'));
  await page.locator('[data-restore]').first().waitFor();
  await page.locator('[data-restore]').first().click();
  await page.waitForFunction(() => document.querySelector('#chapter-rows') !== null);
  await page.waitForTimeout(250);
  if (!report.dialogs.some((message) => message.startsWith('已回滚：'))) {
    throw new Error(`检查点回滚未成功：${JSON.stringify(report.dialogs)}`);
  }
  if (report.dialogs.some((message) => message.includes('非法') || message.includes('不存在'))) {
    throw new Error(`页面操作出现错误：${JSON.stringify(report.dialogs)}`);
  }
  check('页面执行检查点回滚');

  await page.locator('[data-tab="check"]').click();
  await page.locator('[data-check="acceptance"]').click();
  await page.locator('#ci-run').click();
  await page.locator('#acc-body table').waitFor();
  await screenshot('07-acceptance-dialog');
  check('页面打开连贯性验收');
  await page.locator('#acc-close').click();
  await page.locator('[data-check="drift"]').click();
  await page.locator('#ci-run').click();
  await page.locator('#drift-body table').waitFor();
  check('页面打开漂移分析');
  await page.locator('#drift-close').click();

  await page.locator('[data-view="feedback"]').click();
  await page.locator('#fb-new').click();
  await page.locator('dialog [name="title"]').fill('浏览器验收反馈');
  await page.locator('dialog [name="body"]').fill('通过浏览器提交一条 Beta 验收反馈，确认表单与详情可用。');
  await page.locator('#fb-submit').click();
  await page.locator('[data-fb]').first().waitFor();
  await page.locator('[data-fb]').first().click();
  await page.locator('#fb-detail').waitFor();
  await page.waitForFunction(() => document.querySelector('#fb-detail')?.textContent.includes('浏览器验收反馈'));
  check('页面提交反馈并查看详情');
  await page.locator('#fb-close').click();

  await page.locator('[data-view="account"]').click();
  await page.locator('#new-user').waitFor();
  await screenshot('08-account-desktop');
  check('账号与模型页面可用');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('[data-view="works"]').click();
  await page.locator('.work-card').first().click();
  await page.locator('#generate').waitFor();
  const mobile = await overflow();
  if (mobile.document > mobile.viewport || mobile.body > mobile.viewport) throw new Error(`手机页面横向溢出 ${JSON.stringify(mobile)}`);
  await screenshot('09-work-mobile');
  check('390px 手机宽度无横向溢出', mobile);
  await page.locator('[data-tab="tasks"]').click();
  await page.locator('[data-download]').first().waitFor();
  const mobileExport = await overflow();
  if (mobileExport.document > mobileExport.viewport) throw new Error(`手机导出页横向溢出 ${JSON.stringify(mobileExport)}`);
  await screenshot('10-export-mobile');
  check('手机宽度导出按钮可达', mobileExport);

  await page.locator('#back').click();
  await page.locator('.work-card').first().waitFor();
  await screenshot('11-works-mobile');
  report.result = 'PASS';
} catch (error) {
  report.result = 'FAIL';
  report.error = error.stack;
  await screenshot('failure');
  console.error(error.stack);
  process.exitCode = 1;
} finally {
  await writeFile(`${evidence}/report.json`, `${JSON.stringify(report, null, 2)}\n`);
  await browser.close();
  console.log(`REPORT ${evidence}/report.json`);
}
