#!/usr/bin/env bash
# 小说工坊 · NAS 常驻服务启动脚本（含巡检 worker）
set -euo pipefail
cd "$(dirname "$0")/runtime-beta"
set -a
. ./.env.server
set +a
export WEB_ROOT="$(cd .. && pwd)/web"
export DATA_DIR="$(pwd)/data"
exec node ../dist-server/start-standalone.mjs
