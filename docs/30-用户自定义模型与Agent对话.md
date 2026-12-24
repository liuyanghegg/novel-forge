# 30 · 用户自定义模型 + Agent 对话（服务器 Web 版）

> 2026-11-07。承接 [`28-服务器版作者能力搬迁目标`](./28-服务器版作者能力搬迁目标.md)。
> 用户两点反馈：① Web 端看不到「用户自定义 API 端点」，不应该内置 API；② 看不到 Agent 对话改稿。

## 1. 现状（已核实）

- 服务器 `loadConfig` 强制要求全局 `MODEL_API_KEY`，缺失即退出；生成走 `JobRunner.deps.provider`（env）。
- Web 端 `/api/models` 只返回脱敏的全局配置，用户无法自配。
- `src/agent/runtime/turnLoop.runTurn`、`ToolContext`、`rewriteChapter`、`chatHistory`、`impact`、`mentions` 全部是平台无关代码，可从服务器复用。
- `providers`/`sessions`/`messages`/`prompt_files` 表都在 domain schema 里，仅在**作品库**存在；**用户库**（`USER_MIGRATIONS`）只有 works/jobs/chapters/events。

## 2. 目标

### P0 · 用户自定义模型（先做，没有它服务不可用）

1. 服务器启动**不再强制要求** `MODEL_API_KEY`（改为可选，作为管理员默认兜底；未配置也能启动，用户各自配置）。
2. 用户库加 `user_providers` 表：每个用户一套模型配置（端点/协议/模型/Key/上下文/输出上限）。
3. `JobRunner` 生成时按 `userId` 解析 provider：用户自配优先，否则回退管理员 env 默认，都没有则报可读错误。
4. Web 端新增「模型设置」页：用户填端点/模型/Key，可测试连通性；Key 只落库、脱敏返回、不写日志。
5. 移除对内置测试 API（2166 端点 / 硬编码 Key）的依赖，不再内置任何默认上游。

### P1 · Agent 对话改稿（第二）

1. 服务器新增 `/api/works/:workId/chat` 路由：复用 `runTurn` + `ToolContext(rewriteChapter)` + 工具注册 + 权限 + 影响分析 + 快照重建。
2. 对话历史走作品库 `sessions`/`messages`（`chatHistory`）。
3. Web 端新增「助手」tab：对话输入、流式回复、工具调用折叠、影响章节提示、@ 引用、斜杠命令。
4. 权限：写工具默认 ask，Web 端内联确认（复用 `executeToolCall` 的权限网关）。

## 3. 验收

- 无全局 MODEL_API_KEY 时服务能启动；用户配置自己的端点后能生成一章。
- 每个用户的 Key 只自已可见，管理员/其他用户拿不到明文（接口只返回脱敏）。
- Agent 对话能真实改设定/改伏笔/改蓝图，并触发影响分析。
- `gate:static` + `test:server` + `test:beta` + `test:browser` 通过。
- Docker/真机/HTTPS/真实上游长跑仍 NOT RUN。

## 4. 不做

- 不做内置默认上游（彻底移除对 2166/硬编码 Key 的依赖）。
- Key 暂不做高强度加密（先明文落库 + 严格不落日志 + 脱敏返回），加密列为后续硬化工项，文档标注。
- 不做多 Key 轮换、按角色多模型路由（保留 room，不做的写清）。