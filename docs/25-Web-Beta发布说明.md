# 小说工坊 Web Beta

版本：`0.1.0-beta.1`

## 用户如何使用

部署完成后，浏览器打开 `http://<NAS_IP>:8788`，登录即可：

- 新建作品、提交章节生成；
- 查看实时作业进度；
- 阅读正文、导出 Markdown 与成本报告；
- 查看伏笔、验收、漂移分析；
- 回滚检查点、提交反馈。

**这是用户通过 Web 页面操作的版本**，服务端只负责承载页面、模型调用和数据。
Android/Expo 不属于本次交付。

## 部署方式 A：Docker Compose（推荐）

1. 解压发布包，进入目录。
2. 复制 `.env.server.example` 为 `.env.server`，填写：
   - `MODEL_API_KEY`
   - `MODEL_BASE_URL`
   - `MODEL_NAME`
   - `ADMIN_PASSWORD`（可选；不填则首次日志打印随机密码）
3. 启动：

```bash
docker compose up -d --build
curl http://127.0.0.1:8788/api/ping
```

浏览器访问 `http://<NAS_IP>:8788`。不要直接暴露到公网；HTTPS 反代配置见
`docs/18-Web控制台运维手册.md`。

## 部署方式 B：Node.js 22，无 npm 安装

发布包已包含单文件后台与静态 Web 页面，**不需要 `node_modules`**。

```bash
cp .env.server.example .env.server
# 填好配置后执行
set -a; . ./.env.server; set +a
export DATA_DIR="$PWD/data"
node dist-server/start-standalone.mjs
```

浏览器访问 `http://127.0.0.1:8788`。

## 备份

```bash
DATA_DIR=./data BACKUP_DIR=./backups/server sh scripts/server-backup.sh
```

使用 Node 22 的 SQLite 在线备份 API；失败不会生成“成功”的归档。
备份应定期复制到另一块磁盘。

## 验收与限制

本版本已在本机通过：

- TypeScript、lint、密钥扫描；
- 634 项单元/集成测试，22 项真实模型用例跳过；
- 双账号真实 HTTP 生成、账号隔离、下载、重启和备份恢复；
- 异目录恢复后正文下载与检查点回滚；
- Chromium 桌面/390px 手机宽度实际页面操作。

以下需在实际部署环境继续验证，未在本机执行：

- NAS Docker 实际构建与重启；
- 手机真实浏览器和公网 HTTPS 反代；
- 真实模型上游生成；
- 旧版本回滚演练。

自动化复验与命令见 `docs/09-发布清单.md`，实测证据见
`docs/reports/beta-process-smoke.json` 和 `docs/reports/browser-beta/`。
