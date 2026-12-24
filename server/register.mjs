// 启动入口：node --import ./server/register.mjs dist-server/server/index.js
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';

register('./alias-hook.mjs', pathToFileURL(import.meta.filename));
