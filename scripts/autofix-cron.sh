#!/usr/bin/env bash
# 两阶段自动修复（cron 调用，不占常驻服务进程）
#
# 阶段 1 评估：让模型读代码，判断「能不能改 / 该不该改 / 怎么改」，
#              结论写回反馈并展示给用户。
# 阶段 2 修改：仅在评估判定「可改且该改」时，调用 opencode 真正改代码，
#              跑 tsc 验证，失败自动回滚。
#
# 用法：scripts/autofix-cron.sh [--dry-run] [--assess-only]
set -uo pipefail

# cron 环境没有登录 shell 的 PATH/HOME：显式补齐，否则 opencode 找不到会话库、npx 找不到
export HOME="${HOME:-/root}"
export PATH="/usr/local/bin:/usr/bin:/bin:/root/.local/bin:${PATH:-}"
export GIT_TERMINAL_PROMPT=0

PROJECT_ROOT="${PROJECT_ROOT:-/workspace/novel-forge}"
DATA_DIR="${DATA_DIR:-$PROJECT_ROOT/runtime-beta/data}"
OC_BIN="${AUTOFIX_OPENCODE_BIN:-/root/.codingmatrix/bin/opencode-167e55c83ed7/opencode}"
MODEL="${AUTOFIX_MODEL:-${MODEL_NAME:-}}"
if [ -z "$MODEL" ]; then
  echo "缺少 AUTOFIX_MODEL 或 MODEL_NAME" >&2
  exit 1
fi
MAX_ATTEMPTS="${AUTOFIX_MAX_ATTEMPTS:-3}"
LEASE_SEC="${AUTOFIX_LEASE_SEC:-900}"
LOG="$PROJECT_ROOT/runtime-beta/autofix.log"
DRY_RUN=0
ASSESS_ONLY=0
for a in "$@"; do
  [ "$a" = "--dry-run" ] && DRY_RUN=1
  [ "$a" = "--assess-only" ] && ASSESS_ONLY=1
done

mkdir -p "$(dirname "$LOG")"
log() { echo "[$(date -Is)] $*" >>"$LOG"; }

# 全局串行锁：opencode 并发实例会抢同一个会话库，导致 "Unexpected server error"
LOCK_FILE="/tmp/autofix-cron.lock"
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  log "上一轮修复还在跑，跳过本轮"
  exit 0
fi

DB="$DATA_DIR/root.db"
[ -f "$DB" ] || { log "找不到 $DB"; exit 1; }

esc() { printf '%s' "$1" | sed "s/'/''/g"; }
NOW_MS() { echo $(( $(date +%s) * 1000 )); }

# ---------- 阶段 1：评估 ----------
assess_one() {
  local row fb_id fb_title fb_body fb_page fb_cat now lease worker claimed
  row=$(sqlite3 "$DB" "
  SELECT id || char(9) || replace(replace(coalesce(title,''),char(9),' '),char(10),' ')
  FROM feedback
  WHERE status='accepted' AND fix_state IN ('','pending')
    AND fix_attempts < $MAX_ATTEMPTS
    AND (fix_lease_until IS NULL OR fix_lease_until < $(NOW_MS))
  ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, created_at ASC
  LIMIT 1;")
  [ -z "$row" ] && return 1
  fb_id=$(printf '%s' "$row" | cut -f1)
  fb_title=$(printf '%s' "$row" | cut -f2)
  now=$(NOW_MS); lease=$(( now + LEASE_SEC * 1000 ))
  worker="assess:$(hostname):$$"
  claimed=$(sqlite3 "$DB" "
  UPDATE feedback SET fix_state='assessing', fix_worker='$worker', fix_lease_until=$lease, updated_at=$now
  WHERE id='$fb_id' AND status='accepted' AND (fix_lease_until IS NULL OR fix_lease_until < $now);
  SELECT changes();")
  [ "$claimed" != "1" ] && return 1

  fb_body=$(sqlite3 "$DB" "SELECT coalesce(body,'') FROM feedback WHERE id='$fb_id';")
  fb_page=$(sqlite3 "$DB" "SELECT coalesce(page,'') FROM feedback WHERE id='$fb_id';")
  fb_cat=$(sqlite3 "$DB" "SELECT coalesce(category,'') FROM feedback WHERE id='$fb_id';")

  log "评估 $fb_id：$fb_title"

  local verdict_file="/tmp/autofix-assess-$fb_id.json"
  # 反馈内容写进文件，prompt 保持短句：长中文 prompt 会间歇触发 opencode 的 server error
  local req_file="/tmp/autofix-req-$fb_id.json"
  rm -f "$verdict_file" "$req_file"
  python3 - "$req_file" "$fb_cat" "$fb_page" "$fb_title" "$fb_body" "$verdict_file" <<'PYEOF'
import json,sys
req,cat,page,title,body,vf=sys.argv[1:7]
json.dump({"category":cat,"page":page,"title":title,"body":body,"verdictFile":vf,
           "outputFormat":{"real":"bool 问题是否真实存在","needFix":"bool 是否真的需要改代码","feasible":"bool 能否安全修改","plan":"string 方案或不该改的原因","userReply":"string 给用户的两三句结论"}},
          open(req,'w',encoding='utf-8'),ensure_ascii=False)
PYEOF
  local prompt
  prompt="读取文件 $req_file 了解用户反馈。再读项目 server/ src/ web/ 相关源码，判断该反馈是否真实、是否需要改代码。把结论写入 $verdict_file，格式见该反馈文件里的说明。先看 $req_file 内容。写完只回复 done。"

  cd "$PROJECT_ROOT" || return 1
  git status --porcelain | sort >/tmp/assess-before.$$

  local oc_exit=1 attempt
  for attempt in 1 2 3; do
    timeout 600 "$OC_BIN" run --pure "$prompt" >/dev/null 2>&1
    oc_exit=$?
    [ -s "$verdict_file" ] && break
    [ "$attempt" -lt 3 ] && sleep 5
  done

  # 评估阶段必须只读：若模型擅自改了代码，立即回滚
  git status --porcelain | sort >/tmp/assess-after.$$
  local sneaked
  sneaked=$(comm -13 /tmp/assess-before.$$ /tmp/assess-after.$$ | awk '{print $NF}')
  rm -f /tmp/assess-before.$$ /tmp/assess-after.$$
  if [ -n "$sneaked" ]; then
    for f in $sneaked; do
      if git ls-files --error-unmatch "$f" >/dev/null 2>&1; then git checkout -- "$f" 2>/dev/null; else rm -f "$f" 2>/dev/null; fi
    done
    log "评估阶段越界改动已回滚：${sneaked//$'\n'/、}"
  fi
  local json=""
  if [ -s "$verdict_file" ]; then
    json=$(python3 -c "
import json,sys,re
t=open('$verdict_file',encoding='utf-8',errors='replace').read()
m=re.search(r'\{[\s\S]*\}',t)
print(json.dumps(json.loads(m.group(0)),ensure_ascii=False) if m else '')
" 2>/dev/null)
  fi
  rm -f "$verdict_file" "$req_file"
  if [ -z "$json" ]; then
    now=$(NOW_MS)
    sqlite3 "$DB" "UPDATE feedback SET fix_state='pending', fix_attempts=fix_attempts+1, fix_summary='评估失败：模型未返回有效结论', fix_lease_until=NULL, updated_at=$now WHERE id='$fb_id';"
    log "评估失败 $fb_id（exit=$oc_exit）"
    return 0
  fi

  local real needFix feasible plan reply now2
  real=$(printf '%s' "$json" | python3 -c "import sys,json;print(str(json.load(sys.stdin).get('real',False)).lower())")
  needFix=$(printf '%s' "$json" | python3 -c "import sys,json;print(str(json.load(sys.stdin).get('needFix',False)).lower())")
  feasible=$(printf '%s' "$json" | python3 -c "import sys,json;print(str(json.load(sys.stdin).get('feasible',False)).lower())")
  plan=$(printf '%s' "$json" | python3 -c "import sys,json;print(json.load(sys.stdin).get('plan',''))")
  reply=$(printf '%s' "$json" | python3 -c "import sys,json;print(json.load(sys.stdin).get('userReply',''))")
  now2=$(NOW_MS)

  if [ "$real" = "true" ] && [ "$needFix" = "true" ] && [ "$feasible" = "true" ]; then
    # 评估通过，进入待修改；先把结论告诉用户
    sqlite3 "$DB" "UPDATE feedback SET fix_state='assessed', fix_plan='$(esc "$plan")', fix_feasible=1,
      reply='已确认问题，准备修复：$(esc "$plan")', fix_lease_until=NULL, updated_at=$now2 WHERE id='$fb_id';"
    log "评估通过 $fb_id：$plan"
  else
    # 不改：把结论回复给用户并关闭，不再占队列
    sqlite3 "$DB" "UPDATE feedback SET status='fixed', fix_state='done', fix_feasible=0,
      fix_plan='$(esc "$plan")', fix_summary='$(esc "$plan")',
      reply='$(esc "$reply")', resolved_at=$now2, updated_at=$now2, fix_lease_until=NULL WHERE id='$fb_id';"
    log "评估不改 $fb_id：$plan"
  fi
  return 0
}

# ---------- 阶段 2：修改 ----------
fix_one() {
  local row fb_id fb_title fd_plan now lease worker claimed
  row=$(sqlite3 "$DB" "
  SELECT id || char(9) || replace(replace(coalesce(title,''),char(9),' '),char(10),' ')
  FROM feedback
  WHERE status='accepted' AND fix_state='assessed' AND fix_feasible=1
    AND (fix_lease_until IS NULL OR fix_lease_until < $(NOW_MS))
  ORDER BY created_at ASC LIMIT 1;")
  [ -z "$row" ] && return 1
  fb_id=$(printf '%s' "$row" | cut -f1)
  fb_title=$(printf '%s' "$row" | cut -f2)
  fd_plan=$(sqlite3 "$DB" "SELECT coalesce(fix_plan,'') FROM feedback WHERE id='$fb_id';")
  now=$(NOW_MS); lease=$(( now + LEASE_SEC * 1000 ))
  worker="fix:$(hostname):$$"
  claimed=$(sqlite3 "$DB" "
  UPDATE feedback SET fix_state='fixing', fix_worker='$worker', fix_lease_until=$lease, updated_at=$now
  WHERE id='$fb_id' AND status='accepted' AND fix_state='assessed' AND (fix_lease_until IS NULL OR fix_lease_until < $now);
  SELECT changes();")
  [ "$claimed" != "1" ] && return 1

  log "开始修改 $fb_id：$fb_title"

  cd "$PROJECT_ROOT" || return 1
  git status --porcelain | sort >/tmp/autofix-before.$$

  local prompt out oc_exit changed verify_ok=1 tsc_out now2 summary
  prompt="你是这个项目的自动修复工程师。按评估方案修改代码。
评估方案：$fd_plan
用户反馈：$fb_title

要求：
1. 做最小改动，不要重构、不要删功能、不要改测试断言来让检查通过。
2. 改完必须运行 npx tsc --noEmit 并通过。
3. 无法安全修复就只回复 SKIP: <原因>。
4. 成功时最后一行只输出 DONE: <一句话说明>。"

  local attempt
  out=""
  for attempt in 1 2 3; do
    out=$(timeout 900 "$OC_BIN" run --pure "$prompt" 2>&1)
    oc_exit=$?
    if git status --porcelain | grep -qvF "$(git status --porcelain | head -0)"; then
      # 有改动或明确 DONE/SKIP 就停
      :
    fi
    printf '%s' "$out" | grep -qE "UnknownError" || break
    [ "$attempt" -lt 3 ] && sleep 5
  done

  git status --porcelain | sort >/tmp/autofix-after.$$
  changed=$(comm -13 /tmp/autofix-before.$$ /tmp/autofix-after.$$ | awk '{print $NF}')
  rm -f /tmp/autofix-before.$$ /tmp/autofix-after.$$

  # 1) 类型检查（按退出码判断，不信输出文本）
  if [ -n "$changed" ]; then
    tsc_out=$(npx tsc --noEmit 2>&1)
    [ $? -ne 0 ] && verify_ok=0
  fi

  # 2) 构建 + 蓝绿验证：先构建到 dist-server.new，在备用端口确认能启动，
  #    通过了才替换正在运行的 dist-server，避免坏包把线上打挂。
  needs_build=0
  if [ -n "$changed" ] && printf '%s\n' "$changed" | grep -qE '^(server|src)/'; then
    needs_build=1
  fi
  if [ "$verify_ok" = "1" ] && [ "$needs_build" = "1" ]; then
    rm -rf dist-server.new
    build_out=$(OUT_DIR="$PROJECT_ROOT/dist-server.new" timeout 300 node scripts/build-server.mjs 2>&1)
    if [ $? -ne 0 ] || [ ! -f dist-server.new/server/index.js ]; then
      verify_ok=0
      tsc_out="build failed: $(printf '%s' "$build_out" | tail -5 | tr '\n' ' ' | cut -c1-300)"
      rm -rf dist-server.new
    else
      # 备用端口冒烟：用同一份数据，起新包，只测 /api/ping 与首页
      smoke_port="${AUTOFIX_SMOKE_PORT:-8799}"
      ( cd runtime-beta && set -a && . ./.env.server && set +a
        WEB_ROOT="$PROJECT_ROOT/web" DATA_DIR="$PROJECT_ROOT/runtime-beta/data" PORT="$smoke_port" \
        node "$PROJECT_ROOT/dist-server.new/start-standalone.mjs" >/tmp/autofix-smoke.log 2>&1 ) &
      smoke_pid=$!
      smoke_ok=0
      for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
        sleep 2
        c1=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${smoke_port}/api/ping" 2>/dev/null)
        c2=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${smoke_port}/" 2>/dev/null)
        [ "$c1" = "200" ] && [ "$c2" = "200" ] && { smoke_ok=1; break; }
      done
      kill -TERM "$smoke_pid" 2>/dev/null; wait "$smoke_pid" 2>/dev/null
      if [ "$smoke_ok" = "1" ]; then
        # 冒烟通过：原子替换产物目录
        rm -rf dist-server.old
        mv dist-server dist-server.old 2>/dev/null
        mv dist-server.new dist-server
        deploy_note="新包冒烟通过"
      else
        verify_ok=0
        tsc_out="smoke failed: 新包在备用端口 ${smoke_port} 未能返回 200（见 /tmp/autofix-smoke.log）"
        rm -rf dist-server.new
      fi
    fi
  fi
  now2=$(NOW_MS)

  if [ -z "$changed" ]; then
    sqlite3 "$DB" "UPDATE feedback SET fix_state='pending', fix_attempts=fix_attempts+1,
      fix_summary='未产生改动，转重试/人工', fix_lease_until=NULL, updated_at=$now2 WHERE id='$fb_id';"
    log "未修改 $fb_id（exit=$oc_exit）"
    return 0
  fi

  # 3) 切换：只有重建过产物才需重启；web/ 静态改动直接生效，不用重启
  if [ "$verify_ok" = "1" ] && [ "$needs_build" = "1" ]; then
    old_pid=$(pgrep -f "dist-server/start-standalone" | head -1)
    if [ -n "$old_pid" ]; then
      kill -TERM "$old_pid" 2>/dev/null
      healthy=0
      for _ in 1 2 3 4 5 6 7 8 9 10; do
        sleep 2
        code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${PORT_HEALTH:-8788}/api/ping" 2>/dev/null)
        [ "$code" = "200" ] && { healthy=1; break; }
      done
      if [ "$healthy" = "1" ]; then
        deploy_note="${deploy_note}；已重启"
      else
        # 新包起不来：回滚产物目录，再拉起旧包
        if [ -d dist-server.old ]; then
          rm -rf dist-server.broken
          mv dist-server dist-server.broken 2>/dev/null
          mv dist-server.old dist-server
          rp=$(pgrep -f "dist-server/start-standalone" | head -1)
          [ -n "$rp" ] && kill -TERM "$rp" 2>/dev/null
          sleep 6
        fi
        verify_ok=0
        tsc_out="deploy failed: 重启后 /api/ping 未返回 200，已回滚 dist-server.old"
        deploy_note="重启失败已回滚旧包"
      fi
    fi
  fi

  if [ "$verify_ok" = "1" ]; then
    summary=$(printf '%s' "$out" | grep -o 'DONE:.*' | head -1 | sed 's/^DONE: *//' | cut -c1-300)
    [ -z "$summary" ] && summary="修改了 ${changed//$'\n'/、}"

    commit_note=""
    if git add -- $changed 2>/dev/null && git -c user.name="autofix-bot" -c user.email="autofix@local" commit -m "fix(feedback): ${fb_title}

反馈 ID：${fb_id}
${summary}

由自动修复流程生成，已通过 tsc 校验。" >/dev/null 2>&1; then
      commit_sha=$(git rev-parse --short HEAD)
      if timeout 120 git push origin "$(git branch --show-current)" >/dev/null 2>&1; then
        commit_note="已提交并推送 ${commit_sha}"
      else
        commit_note="已提交 ${commit_sha}（推送失败，待重试）"
        log "推送失败 $fb_id（commit ${commit_sha}）"
      fi
    else
      commit_note="改动未提交（git 提交失败）"
      log "提交失败 $fb_id"
    fi

    sqlite3 "$DB" "UPDATE feedback SET status='fixed', fix_state='done', fix_summary='$(esc "$summary")',
      reply='已修复：$(esc "$summary")（改动 ${changed//$'\n'/、}；$(esc "$commit_note")；$(esc "$deploy_note")）',
      resolved_at=$now2, updated_at=$now2, fix_lease_until=NULL
      WHERE id='$fb_id';"
    log "已修复 $fb_id：$summary；$commit_note；$deploy_note"
  else
    for f in $changed; do
      if git ls-files --error-unmatch "$f" >/dev/null 2>&1; then git checkout -- "$f" 2>/dev/null; else rm -f "$f" 2>/dev/null; fi
    done
    local errmsg
    errmsg=$(printf '%s' "$tsc_out" | tr '\n' ' ' | cut -c1-400)
    # 回滚产物：若已替换过 dist-server，用 dist-server.old 还原
    rm -rf dist-server.new
    if [ -d dist-server.old ] && [ ! -d dist-server ]; then
      mv dist-server.old dist-server 2>/dev/null
    fi
    sqlite3 "$DB" "UPDATE feedback SET fix_state='pending', fix_attempts=fix_attempts+1, fix_summary='验证或部署失败，已回滚', fix_error='$(esc "$errmsg")', fix_lease_until=NULL, updated_at=$now2 WHERE id='$fb_id';"
    log "验证/部署失败已回滚 $fb_id：$errmsg"
  fi
  return 0
}

if [ "$DRY_RUN" = "1" ]; then
  log "[dry-run] 评估候选：$(sqlite3 "$DB" "SELECT count(*) FROM feedback WHERE status='accepted' AND fix_state IN ('','pending');") 条"
  exit 0
fi

for i in 1 2 3; do assess_one || break; done
if [ "$ASSESS_ONLY" != "1" ]; then
  for i in 1 2; do fix_one || break; done
fi
