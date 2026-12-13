# Codex 开发简报：交办界面按“事务归看板，交互归 Bot”落地（第一版）

日期：2026-12-13 · 指派：Claude（用户要求“先按照这个方案，让 Codex 开发一版”）

## 先读

1. `docs/design/affair-board-redesign-2026-12-12/principles.md`：**本次开发的唯一界面规范**，逐条落实。
2. `docs/design/affair-board-redesign-2026-12-12/agy/mockup.html`：效果图，用浏览器打开，顶部可切换 10 个场景。本版只做现有引擎已经支持的部分，见“范围”。
3. `docs/decisions/0056-affairs-as-markdown-engineering.md` §1（含 2026-12-13 补充）、`0048` §4（已修订）、`0055`。
4. `AGENTS.md`：架构宪法、产品交付纪律。**你不得新建、修改或删除 `docs/decisions/` 下的任何 ADR**；需要改 ADR 时停下来，在汇报里说明。

## 用户在真实 Studio 里要能验收的（完成标准）

用现有的“调研”交办走一遍：

1. **确认前**：新建一件交办，Bot 拟好方案后：
   - 中栏看板显示方案（验收清单、授权边界、计划步骤），并且**可以直接改**：改验收项文字、切必需 / 可选、增删验收项、改联网上限、增删本地只读目录、增删可写子目录。改动写入事务（由主进程落盘），刷新后仍在。
   - 中栏**没有**“确认方案并开始”按钮，没有“待你处理 / 等你确认”字样，没有黄 / 红告警大框；只有一行事实状态，如“方案 v1 草稿，未生效 · 去右栏确认 →”（链接，不是按钮）。
   - 右栏 Bot 面板顶部的**待决区**有一张确认方案卡：逐条列出验收项（每条一行）、读 / 写 / 对外三行边界、计划步骤一行；“在中栏修改 ↗”；按钮“确认方案并开始”“让 Bot 重拟”。中栏改了一条，卡片立刻同步，并标“刚改了 N 处”。
   - 点确认后开工；卡片消失，聊天里只留一行回执。
2. **执行中**：没有待决时，右栏待决区整个消失；左栏、状态栏没有任何“需要你”标记。
3. **等你处理**（来源不足 / 需要决定、权限待批、修订待确认、有缺口交付）：每一种都只在右栏待决区以卡片出现，卡片上写清事实和选项后果，按钮只在这里。中栏只写事实（停在第几步、缺哪几项）。
4. **左栏**：交办列表按生命周期分组（进行中 / 已结束，或按现有数据可得的状态），去掉“待你处理 / 等你处理”分组；需要你时只有一个小圆点和中性状态词。
5. **底部状态栏**：不复述当前正在看的事务、不整条染色；只在**其他项目**有待决时显示“其他项目待决 · N”，点开是跨项目列表。
6. **右栏收起时**：顶栏 Bot 面板开关上显示待决数字；中栏状态行带“打开右栏 →”。
7. **全窗口决策按钮只有一处**（右栏待决卡）。同一件需要你的事，醒目提醒最多一处。

## 范围

**本版做**：上面的界面分工；看板上直接编辑方案（确认前直接写入；确认后修改验收清单或授权边界时，生成待确认变更，在右栏卡片里确认）；右栏待决区与聊天的分工；左栏、状态栏、顶栏的收敛；删除中栏底部遗留的“交办沟通”区（`owner-panel.tsx` 中 `own-affair-discussion`）和中栏所有决策按钮。

**本版不做**（ADR 0056 的引擎部分，另排）：Markdown 为本体的存储改造、Bot 区块标记、模板系统、通用类型（代码开发 / 测试 / 持续运维）的执行引擎、事务关联、目录写租约。新写的界面组件不要把调研写死成唯一形态：用通用的“待决请求”“方案”“验收项”结构，不要到处 `if (a.research)`。

## 架构约束

- 状态唯一所有者是主进程（`AffairDirectoryService` / `OwnerRuntime`）。界面只消费派生结果。“需要你”的判断统一从现有单一派生（`src/shared/owner/affair-presentation.ts` 的 `deriveAffairPresentation`）扩展出来，左栏圆点、右栏待决卡、状态栏计数、顶栏数字**全部消费同一份派生**，不得各自计算。
- 看板直接编辑方案：新增或扩展主进程接口写入方案字段，走现有 IPC schema 和 revision 校验；不要让渲染进程直接写文件。确认前的方案编辑直接生效；确认后对验收清单 / 授权边界的修改走待确认变更（复用现有 `research.proposal` / `deskRevision` 机制，能合并成一种就合并）。
- 不新增第二状态所有者，不新增重复 IPC 契约。
- 界面文案只用：事务、交办、Bot、方案、验收清单、授权边界、步骤、证据、产出。不出现：约定、§、分工、算力位、泳道、执行会话、派工。

## 相关代码（起点，不限于此）

- 中栏：`src/renderer/src/features/owner/owner-panel.tsx`、`affair-now.tsx`、`owner-agreement.tsx`、`owner-board.tsx`、`owner-flow.tsx`、`research-view.tsx`、`owner-step.tsx`
- 右栏：`owner-desk-surface.tsx`（现在的“找你的事”）、`owner-quick-actions.tsx`、`desk-revision-card.tsx`、`owner-desk-context.tsx`
- 左栏：`owner-sidebar.tsx`、`owner-tree.tsx`
- 状态栏和跨项目浮层：`owner-attention.tsx`、`owner-signals.ts`、`owner-status.ts`
- 派生：`src/shared/owner/affair-presentation.ts`
- 主进程：`src/main/owner/affair-directory.ts`、`src/shared/owner/desk-revision.ts`、`src/main/mcp/modules/owner-affair/`

## 验证（交付前必须做）

1. `pnpm typecheck`、`pnpm lint`、受影响的单元测试全部通过；为新的派生规则（“需要你”只在一处、待决区零项隐藏、方案编辑落盘）补单测。
2. 受影响的真实 Electron 冒烟要更新并跑通，至少：`smoke:owner-write-permission-real`（里面还在点中栏的“确认约定并开始”，要改成右栏待决卡）以及其他引用了旧文案或旧按钮的冒烟。跑不通的如实写明原因。
3. 在真实 Electron 里按“完成标准”1～7 走一遍（可用现有夹具驱动），截图存到 `docs/design/affair-board-redesign-2026-12-12/codex-v1-screens/`。
4. 在你的分支上提交，提交信息说明做了什么、没做什么。不要推送，不要合并到 main。

## 汇报

先说用户现在能做什么、还不能做什么；再列改动、验证结果（附命令输出摘要和截图路径）、残余风险和没完成的项。
