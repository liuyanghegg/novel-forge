// Node ESM 解析钩子：把 `@/xxx` 映射到 dist-server/src/xxx.js
// 源码里大量使用 `@/` 别名（tsc 不重写 import 说明符），服务端运行时靠这里兜住。
//
// 两件事：
// 1. `@/` 别名 → 绝对路径（支持目录 → index.js，与 vitest 解析一致）；
// 2. 源码内的相对 import 不带扩展名（`./migrations`），ESM 必须补 `.js`。
import { existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SRC_BASE = new URL('../dist-server/src/', import.meta.url);

function resolveFile(url) {
  const candidates = [url.href, `${url.href}.js`, `${url.href}/index.js`];
  for (const candidate of candidates) {
    try {
      const file = fileURLToPath(candidate);
      if (existsSync(file) && statSync(file).isFile()) return candidate;
    } catch {
      // 非法 URL 直接跳过
    }
  }
  return null;
}

export async function resolve(specifier, context, next) {
  if (specifier.startsWith('@/')) {
    const base = new URL(specifier.slice(2), SRC_BASE);
    const found = resolveFile(base);
    return next(found ?? `${base.href}.js`, context);
  }

  // 相对 / 绝对路径但没有扩展名：补 .js 或 /index.js
  const isPathLike = specifier.startsWith('./') || specifier.startsWith('../') || specifier.startsWith('/');
  if (isPathLike && !/\.[a-z0-9]+$/i.test(specifier) && context.parentURL) {
    const base = new URL(specifier, context.parentURL);
    const found = resolveFile(base);
    if (found) return next(found, context);
  }

  return next(specifier, context);
}