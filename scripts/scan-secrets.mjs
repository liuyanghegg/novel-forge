#!/usr/bin/env node
/**
 * 密钥扫描（G7 门禁）：在提交前拦下 API Key / token 误入仓库。
 *
 * 规则：
 *  - 只扫「会被提交的文件」（git ls-files），不扫 node_modules / dist-server / data；
 *  - 命中即 exit 1；允许清单里的「测试占位值」只提示不阻断，且必须在文件里写明用途；
 *  - 不打印完整密钥，只打印前 4 位 + 长度，避免扫描日志二次泄露。
 *
 * 用法：
 *   node scripts/scan-secrets.mjs          # 扫描当前已跟踪文件
 *   node scripts/scan-secrets.mjs --staged  # 只扫暂存区（pre-commit 场景）
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const PATTERNS = [
  { name: 'OpenAI 风格 key', re: /\bsk-[A-Za-z0-9_-]{20,}/g },
  { name: 'GitHub PAT', re: /\bgh[pousr]_[A-Za-z0-9]{20,}/g },
  { name: 'Anthropic key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{30,}/g },
  { name: 'Bearer 硬编码', re: /Bearer\s+[A-Za-z0-9._-]{24,}/g },
  { name: '私钥块', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
  // 阈值 12：放过测试里的 'fake' / 'unused' 之类的占位值
  { name: 'apiKey 字面量', re: /apiKey\s*:\s*['"][^'"\n]{12,}['"]/g },
  { name: 'token 赋值', re: /(?:SERVER_TOKEN|MODEL_API_KEY|AUTH_TOKEN)\s*[:=]\s*['"][^'"\n]{8,}['"]/g },
];

/** 允许清单：文件 + 原因。命中的仍然打印，但不阻断（发版前必须清空）。 */
const ALLOWLIST = [];

const TEXT_EXT = /\.(ts|tsx|js|mjs|cjs|json|md|yml|yaml|sh|sql|css|html)$/i;
const SKIP_PATH = /^(node_modules|dist-server|dist-web|build-out|dist-smoke2|data|backups|screenshots)\//;

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist-server',
  'dist-web',
  'build-out',
  'dist-smoke2',
  'data',
  'backups',
  'screenshots',
  '.expo',
  'ios',
  'android',
]);

/** git 可用就用 ls-files（尊重 .gitignore）；环境异常时退回遍历目录。 */
function listFiles(staged) {
  try {
    const args = staged ? ['diff', '--cached', '--name-only', '--diff-filter=ACMRT'] : ['ls-files'];
    const out = execFileSync('git', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: cleanGitEnv(),
    });
    return out
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .filter((file) => !SKIP_PATH.test(file))
      .filter((file) => TEXT_EXT.test(file));
  } catch {
    console.log('（git 不可用，改为遍历工作区）');
    return walk('.');
  }
}

/** 某些沙箱会注入不完整的 GIT_CONFIG_COUNT/KEY/VALUE，导致 git 直接报错；这里剔除。 */
function cleanGitEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)$/.test(key)) delete env[key];
  }
  return env;
}

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) files.push(...walk(full));
    else if (TEXT_EXT.test(entry)) files.push(full.replace(/^\.\//, ''));
  }
  return files;
}

function isAllowlisted(file, patternName) {
  return ALLOWLIST.some((entry) => entry.file === file && entry.pattern === patternName);
}

function mask(value) {
  const head = value.slice(0, 4);
  return `${head}…(${value.length} 字符)`;
}

const staged = process.argv.includes('--staged');
const files = listFiles(staged);
const findings = [];
const allowed = [];

for (const file of files) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  const lines = text.split('\n');
  for (const { name, re } of PATTERNS) {
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      re.lastIndex = 0;
      let match;
      while ((match = re.exec(line)) !== null) {
        const value = match[0];
        const hit = { file, line: index + 1, pattern: name, sample: mask(value) };
        if (isAllowlisted(file, name)) allowed.push(hit);
        else findings.push(hit);
      }
    }
  }
}

if (allowed.length > 0) {
  console.log('允许清单命中（不阻断，发版前需清理）：');
  for (const hit of allowed) {
    console.log(`  ~ ${hit.file}:${hit.line} [${hit.pattern}] ${hit.sample}`);
  }
}

if (findings.length > 0) {
  console.error('发现疑似密钥（已阻断）：');
  for (const hit of findings) {
    console.error(`  x ${hit.file}:${hit.line} [${hit.pattern}] ${hit.sample}`);
  }
  console.error(`\n共 ${findings.length} 处。若确为误报，在 scripts/scan-secrets.mjs 的 ALLOWLIST 中登记原因。`);
  process.exit(1);
}

console.log(`密钥扫描通过：检查 ${files.length} 个文件，无阻断项。`);
process.exit(0);
