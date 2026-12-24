import { chromium } from 'playwright-core';
import { mkdir } from 'node:fs/promises';

const BASE = process.env.SHOT_URL ?? 'http://127.0.0.1:8788';
const OUT = process.env.SHOT_OUT ?? 'docs/public/shots';
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH ?? chromium.executablePath(),
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

async function shot(page, name) {
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
  console.log('shot', name);
}

try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept().catch(() => {}));
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 15000 });
  await page.waitForSelector('#login-form', { timeout: 15000 });
  await shot(page, '01-login');

  await page.fill('input[name="username"]', 'admin');
  await page.fill('input[name="password"]', 'novelforge-beta');
  await page.click('#login-form button[type="submit"]');
  await page.waitForSelector('.work-card', { timeout: 20000 });
  await page.waitForTimeout(800);
  await shot(page, '02-works');

  await page.click('.work-card');
  await page.waitForTimeout(1800);
  await shot(page, '03-work-detail');

  await page.evaluate(() => { location.hash = '#/feedback'; });
  await page.waitForTimeout(1400);
  await shot(page, '04-feedback');

  await page.evaluate(() => { location.hash = '#/jobs'; });
  await page.waitForTimeout(1200);
  await shot(page, '05-jobs');

  await ctx.close();

  const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true });
  const mp = await mctx.newPage();
  mp.on('dialog', (d) => d.accept().catch(() => {}));
  await mp.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 15000 });
  await mp.waitForSelector('#login-form', { timeout: 15000 });
  await mp.fill('input[name="username"]', 'admin');
  await mp.fill('input[name="password"]', 'novelforge-beta');
  await mp.click('#login-form button[type="submit"]');
  await mp.waitForSelector('.work-card', { timeout: 20000 });
  await mp.waitForTimeout(800);
  await mp.screenshot({ path: `${OUT}/10-mobile-works.png`, fullPage: true });
  console.log('shot 10-mobile-works');
  await mctx.close();
} finally {
  await browser.close();
}