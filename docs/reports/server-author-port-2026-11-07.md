# 29 · 服务器版作者能力搬迁 · 验收报告

> 日期：2026-11-07
> 范围：把 APK 原本规划的作者创作能力搬迁到服务器 Web 控制台，并保持可发布。
> 依据：[`28-服务器版作者能力搬迁目标`](./28-服务器版作者能力搬迁目标.md)。

## 1. 完成情况

| 能力 | 服务器端 | Web 前端 | 验收 |
|---|---|---|---|
| 正文版本化编辑 | `JobRunner.saveChapterContent` + 路由 | 章节工作台「正文」tab，可编辑保存 | ✅ 集成测试 + 真实浏览器 |
| 章修订历史 | `listChapterRevisions` + 版本读取 | 章节工作台「版本」tab，可查看旧版 | ✅ 集成测试 |
| 蓝图读取/编辑 | `getChapterBlueprint` / `saveChapterBlueprint` | 章节工作台「蓝图」tab，目标/节拍/实体可编辑 | ✅ 集成测试 |
| 局部 AI 改稿候选 | 路由 + `localEdit.generateLocalCandidate`（注入 session） | 选中文本 → 候选 → 采用/放弃 | ✅ 集成测试 + 真实模型 |
| AI 一句话建书补全 | `/api/works/draft`（`workDraftSession` 注入 session） | 新建作品弹窗「用灵感补全设定」 | ✅ 真实模型返回完整设定 |
| 文风提取 | `/api/works/style` | 新建作品弹窗「提取文风」 | ✅ 接口可用 |
| 统一资料库 | `listLibrary`（`library.ts`） | 作品页「资料库」tab，搜索筛选 | ✅ 集成测试 + 浏览器 7 条聚合 |

## 2. 关键实现

- `server/session.ts`：从 env 构造 `ProviderSession`，不连锁 `expo-secure-store`。
- `src/domain/workDraftSession.ts`：纯注入 session 的建书/对话/文风函数；`workDraft.ts` 保留 APK 入口不破坏。
- `src/domain/services/{authorEditor,localEdit,library}.ts`：平台无关，被服务器端直接复用。
- `JobRunner` 新增作者域方法，复用现有 `workPipelineDb`（drizzle sqlite-proxy + node:sqlite）。
- `server/http.ts` 新增 10 条作者交互路由，全部走 session + CSRF 校验。

## 3. 修复的问题

- `getChapterBlueprint` / `listLibrary` 原为同步方法却返回 Promise，`finally db.close()` 在惰性查询执行前关库导致 `database is not open`。改为 `async` + `await`。
- `workDraft.ts` 顶层 import `createProviderSession` 会连锁 react-native，导致 esbuild 打包失败。拆出 `workDraftSession.ts` 纯净模块。

## 4. 验证证据

- 全量 Vitest：**645 通过 / 22 skipped**（新增 `server.author.test.ts` 5 条、`authorEditor` 4 条、`library` 2 条）。
- 服务器测试：36 通过（auth/isolation/web）。
- `gate:static`：tsc / lint / server build / 密钥扫描全绿。
- `test:beta`：双账号生成、隔离、下载、重启恢复、在线备份/异目录恢复、回滚全 PASS。
- 真实服务器（8788）+ 真实模型：
  - 正文保存产生 v2 `manual-edit`；
  - 蓝图 v1 可读；
  - 资料库聚合 7 条（人物/地点/伏笔）；
  - AI 一句话建书返回完整设定 + 3 条硬规则；
  - 局部润色候选正常返回。
- 浏览器（Playwright）章节工作台冒烟：正文 26 字加载、蓝图目标、版本 2 条、资料库 7 条、新建弹窗含 AI 补全+文风按钮，0 前端错误。

## 5. 未做（NOT RUN）

- 本机无 Docker：`docker compose up -d --build` 未执行。
- 真实手机浏览器：未验证（仅 Chromium 桌面 + 已有 390px 历史记录）。
- 公网 HTTPS 反代：未验证 `X-Forwarded-Proto` + Secure cookie。
- 真实上游生成作业：AI 建书/局部改稿已用真实 upstream 验证；完整长跑（多章生成）未在本轮重跑。
- 部署到 NAS：未执行。

## 6. 遗留

- Web 前端新建作品 API 目前不写回 `protagonist`/`hardRules`/`styleJson` 到 `user_works`，这些字段在 APK 端已有，Web 端可后续补齐（建书补全的结果已展示但不持久化 prose 之外字段）。
- 局部改稿前端用的是 prompt 弹窗，未做原生浮动工具条（浏览器 `contentEditable` 选区可用）。
- 资料库为只读聚合，编辑仍走既有「角色与设定」「事实与伏笔」页。