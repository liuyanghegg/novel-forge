# novel-forge Web Beta 部署记录（0.1.0-beta.1）

部署时间：2026-11-07
状态：**运行中，已通过公网预览验收**

## 访问地址

- 本地：`http://127.0.0.1:8788`
- 本地预览：`http://127.0.0.1:8788`

## 登录与注册

- 用户可在登录页直接「立即注册」，注册后自动登录。
- 管理员账号：`admin` / `novelforge-beta`（部署时显式设置，建议首次登录后立即修改）
- 自助注册默认开启；设 `ALLOW_REGISTRATION=0` 可关闭。
- 普通用户只能看到自己的作品，账号页仅提供改密。

## 运行环境

| 项 | 值 |
|---|---|
| 数据目录 | `/root/1/runtime-beta/data` |
| 配置 | `/root/1/runtime-beta/.env.server` |
| 服务进程 | `node /root/1/dist-server/start-standalone.mjs`（端口 8788） |
| 模型上游 | 由 `.env.server` 的 `MODEL_BASE_URL` 配置 |
| 模型 | `DeepSeek-V4.1-Flash-1017` |
| 版本 | `0.1.0-beta.1` |

## 公网实测结果

Chromium 经预览地址完成 17 项检查，全部通过：

- 登录、建书、真实模型生成一章（进度正常更新到完成）
- 阅读正文、下载 Markdown
- 角色/事实/检查点/提示词标签页
- 检查点回滚成功（章节 1 / 修订 2 / 快照 1）
- 连贯性验收、漂移分析、反馈提交、账号页
- 390px 手机宽度无横向溢出，导出按钮可达

证据：`docs/reports/browser-beta-live/report.json` 及同目录截图。

## 部署期间修复的问题

1. **反向代理缓冲 SSE**：预览网关会缓冲 `text/event-stream`，页面停在“排队中”。
   已加入 3 秒轮询兜底，终态一定会刷新；SSE 仍保留用于实时性。
2. 修正验收脚本超时参数位置、真实模型正文断言与标签页断言。
3. 登录页去除 NAS 运维措辞，改为面向写作用户的文案。
4. 新增自助注册页（用户名/密码/确认密码），注册后自动登录。
5. 普通用户侧栏开放「账号」入口，仅提供改密，不暴露用户管理。

## 重启 / 停止

```bash
# 查看
ss -tlnp | grep 8788

# 停止
kill "$(ss -tlnp | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -1)"

# 启动（从 /root/1/runtime-beta）
cd /root/1/runtime-beta
set -a; . ./.env.server; set +a
WEB_ROOT=/root/1/web nohup node /root/1/dist-server/start-standalone.mjs > server.log 2>&1 &
```

## 注意事项

- 预览映射由平台按端口建立；该地址仅在平台保持映射时有效。
- 当前数据目录是独立部署目录，不影响仓库内既有作品数据。
- 备份：`DATA_DIR=/root/1/runtime-beta/data BACKUP_DIR=/root/1/runtime-beta/backups sh /root/1/scripts/server-backup.sh`
