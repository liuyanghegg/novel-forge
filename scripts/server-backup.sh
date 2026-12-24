#!/bin/sh
# Web Beta 在线备份：Node 22 内置 SQLite backup API，逐库校验后原子归档。
# 用法：DATA_DIR=./data BACKUP_DIR=./backups/server sh scripts/server-backup.sh
set -eu
DATA_DIR="${DATA_DIR:-./data}"
BACKUP_DIR="${BACKUP_DIR:-./backups/server}"
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec node "$SCRIPT_DIR/backup-online.mjs" "$DATA_DIR" "$BACKUP_DIR"
