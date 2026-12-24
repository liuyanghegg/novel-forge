#!/usr/bin/env bash
# 小说工坊常驻守护：崩溃自动重启，巡检 worker 随进程恢复。
set -uo pipefail
cd "$(dirname "$0")"
LOG="runtime-beta/server.log"
while true; do
  echo "[$(date -Is)] [supervise] starting novel-forge server" >>"$LOG"
  ./start-server.sh >>"$LOG" 2>&1
  code=$?
  echo "[$(date -Is)] [supervise] server exited code=$code; restart in 3s" >>"$LOG"
  sleep 3
done
