# novel-forge Web Beta 验收报告 · 0.1.0-beta.1

日期：2026-11-07（Asia/Shanghai）

## 交付形态

NAS 后台承载，用户通过浏览器完成全部创作操作；不是 Android App 或命令行产品。

## 已实测通过

| 范围 | 结果 | 证据 |
|---|---|---|
| 静态检查 | TypeScript、Expo lint、服务端构建通过 | `npm run gate:static` |
| 密钥扫描 | 371 个文件，0 阻断 | `npm run test:secrets` |
| 全量测试 | **634 通过 / 22 跳过（真实模型）** | `npx vitest run --testTimeout=30000` |
| 双账号 | 两个账号通过真实 HTTP 队列各自生成 canonical 章节 | `docs/reports/beta-process-smoke.json` |
| 数据隔离 | 登录后的跨账号作品/作业/导出均 404 | 同上 |
| 正文下载 | 接口与 Chromium 下载按钮均成功 | 同上、`browser-beta/report.json` |
| 重启恢复 | SIGTERM 后账号、作品、作业、章节保持 | 同上 |
| 备份恢复 | 在线备份、解包、双账号登录一致 | 同上 |
| 异目录恢复 | 恢复后正文下载与检查点回滚均成功 | 同上 |
| 浏览器 | Chromium 桌面及 390px 宽度 17 项检查通过 | `browser-beta/report.json` |
| 独立发布包 | 无 `node_modules` 环境启动、登录、版本和资源响应正确 | 发布目录启动日志与健康接口 |

## Chromium 实际操作

登录 → 建书 → 提交生成 → 进度完成 → 阅读 → 下载 → 检查点回滚 →
连贯性验收 → 漂移分析 → 提交反馈 → 账号页 → 390px 页面及导出。

截图与报告：`docs/reports/browser-beta/`。

## 本轮修复

- 修复生产作业事件未转发至页面、前端未监听命名 SSE 事件的问题。
- 修复生成结束后页面停留在“排队中”的问题。
- 修复检查点相对 URI 无法读取，导致页面回滚失败的问题。
- 修复标签切换重复绑定事件，导致重复请求的问题。
- 修复异目录恢复后作业导出仍指向旧绝对路径的问题。
- 备份改为 Node 22 SQLite 在线 API，逐库校验、目录锁、唯一文件名和原子归档。
- 独立单文件后台构建，发布包不需要安装 npm 依赖。
- 版本号构建期注入；缺失静态资源返回 404，favicon 正确返回图片。
- 登录后的建号和退出均执行 CSRF 校验。

## 安全审计

`npm audit --omit=dev`：0 high / 0 critical / 5 moderate。
moderate 项为 Expo 调试依赖 `glob/minimatch` 的传递依赖；独立 Web 后台已 bundle，
发布运行包不包含 Expo、Metro 或完整 `node_modules`，不以这些警告替代 NAS 安全验收。

## 未执行（NOT RUN）

- 本机无 Docker 命令，**未实际构建/运行 Docker 镜像**；Dockerfile 与 Compose 已更新，
  需在 NAS 执行 `docker compose up -d --build` 后验证。
- 未使用真实手机设备；已用 Chromium 390px 视口验证，不能替代真机浏览器。
- 未配置公网 HTTPS 反代；需验证 `X-Forwarded-Proto`、Secure cookie 和 SSE。
- 本轮未调用真实模型；页面与生成测试使用本地 OpenAI 协议模拟上游。
  真实上游可运行 `npm run test:server-e2e`，需配置 `LIVE_MODEL_*`。
- 未进行旧版本数据库回滚演练；回滚应使用配对发布包和备份，不直接降级挂新库。

## 交付物

- `build-out/novel-forge-web-0.1.0-beta.1/`
- `build-out/novel-forge-web-0.1.0-beta.1.tgz`
- `build-out/novel-forge-web-0.1.0-beta.1.tgz.sha256`
- 发布说明：`docs/25-Web-Beta发布说明.md`
- 发布清单：`docs/09-发布清单.md`
