#!/usr/bin/env node
// 可独立运行的服务端入口：无需 npm 安装，使用编译后的单文件和内置 node:sqlite。
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
process.env.WEB_ROOT = process.env.WEB_ROOT ?? resolve(root, '../web');
process.env.DATA_DIR = process.env.DATA_DIR ?? resolve(root, 'data');
process.env.PATROL_INTERVAL_MS = process.env.PATROL_INTERVAL_MS ?? '300000';

if (!existsSync(resolve(root, 'server/index.js'))) {
  console.error('缺少 dist-server/server/index.js；请先 npm run server:bundle');
  process.exit(1);
}
if (!process.env.MODEL_API_KEY) {
  console.error('缺少 MODEL_API_KEY；模型密钥只通过环境注入，不写入发布包。');
  process.exit(1);
}
process.argv[1] = resolve(root, 'server/index.js');
await import('./server/index.js');
