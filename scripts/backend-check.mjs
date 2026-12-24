#!/usr/bin/env node
/**
 * 后端一键检查：tsc → lint → vitest →（可选）live 集，输出 JSON 与人读报告。
 * 用法：node scripts/backend-check.mjs [--with-live]
 * 任一必需步骤失败即退出码 1，报告里指明失败层与首个失败用例。
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const withLive = process.argv.includes('--with-live') && Boolean(process.env.LIVE_MODEL_KEY);
const startedAt = new Date();

const steps = [
  { name: 'tsc', layer: 'L0', cmd: 'npx', args: ['tsc', '--noEmit'], timeout: 300_000, required: true },
  { name: 'lint', layer: 'L0', cmd: 'npx', args: ['expo', 'lint'], timeout: 300_000, required: true },
  { name: 'vitest', layer: 'L1', cmd: 'npx', args: ['vitest', 'run'], timeout: 900_000, required: true },
];

if (withLive) {
  steps.push({
    name: 'live',
    layer: 'L2/L3',
    cmd: 'npx',
    args: ['vitest', 'run', '__tests__/live'],
    timeout: 4_200_000,
    required: true,
  });
}

const results = [];
for (const step of steps) {
  const begin = Date.now();
  process.stdout.write(`[backend-check] ${step.name} (${step.layer}) ... `);
  const run = spawnSync(step.cmd, step.args, {
    cwd: process.cwd(),
    encoding: 'utf8',
    timeout: step.timeout,
    env: process.env,
  });
  const code = run.status ?? (run.error ? -1 : 0);
  const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
  const passed = code === 0;
  results.push({
    name: step.name,
    layer: step.layer,
    passed,
    exitCode: code,
    durationMs: Date.now() - begin,
    tail: output.trim().split('\n').slice(-12).join('\n'),
  });
  console.log(passed ? 'ok' : `FAILED (exit ${code})`);
  if (!passed && step.required) break;
}

const failed = results.filter((item) => !item.passed);
const date = startedAt.toISOString().slice(0, 10);
const stamp = startedAt.toISOString().replace(/[:.]/g, '-');
const reportDir = join(process.cwd(), 'docs', 'reports');
mkdirSync(reportDir, { recursive: true });

const payload = {
  generatedAt: startedAt.toISOString(),
  withLive,
  ok: failed.length === 0,
  steps: results,
};
writeFileSync(join(reportDir, `backend-${stamp}.json`), JSON.stringify(payload, null, 2));

const lines = [
  `# 后端检查报告 ${date}`,
  '',
  `- 结果：${failed.length === 0 ? '全部通过' : `${failed.length} 项失败`}`,
  `- 含真实模型：${withLive ? '是' : '否'}`,
  '',
  '| 步骤 | 层 | 结果 | 耗时 |',
  '|---|---|---|---|',
  ...results.map(
    (item) =>
      `| ${item.name} | ${item.layer} | ${item.passed ? '通过' : `失败（exit ${item.exitCode}）`} | ${(
        item.durationMs / 1000
      ).toFixed(1)}s |`
  ),
  '',
  ...(failed.length > 0
    ? [
        '## 失败详情',
        '',
        ...failed.map((item) => `### ${item.name}\n\n\`\`\`\n${item.tail}\n\`\`\``),
      ]
    : [
        '## 说明',
        '',
        '层次定义：L0 = tsc + lint（本报告）；L1 = 单测与 mock 集成（本报告 vitest）；L2 = mock 长跑闭环（`chunked30Mock` / `resumeRun` / `retryRejected`，已包含在 L1）；L3 = 真实模型（需 `--with-live`）。',
        '',
        '所有必需步骤通过；live 未开启时请在需要时执行 `node scripts/backend-check.mjs --with-live`。',
        '',
        '成本与长跑：`npx vitest run __tests__/liveAutoWrite.test.ts` 结束后会打印 `COST_REPORT`（逐章 tokens/耗时/attempts）与 `CONSISTENCY`，可直接归档到本目录。',
      ]),
];
writeFileSync(join(reportDir, `backend-${date}.md`), lines.join('\n') + '\n');

console.log(`\n报告：docs/reports/backend-${date}.md`);
if (failed.length > 0) {
  console.error('失败步骤：', failed.map((item) => `${item.name}(${item.layer})`).join(', '));
  process.exit(1);
}