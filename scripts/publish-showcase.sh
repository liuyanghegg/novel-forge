#!/usr/bin/env bash
# 把 docs/public/ 的对外说明同步到公开仓库 novel-forge-showcase。
#
# 用法（在主仓库 /root/1 下）：
#   bash scripts/publish-showcase.sh                    # 仅本地提交
#   GH_TOKEN=ghp_xxx bash scripts/publish-showcase.sh   # 提交并推送
#
# 安全约束：
#   - 公开仓库只允许 README.md / CHANGELOG.md / .gitignore 三份文档；
#   - 推送前强校验，出现任何源码或敏感串直接中止；
#   - token 只经环境变量传入，不写入 remote URL、不落盘。

set -euo pipefail

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/docs/public"
PUB_DIR="${PUB_DIR:-/root/novel-forge-public}"
REMOTE_REPO="${REMOTE_REPO:-github.com/liuyanghegg/novel-forge-showcase.git}"

if [[ ! -d "$SRC_DIR" ]]; then
  echo "✗ 找不到对外文档目录：$SRC_DIR" >&2
  exit 1
fi

mkdir -p "$PUB_DIR"
cd "$PUB_DIR"

# 1) 同步文档（只允许这三类文件存在）
for f in README.md CHANGELOG.md; do
  if [[ ! -f "$SRC_DIR/$f" ]]; then
    echo "✗ 缺少 $f" >&2
    exit 1
  fi
  cp "$SRC_DIR/$f" .
done

# 1.1) 同步界面截图（仅图片资源，供 README 引用；不含任何源码）
if [[ -d "$SRC_DIR/shots" ]]; then
  cp -r "$SRC_DIR/shots" .
fi

if [[ ! -f .gitignore ]]; then
  cat > .gitignore <<'EOF'
# 本仓库只存放对外说明文档，不含任何源码
*.js
*.ts
*.tsx
*.jsx
*.py
*.go
*.rs
node_modules/
.env
.env.*
data/
*.db
*.sqlite
*.key
EOF
fi

# 2) 安全校验：禁止任何源码文件
CODE_FILES=$(find . -type f -not -path './.git/*' \
  \( -name '*.js' -o -name '*.ts' -o -name '*.tsx' -o -name '*.jsx' \
     -o -name '*.py' -o -name '*.go' -o -name '*.rs' -o -name 'package.json' \) | head -5)
if [[ -n "$CODE_FILES" ]]; then
  echo "✗ 公开仓库出现源码文件，已中止：" >&2
  echo "$CODE_FILES" >&2
  exit 1
fi

# 3) 安全校验：禁止敏感串
if grep -nE 'ghp_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}|/root/|127\.0\.0\.1|localhost:[0-9]' \
     README.md CHANGELOG.md >/dev/null 2>&1; then
  echo "✗ 文档中出现敏感串，已中止：" >&2
  grep -nE 'ghp_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}|/root/|127\.0\.0\.1|localhost:[0-9]' \
    README.md CHANGELOG.md >&2
  exit 1
fi

# 4) 提交
unset GIT_CONFIG_COUNT GIT_CONFIG_KEY_0 GIT_CONFIG_VALUE_0 GIT_CONFIG_KEY_1 GIT_CONFIG_VALUE_1
if [[ -z "$(git status --short)" ]]; then
  echo "· 对外文档无变化"
else
  git add -A
  MSG="${1:-docs: 同步项目说明与更新记录}"
  git -c user.name="liuyanghegg" -c user.email="liuyanghegg@users.noreply.github.com" commit -q -m "$MSG"
  echo "✓ 已提交：$(git log --oneline -1)"
fi

# 5) 推送
if [[ -n "${GH_TOKEN:-}" ]]; then
  git -c credential.helper= push \
    "https://liuyanghegg:${GH_TOKEN}@${REMOTE_REPO}" main:main
  echo "✓ 已推送到 https://github.com/liuyanghegg/novel-forge-showcase"
else
  echo "· 未提供 GH_TOKEN，跳过推送（本地已提交）"
fi