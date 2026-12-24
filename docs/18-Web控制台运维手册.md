# 18 · Web 控制台运维手册（NAS 自用）

> 面向在这台 NAS 上把服务跑起来、加人、备份、排障的人：照做即可。
> 设计背景见 [`17-完整目标与测试方案.md`](./17-完整目标与测试方案.md)（架构 §2、闸门 §3）。

---

## 1. 它是什么

一台常驻 NAS 的服务：浏览器登录后写小说，多账号互不相见，模型 Key 只在 NAS 上。

```
浏览器（手机/平板/电脑）
   │ 登录（cookie 会话）
   ▼
NAS：Web 控制台 + 作业队列 + 每账号独立 SQLite
   └──直连──> 模型 API（Key 只在服务端环境变量）
```

- 没有手机 App；所有操作在浏览器里完成。
- 每个账号一套数据目录，互相看不到（接口层面直接 404）。
- 生成是**排队串行**的：同一时刻只跑一个作业，先提交先执行。

---

## 2. 三条命令跑起来

```bash
npm ci
npm run server:build

cp .env.server.example .env.server
# 至少填 MODEL_API_KEY、MODEL_BASE_URL、DATA_DIR
$EDITOR .env.server

set -a; . ./.env.server; set +a
npm run server:start
```

首次启动会打印管理员密码（只打印一次）：

```
[bootstrap] 已创建管理员 admin
[bootstrap] 初始密码（仅本次显示）：xxxxxxxxxxxxxxxx
[server] listening http://0.0.0.0:8788 | data=./data | web=/path/to/web
```

浏览器打开 `http://<NAS_IP>:8788`，用该账号登录 → 右上「账号」页建其他使用者。

自检：

```bash
curl -s http://127.0.0.1:8788/api/ping          # {"ok":true}
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8788/   # 200
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8788/api/health  # 401（未登录）
```

---

## 3. Docker 部署

```bash
cp .env.server.example .env.server     # 填 MODEL_API_KEY / MODEL_BASE_URL
docker compose up -d --build
docker compose logs -f --tail=50
```

- 数据卷 `./data:/data`：账号库、每用户库、作品库、作业产物都在这里。
- `restart: unless-stopped`：进程被杀后容器自动拉起，未完成作业启动时标记 `interrupted`。
- 健康检查走 `/api/ping`（镜像内置 `HEALTHCHECK`）。
- **不要**把 8788 直接映射到公网。局域网直连，或 Cloudflare Tunnel / Tailscale。

无 Docker 的 NAS：

```bash
npm ci && npm run server:build
set -a; . ./.env.server; set +a
nohup npm run server:start >> server.log 2>&1 &
```

守护建议 systemd（`Restart=always`）或 NAS 计划任务。

---

## 4. 数据布局（备份就看这个）

```
data/
  root.db                              账号与会话（users / sessions）
  users/<userId>/
    novel.db                           该账号：作品列表 + 作业 + 事件
    works/<workId>/novel.db            该作品：章节 / 修订 / 快照 / 成本
    jobs/<jobId>/checkpoints/*.json    该次作业的检查点
    jobs/<jobId>/exports/fulltext.md   产物：全书正文
    jobs/<jobId>/exports/summary.json  产物：作业汇总
    jobs/<jobId>/exports/cost.json     产物：成本
```

- 账号密码是 scrypt 哈希，会话 token 只存 sha256——库被拿走也拿不到明文。
- 删除作品只删接口可见性，磁盘保留，防误删；清理交给运维脚本。

---

## 5. 账号管理

| 操作 | 位置 | 说明 |
|---|---|---|
| 建账号 | 控制台「账号」页（管理员） | 用户名 3–32 位字母数字下划线连字符，不能纯数字；密码 ≥8 位 |
| 停用 / 启用 | 「账号」页 | 停用立即踢掉该账号所有会话 |
| 重置密码 | 「账号」页 | 重置后该账号所有会话失效 |
| 自助改密 | `POST /api/auth/password` | 需要当前密码 |
| 首次管理员 | 环境变量 `ADMIN_USERNAME` / `ADMIN_PASSWORD` | 不填密码则随机生成并只打印一次 |

安全约定：

- 自助注册默认**开启**，用户可在登录页直接注册；设 `ALLOW_REGISTRATION=0` 可关闭，改为仅管理员建号。
- 普通用户的「账号」页只提供修改自己的密码；用户管理仅管理员可见。
- 登录失败固定延迟 120ms，不区分「用户不存在」与「密码错」。
- 会话 30 天；改密/停用/删除账号会清掉相关会话。

---

## 6. 反向代理（HTTPS）

浏览器在 HTTPS 下才会带 `Secure` cookie（服务端按 `x-forwarded-proto` 自动判断）。

Caddy：

```
novel.example.com {
    reverse_proxy 127.0.0.1:8788
}
```

Nginx：

```nginx
server {
    listen 443 ssl;
    server_name novel.example.com;
    location / {
        proxy_pass http://127.0.0.1:8788;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $remote_addr;
        # SSE 需要关缓冲，否则进度不实时
        proxy_buffering off;
        proxy_read_timeout 3600s;
    }
}
```

注意：

- 反代必须带 `X-Forwarded-Proto: https`，否则 cookie 不加 `Secure`（能用但不安全）。
- 若反代做了 TLS 终止而服务端没收到该头，可强制 `COOKIE_SECURE=1`。
- 局域网纯 HTTP 直连**不要**设 `COOKIE_SECURE=1`，否则登录后立刻掉线。

---

## 7. 备份与恢复

```bash
DATA_DIR=./data BACKUP_DIR=./backups/server sh scripts/server-backup.sh
# [backup] 完成：./backups/server/novel-server-20261105-180000.tgz
```

- 使用 Node 22 的 SQLite 在线备份 API，不依赖 `sqlite3` 命令；逐库执行完整性校验；
- 同一目录加锁、唯一文件名，先写临时归档再原子改名；失败不覆盖旧备份；
- 默认保留最近 14 份（`KEEP` 必须为正整数）；
- `BACKUP_DIR` 不能位于 `DATA_DIR` 内；Docker 将 `./backups` 挂载到 `/backups`；
- 放进 NAS 计划任务每天跑一次，并定期复制到另一块磁盘。

恢复演练（选择一份归档，不使用通配符）：

```bash
ARCHIVE="$(ls -1t backups/server/novel-server-*.tgz | head -1)"
test -n "$ARCHIVE"
RESTORE_DIR="$(mktemp -d)"
tar tzf "$ARCHIVE" >/dev/null
tar xzf "$ARCHIVE" -C "$RESTORE_DIR"
DATA_DIR="$RESTORE_DIR/data" PORT=8789 npm run server:start
# 用备份里的账号登录，确认章节、正文下载和检查点回滚都可用
```

自动化演练：`npm run test:beta` 会创建隔离数据，完成双账号生成、在线备份、
异目录恢复、下载和检查点回滚；不会触碰当前作品数据。

---

## 7.5 反馈与巡检

用户在「反馈」页提交意见，服务端定时巡检判定是否可采纳。

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `PATROL_INTERVAL_MS` | 300000（5 分钟） | 巡检间隔；0 = 关闭自动巡检 |
| `PATROL_LIMIT` | 10 | 单轮最多处理条数 |
| `PATROL_USE_MODEL` | 1 | 0 = 纯规则（无模型 Key 时自动退化） |
| `PATROL_BATCH_SIZE` | 8 | 单批反馈条数，批量失败自动降级逐条 |

判定流程：**模型主导**（读原文 + 页面/章节上下文 + 已有标题做去重）→ 证据校验 → 模型不可用时规则兜底。
结果是四选一：`accepted` / `rejected`（含"需要补充信息"友好版）/ `duplicate` / 待人工复核。

管理员可在「反馈 → 立即巡检」手动触发一轮，并看到每条的处理摘要。

---

## 8. 故障排查

| 现象 | 原因 | 处理 |
|---|---|---|
| 启动即退出：`缺少必需环境变量` | 没配 `MODEL_API_KEY` 或 `DATA_DIR` | 补 `.env.server` |
| 启动即退出：`Web 控制台目录不存在` | `WEB_ROOT` 指错 | 指到仓库 `web/` 目录（Docker 里是 `/app/web`） |
| 登录后立刻掉线 | 用了 HTTPS 但 cookie 没有 Secure，或反之 | 检查反代 `X-Forwarded-Proto`；必要时设 `COOKIE_SECURE` |
| 页面 401 | 会话过期 / 被停用 / 改过密码 | 重新登录 |
| 提交作业没反应 | 队列守护没起 / 上游挂 | 看日志有没有 `[server] listening`；`/api/health` 看 `queue`/`running` |
| 作业长时间 `running` | 上游滴流 | 章节看门狗（`CHAPTER_TIMEOUT_MS`，默认 30 分钟）会中止；可调小 |
| 章节被 G006 打回 | 模型写超字数区间 | 自动重写一次；仍失败看 `chapters[].failure` |
| 重启后出现 `interrupted` | 上次进程被杀（预期） | 已落地章节可读；未落地的重新提交 |
| 磁盘涨得快 | 每作品一个库 + 每作业产物 | 定期归档 `jobs/*/exports`，保留最近 N 次 |
| `node:sqlite` 实验特性警告 | Node 22 现状 | 忽略；升级 Node 大版本前先跑 `npm test` |

日志：容器 `docker compose logs -f`；裸机 `server.log`。作业级错误在 `/api/jobs/:id` 的 `job.error` 与 `chapters[].failure`。

---

## 9. 测试命令

| 层 | 命令 | 说明 |
|---|---|---|
| L0 | `npm run gate:static` | tsc + lint + server:build + 密钥扫描 |
| L1 | `npm test` | 全量（含账号/隔离/Web 端到端） |
| L1 | `npm run test:server` | 只跑服务端 36 条 |
| Beta | `npm run test:beta` | 真实进程双账号、下载、备份恢复与回滚 |
| 浏览器 | `npm run test:ui-server` + `npm run test:browser` | Chromium 点击 Web 页面（本地模拟上游） |
| L3 | `SERVER_E2E=1 npm run test:server-e2e` | 真实模型 1 章（花钱） |

手工验收清单（换真机/换浏览器）：

1. 登录 → 建书 → 提交 2 章 → 看进度逐章出现 → 阅读第 1 章 → 下载 fulltext.md；
2. 换第二个账号登录：作品列表为空，直接访问第一个账号的作品/作业 URL 都是 404；
3. 管理员停用第二个账号：对方立刻掉线、无法再登录；
4. 关掉容器再启动：登录态仍在，未完成作业显示 `interrupted`。

---

## 10. 升级与回滚

```bash
git pull
npm ci
npm run server:bundle
# 重启进程/容器；数据目录的迁移是向前的
```

回滚：保留上一版本的发布包/镜像与升级前的一致备份。回滚时同时恢复配套数据快照，
不要直接把旧代码挂到未验证兼容性的新库上；若不兼容则前滚修复。