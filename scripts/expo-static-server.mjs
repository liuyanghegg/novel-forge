// 静态 Expo Web 验收服务器：仅为本地预览补 COOP/COEP 头。
import { createServer } from 'node:http';
import { readFile, stat, readdir } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../dist-author-web', import.meta.url));
const workerDir = resolve(root, '_expo/static/js/web');
const workerFile = (await readdir(workerDir)).find((name) => name.startsWith('worker-') && name.endsWith('.js'));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png', '.ico': 'image/x-icon', '.ttf': 'font/ttf' };
createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    let file = pathname === '/worker' && workerFile
      ? resolve(workerDir, workerFile)
      : resolve(root, `.${pathname}`);
    if (!file.startsWith(root)) { res.writeHead(400).end(); return; }
    try { if ((await stat(file)).isDirectory()) file = resolve(root, 'index.html'); }
    catch { file = resolve(root, 'index.html'); }
    const data = pathname === '/worker'
      ? `${await readFile(file, 'utf8')}\n__r(852);`
      : await readFile(file);
    res.writeHead(200, {
      'Content-Type': types[extname(file)] ?? 'application/octet-stream',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Cache-Control': 'no-store',
    });
    res.end(data);
  } catch { res.writeHead(404).end(); }
}).listen(19092, '127.0.0.1', () => console.log('Static Expo preview: http://127.0.0.1:19092'));
