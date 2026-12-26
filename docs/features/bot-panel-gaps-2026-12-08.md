# Bot 面板问题清单（2026-12-08）

> **历史问题清单**　缺口按 12 月 8 日的代码记录。此后已加入描述编辑和记忆工具，勿直接沿用当时的待办清单。后续处置见[ADR 0048](../decisions/0048-bot-instance-bound-to-project.md)。

来源：用户在真实应用里反馈，agy 调研、Claude 抽查代码核实。本文只记录问题与建议，未改代码。

## 总判断

Bot 目前只完成“第一刀”（身份、主进程调度、只读调研），权限、可写范围、完整输入框都在“第二刀”未落地。Bot 有两套割裂的对话：

- **总台（`owner-desk-<ownerId>`）**：复用普通 `AgentPanel`，能贴图、`@`、有工具，但不能提议记忆，cwd 会跟着顶栏项目漂移。
- **事务对话（`ResearchView`）**：主进程 `OwnerRuntime` 调度、能沉淀记忆，但输入框只收纯文本、零工具。

## 问题清单

### 1. “全权限”名不副实，Bot 建不了文件夹、写不了文档（P0）

- `OwnerProfile.level` 默认 `'full'`（`src/renderer/src/features/owner/bot-create.ts`），但 `AgentToolAuthorizationBroker` 完全不读它；界面 `LEVELS_VISIBLE = false`（`owner-people.tsx:50`）。
- 事务所有回合在 `src/main/owner/owner-runtime.ts:238-239` 写死 `allowedTools: []`、`disableBuiltinTools: true`，后端随之关掉全部工具。
- 左侧事务授权目录由 `OwnerSourceDirectories` 管理，只读；`research-work-core.ts` 提示词却让模型叫用户“去左侧授权保存目录”，误导。
- 建议：按 ADR 0041 落地“有界可写事务”——事务约定声明可写范围，只给执行会话开放限于该范围的写工具；`level` 接入 `AgentToolAuthorizationBroker`；协调会话保持零工具。**不要直接删 `disableBuiltinTools`。** 同时修正提示词话术。
- 待用户拍板：写文件应在总台做，还是在事务里做。

### 2. 事务输入框不能贴图 / 附件 / `@` 挂载 / 停止（P1）

- `research-view.tsx:682-688`：`ComposerFrame` 配 `actionBar: { kind: 'simple' }`、`maxLength: 1500`、`stopCapability: hidden`，未接 `onPaste`/`onDrop`/`enhancements`。
- `owner-runtime:converse` 只收字符串，`startStudioRun` 不透传图片/资源。
- 建议：新增受限增强模式（如 `kind: 'affair'`）：贴图与附件（复用 `AgentMessageImageStore`，扩展 converse 的 Zod contract）、`@` 只列本事务文档与已授权目录文件、开放停止和语音；所选算力位不支持图片时发送前提示。

### 3. Bot 设置不能在应用内编辑（P1）

- 「描述」页只有只读 `<pre>` + 「在访达中显示」（`owner-people.tsx:466-482`）；IPC（`src/shared/ipc/owner-profile.ts`）无写 `描述.md` 的接口，`OwnerProfileService` 只在创建时写一次。
- `ProfileEditor` 只能改名字/头像/职责，不能改 `roleRef`。
- ADR 0040 只禁止 Bot 改描述，不禁止用户在应用内改。
- 建议：`OwnerProfileService.saveDescription(id, content, expectedHash)`（原子写、大小上限、外部修改冲突检测）+ 描述 Tab 原地编辑；补 `roleRef` 切换。

### 4. 后台链路不一致（P2）

- 事务链路注入记忆 + 事务快照，**不注入 `描述.md`、`roleRef`**。
- 总台链路由 `OwnerDeskContext.contextFor` 注入名字/职责/`描述.md`（截断 4000 字）/记忆，**不注入 `roleRef`**。
- 总台会话 `workspaceRef: { kind: 'global' }`，但后端 cwd 回退 `this.getWorkspacePath?.()`（`local-codex-backend.ts:175`），会静默落到顶栏当前项目。
- 建议：抽主进程只读 `OwnerIdentityContext` 统一两条链路的身份/角色/描述/记忆注入；global 会话不得静默绑定顶栏项目。

### 5. 记忆与 AGENTS.md（P2）

- 每个 Bot 有独立记忆：`userData/owners/<ownerId>/memory.json`（`OwnerMemoryService` 唯一写者），镜像 `我的空间/Owner/<名字>/记忆.md`（手改不回流）。
- 没有每 Bot 的 `AGENTS.md`/`CLAUDE.md`（有意设计，定位走 `描述.md`）。Claude Code 后端 `settingSources: []`；Codex 可能读到当前项目 cwd 下的 `AGENTS.md`（推测，未验证）。
- ADR 0040 的 `owner_memory_propose` / `owner_memory_search` MCP 工具未实现，总台里说“以后都……”无法沉淀记忆。
- 建议：实现这两个 MCP 工具（只写当前会话对应 ownerId，经 `OwnerMemoryService.propose` 门控）。

### 6. 「记忆 / 描述」面板高度不能拖（P1）

- `owner.css:2257-2259` `.own-people-bottom { flex: none; height: 220px; }`，无拖拽条。
- 建议：参照 `agent-panel-view.tsx` 的 `.agent-composer-resize-handle`，加 `role="separator"` 拖拽条，clamp 上下区最小高度，双击恢复 220px，支持方向键。

## 建议顺序与验收动作

| 优先级 | 事项 | 真人验收 |
| --- | --- | --- |
| P0 | 事务有界写入 + level 接线 + 提示词修正 | 给事务授权可写目录后，让 Bot 建文件夹写文档，磁盘上真实出现；范围外删除仍暂停确认；未授权时给出正确说明 |
| P1 | 描述应用内编辑 + 面板拖高 | 拖动面板高度、双击复原；应用内改描述保存，重开仍在；外部同时修改时拒绝静默覆盖；总台回复体现新描述 |
| P1 | 事务输入框贴图/附件/`@`/停止 | 事务对话 Cmd+V 贴图，Bot 能描述图片；`@` 只出现本事务资源；答复中可停止 |
| P2 | 统一身份/记忆注入 + 总台 cwd + 记忆 MCP | 总台说“以后都先列三条结论”出现确认卡并进入记忆；新事务回复体现描述、角色和该规则；切换项目后总台不静默写入新项目 |
