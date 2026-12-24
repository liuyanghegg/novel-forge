import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const src = fileURLToPath(new URL('../src', import.meta.url));
import { resolve } from 'node:path';
const out = process.env.OUT_DIR ? resolve(process.env.OUT_DIR) : fileURLToPath(new URL('../dist-server', import.meta.url));
const version = JSON.parse(readFileSync(`${root}/package.json`, 'utf8')).version;

rmSync(out, { recursive: true, force: true });
mkdirSync(`${out}/server`, { recursive: true });
await build({
  entryPoints: [`${root}/server/index.ts`],
  outfile: `${out}/server/index.js`,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  alias: { '@': src },
  define: { __NOVEL_FORGE_VERSION__: JSON.stringify(version) },
  external: ['expo/fetch'],
  sourcemap: true,
  logLevel: 'info',
});
writeFileSync(`${out}/package.json`, `${JSON.stringify({ type: 'module' }, null, 2)}\n`);
copyFileSync(`${root}/server/start-standalone.mjs`, `${out}/start-standalone.mjs`);
console.log(`Standalone server built: ${out}/server/index.js`);
