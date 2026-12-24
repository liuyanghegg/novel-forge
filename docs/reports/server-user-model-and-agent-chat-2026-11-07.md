# 31 · 用户自定义模型 + Agent 对话 · 验收报告

日期：2026-11-07

## 用户提出的两个缺口

1. Web 端看不到「用户自定义 API」，且仍内置 API；
2. Web 端没有 Agent 对话改稿。

两项均已实现并实测。

## 1. 用户自定义模型

### 实现

- `USER_MIGRATIONS` v3 新增 `user_providers` 表（每用户库），字段：端点 / 协议 / 模型 / Key / 上下文 / 输出上限 / 激活态。
- `DataStore` 新增 `listUserProviders` / `getActiveUserProvider` / `saveUserProvider` / `deleteUserProvider`；列表接口只返回 `apiKeyMasked`，明文 Key 仅在内部构造 session 时读取。
- `JobRunner.resolveProvider` 与 `resolveProviderSession` 改为**按 userId 解析**：用户自配优先 → 回退管理员全局 env → 都没有则抛出可读错误「还没有配置模型：请在「模型设置」里填入你的端点与 Key」。
- `loadConfig` 不再强制要求 `MODEL_API_KEY`，缺失也能启动；全局 Key 降级为管理员兜底。
- Web「账号」页新增「我的模型」区块：协议下拉、端点、模型、Key、上下文/输出上限、**测试连通性**、保存。已配置时显示脱敏摘要，点「修改配置」展开表单。

### 实测（真实服务器 8788）

| 检查 | 结果 |
|---|---|
| 保存用户 provider | `201`，`id=up_...` |
| 列表返回 | `apiKeyMasked: "****"`，响应体**不含明文 Key** |
| 用户间隔离 | bob 的 providers 长度为 0 |
| 连通性测试 | `{"ok":true,"latencyMs":1838,"message":"连通"}` |

## 2. Agent 对话

### 实现

- `JobRunner.runAssistantTurn`：复用 `runTurn` + `ToolContext`（注入 `rewriteChapter`）+ 工具注册 + 角色权限 + 影响分析 + 快照重建，与 APK 对话链路同源。
- 对话历史走作品库 `sessions` / `messages`（`getOrCreateSession` / `listHistory` / `appendHistory`）。
- 路由：`GET /api/works/:id/chat`（读历史）、`POST`（发消息）。
- Web「作品页 → 助手」tab：气泡对话、工具调用摘要（✓/✕）、影响章节提示、Enter 发送。

### 实测（真实模型）

| 操作 | 结果 |
|---|---|
| 查询人物 | `程野、陶伯、秦守序`，工具 `✓ 读取事实快照` |
| 改人物欲望 | 工具 `✓ 查看人物档案` + `✓ 修改人物档案`，reply 说明影响第 1、2 章 |
| 改人物恐惧 + 影响分析 | `impact: ["第1章：正文提到「程野」；正文提到「老程」","第2章：…"]` |

## 3. 修复的两个真实缺陷

1. **`fetchImpl` 缺失导致对话崩溃**  
   `resolveProvider` / `resolveProviderSession` 构造 `ProviderConfig` 时未传 `fetchImpl`，回退到 `loadDefaultFetch()` → 动态 import `expo/fetch`，在服务端 bundle 中不存在：  
   `Cannot find module '.../expo/build/winter/fetch/fetch'`。  
   修复：两处均显式传入 Node 原生 `fetch`。

2. **影响分析漏掉改档案**  
   `update_entity_profile` 未被 `collectChanges` 采集，导致改人物档案后 `impact` 为空。  
   修复：服务端 `runAssistantTurn` 与 APK `chat.tsx` 的 `collectChanges` 同步补上该工具，改档案后正确列出受影响章节。

## 4. 验收数字

- 全量 Vitest：**656 通过 / 22 skipped**（新增 `server.userModel.test.ts` 8 条 + `uiSmoke` 2 条）。
- `gate:static`：tsc（双端）/ expo lint / server build / 密钥扫描全绿。
- `test:beta`：双账号生成、隔离、下载、重启恢复、在线备份/异目录恢复、回滚全 PASS。
- 浏览器（Playwright）：模型表单、Key 输入、测试按钮、助手输入框、发送按钮全部可见，**0 前端错误**。

## 5. 关于 deepseek-harness 借鉴（用户已选定「小幅借鉴」）

调研结论（已读官方 README 与 `docs/architecture.md`）：

- `deepseek-ai/deepseek-harness` 是**通用编程 Agent**（Cordis 插件架构、一切皆插件），官方标注 developer preview 且「会有破坏性变更」；
- `DSH-APP/DSHA` 是**在 APK 内跑 dsh 的启动器**，与写作领域无关；
- 其工具（bash/文件/终端）与小说写作（蓝图/伏笔/事实快照/门禁）不是同一层次，替换会作废现有 `src/domain` 与 654 个测试。

用户决定：**保留现有领域层，只借鉴两个思路**。本轮已完成的是「用户自定义模型 + Agent 对话」本体；借鉴项列为下一步：

1. **会话事件流**：把 `messages` 升级为 append-only 事件（seq/type/payload），模型上下文由事件投影生成，工具调用与结果可重放（对应其「模型可见即已记录」原则）。
2. **turn 拦截钩子**：在 `runTurn` 外层加 `onPreStep` / `onToolResult` 回调，承载写前校验、成本累计、敏感拦截（对应其 `agent/pre-step` 瀑布事件），不改核心。

## 6. NOT RUN

- NAS Docker 构建、真实手机浏览器、公网 HTTPS 反代、旧版本回滚演练。
- 多 Key 轮换、按角色多模型路由。
- Key 加密存储（当前为明文落库 + 不落日志 + 脱敏返回；加密列为后续硬化项）。

## 7. 入口可见性修复（用户反馈「看不到对话框」）

用户反馈在 Web 上看不到 Agent 对话入口。排查结论：**功能已上线，但入口藏在作品页 8 个标签的第 2 位**，视觉上被淹没（已核对线上 `app.js` 94037 字节与本地完全一致，非缓存/部署问题）。

修复：
1. 「助手」标签改为金色强调样式（`--accent`），激活时金色实底；
2. 新增**右下角常驻悬浮按钮**「✍ AI 助手」，进入作品页即出现，点击直接切到助手标签并滚动到位；
3. 助手面板补充能力说明与 **5 条快捷提问**（查人物、查未收伏笔、改主角欲望、看蓝图、重写章节）。

实测（Playwright，1440×900）：悬浮按钮存在 → 点击后标签正确切到「助手」→ 快捷提问 5 条 → 0 前端错误。线上 `app.js` / `app.css` 均已包含 `.ai-fab`。

验收：全量 **656 通过 / 22 跳过**（uiSmoke 新增 2 条），`gate:static` 全绿。

## 8. 删除作品

用户反馈缺少删除按钮。后端 `deleteWork` 早已存在但前端无入口，且实现有三个真实缺陷，本轮一并修复。

### 修复的缺陷

| 缺陷 | 后果 | 修复 |
|---|---|---|
| 删除不存在的作品返回 200 | 前端无法区分成功/失败 | 先 `getWork` 校验，不存在抛 `NotFound` → 404 |
| 删除别人的作品返回 200 | 越权调用静默成功 | 同上，跨账号一律 404 |
| `server_job_chapters` / `server_job_events` 未清理 | 孤儿行累积 | 事务内按 job_id 级联删除，失败回滚 |

### 前端

- 作品卡片右上角红色「删除」，作品详情页页头也有「删除」；
- 卡片内点击删除时 `stopPropagation()`，不会误进作品详情；
- **二次确认需手输书名**，输错提示「书名不一致，未删除。」；
- 删除后若正停留在该作品页，自动回到作品列表。

### 磁盘策略

正文库目录按防误删策略**保留在磁盘**（`users/<uid>/works/<workId>/`），仅从接口层移除。测试已锁定这一行为。

### 实测

- 删除前 8 个作品 → 删除后 7 个，精确删掉指定那一本，同名作品不受影响；
- 浏览器：删除按钮 8 个、错名保护生效、取消不删、真实删除成功，**0 前端错误**。
- 测试：`server.deleteWork.test.ts` 6 条 + uiSmoke 新增 1 条。

验收：全量 **663 通过 / 22 跳过**，`gate:static` 全绿。

## 9. 建书设置、提示反馈与蓝图阻塞修复

用户反馈的 6 项问题，全部定位到根因并修复。

### 9.1 阻塞级：零章节写不进蓝图

**现象**：从 0 建书后让 AI 写前 10 章蓝图，`write_blueprint` 连续 `✕ 生成章节蓝图`，报「缺少当前章节上下文」。

**根因**：`write_blueprint` 强制要求 `ctx.chapterId`，但新书一章都没有 → 永远拿不到 chapterId → 死锁。蓝图是**写作前置**，不该依赖章节已存在。

**修复**：`write_blueprint` 新增 `chapter_idx` 参数；章节不存在时**自动创建 `planned` 章节**作为蓝图容器（正文为空，不影响门禁）。无 `chapterId` 也无 `chapter_idx` 时给出可操作错误。

**实测**：零章节新书 → 说「写前 3 章蓝图」→ `✓ 生成章节蓝图` ×3 → 章节表出现 3 个 planned 章节，第 1 章蓝图 v1 含 5 条节拍。

### 9.2 AI 补全「没提示」+ 返回空书名

**现象 A**：点「用灵感补全」后毫无反馈。  
**根因 A**：只有 try/catch 的 `alert`，成功路径完全静默，长耗时期间无任何指示。  
**修复 A**：新增全局 `toast()` 组件；补全点立即弹「AI 正在补全设定，通常需要 10–30 秒…」（常驻），完成后替换为结果摘要，失败弹红色错误。

**现象 B**：补全回来是「未命名作品 / 0 条硬规则」。  
**根因 B**：`completeWorkDraftWithSession` 的 `maxTokens: 900` 太小。加入「按数量生成初始资料」后 JSON 必然超长被截断 → `JSON.parse` 失败 → 全字段回退默认值。  
**修复 B**：① `maxTokens` 提到 4000；② `extractJson` 增加截断容错（按 `},` 边界回退 + 补齐括号 + 顶层标量兜底），截断时也能救回已产出的字段。

**实测**：连续两次真实模型调用均返回 `title=迟信摆渡人 / rules=5 / entities=13`；浏览器端提示 `已补全：《重生矿区十年》· 60 章 / 每章 3000 字 · 5 条硬规则 · 28 条初始资料`。

### 9.3 缺章节数 / 全书字数设置

**根因**：后端 `createWork` 只接收 name/genre/premise/model/targetWords 五个字段，`planChapters`、`protagonist`、`hardRules`、叙事人称/视角**全部没写入**（schema 有字段但代码写死默认值）。

**修复**：
- `WorkCreateInput` 扩展 10 个字段，建库时全部落盘；
- 新增 `PATCH /api/works/:id` 修改设置、`GET /api/works/:id/settings` 读取完整设置；
- 新建弹窗补齐：计划章节数、每章字数、**实时「预计全书约 N 万字」**、主角、核心冲突、人称、视角、世界硬规则；
- 作品页新增「设置」按钮，可随时改章节数与硬规则。

### 9.4 缺「生成多少人物/规则/事件」设置

新增 `EntityCounts`（人物/地点/势力/道具/秘密/事件/伏笔 7 类），默认 6/4/3/3/3/5/4。

- 新建弹窗提供 7 个数字输入 + 「恢复默认」「全部不生成」；
- 数量进入 `buildDraftPrompt`，模型按数量产出 `entities`；
- **建库时真正写入实体表**（含同名去重），不是只显示不落盘。

实测：一次补全产出 28 条初始资料并入库。

### 9.5 反馈巡查系统

**发现**：`runtime-beta/.env.server` 里 `PATROL_INTERVAL_MS=0` —— 巡检系统**完全关闭**。发布测试版前必须打开。

**修复**：改为 `300000`（5 分钟一轮），并修正 `startPatrolWorker` 在无全局 Key 时不启动的条件（改为巡检仅在无任何模型时跳过）。

**实测**：重启后日志出现 `[patrol] 扫描 1 条：接受 0 / 驳回 1 / 待复核 0 / 重复 0`，确认在运行。

### 9.6 其他静默点

- 提交作业成功：补 toast「已提交作业，正在生成 N 章」；
- 提交失败：补 toast；
- 创建作品成功：补 toast「已创建《书名》」；
- 文风提取：补 busy/成功/失败三态提示；
- 空灵感点补全：明确提示「先写一句灵感，再让 AI 补全」，并聚焦输入框。

### 验收

- 全量 **671 通过 / 22 跳过**（新增 `server.workSettings.test.ts` 6 条 + `workDraft` 截断容错 2 条）
- `gate:static` 全绿（tsc 双端 / lint / bundle / 密钥扫描）
- 浏览器实测：字数提示、数量设置、空灵感提示、补全中提示、补全完成摘要，**0 前端错误**
- 线上 `app.js` 与本地一致
