# 运行时额度 · 实现方案（Claude）

> 2026-12-06。依据同目录 agy 的 [README.md](./README.md) 和 [mockup.html](./mockup.html)。本文假定 agy 的 6 个拍板项都按推荐执行；用户拍板前不开工。agy 的实测结论还没有由 Claude 复核，见 §4。

## 0. 用户能力与完成标准

- **现在能做**：在 设置 → AI 与服务 → 算力位 手动刷新后，看到本机 agy、本机 Codex 的额度窗口；手填地址和令牌后，还能看到 CodexHost 的额度。
- **现在不能做**：
  - 日常工作台上看不到额度；
  - 看不到本机 Claude Code 订阅额度；
  - 本机 CodexHost 要手填令牌才能接入。
- **完成标准**：真人在真实 Studio 里，从状态栏点开额度浮层，在里面看到本机 Codex、agy，以及经本机 CodexHost 观测到的 Claude 订阅窗口。每个窗口显示已用 % 和重置时间；拿不到的值标“未知”并写明原因。

## 1. 原则：不新增状态所有者

`ComputeSlotService`（`src/main/compute-slots/compute-slot-service.ts`）仍是额度快照的唯一所有者。状态栏、浮层、Agent 运行环境提示和设置页都只读同一份 board。不新增第二个缓存，也不新增额外的 IPC 契约族。

## 2. 切片

### 切片 1：全局入口（只做 UI，复用现有数据）

- `SettingsPage.tsx`：把“算力位”改名为“运行时额度”；顶部加一个指向“模型用量”的链接，“模型用量”页也加回链。
- 新增 `features/runtime-quota/`：
  - `quota-status-item.tsx`：挂到 StatusBar。显示最紧张窗口的已用 %，没有数据时显示“额度”。
  - `quota-popover.tsx`：按 mockup 的 global-popover 态实现。和本机重叠的 CodexHost 行默认折叠。
  - `quota-view.ts`：纯函数，负责挑最紧窗口、给出紧张/耗尽分级（复用看板阈值：≥90% 紧张，100% 耗尽），以及判断要不要折叠同机重复行。配单测。
- 数据：沿用 `computeSlots.getBoard` 和 `refresh`。新增一个 board 变更事件（主进程推送）：任一入口刷新后，其他入口同步更新，不用各自轮询。这是现有契约里唯一的新增项。
- **验收**：重启 Studio 后状态栏显示“额度”，且没有发起探测。点开浮层，再点刷新，能看到本机 Codex 和 agy 的窗口。然后打开设置页，看到的是同一份数据，设置页不再重新探测。

### 切片 2：本机 CodexHost 一键接入

- 新增 `src/main/codexhost/codexhost-local-discovery.ts`：
  - 只在用户点击时读取 `~/.codexhost/web-service-ready.json`；
  - 读之前校验：文件不是软链接、属于当前用户、权限是 0600、地址严格是 loopback；
  - 只把 address 和 version 返回给渲染进程，令牌留在主进程；
  - 用户在确认弹窗点确认后，才把令牌写进现有的 `CodexHostConnectionStore`。
- 新增 IPC：`computeSlots.discoverLocalCodexHost`（只返回元数据）和 `computeSlots.importLocalCodexHost`（导入后立即首次探测）。
- **失败降级**：
  - 文件不存在：提示“CodexHost 未运行”；
  - 校验不通过：拒绝导入，并保留手填入口。
- **验收**：本机 CodexHost 运行时，点“一键接入”，确认后浮层出现 CodexHost 节点及其 harness 额度；停掉 CodexHost 再刷新，节点变灰，并保留上次的观测时间。

### 切片 3：经 CodexHost 观测 Claude 订阅

- Studio 侧基本不用改代码：CodexHost 的 `claude-code` 账号额度已经通过 `codexhost-slot-adapter.ts` 映射进看板。要做的是三件事：
  - 在浮层里把这一行优先露出，标“仅经宿主”；
  - 本机 `claude-code` 行的说明里，引导用户去接入 CodexHost；
  - 对 CodexHost 报 `notInstalled` 的情况，如实显示“本机 CodexHost 未找到独立安装的 claude CLI”。
- 不在 Studio 里调用 `get_usage`，不放宽沙箱（拍板项 3 选 A，C 不做）。
- **验收**：本机有可用的 `claude` CLI 且已登录订阅时，浮层显示 Claude 的 5 小时、7 天和模型分项窗口。不满足条件时，显示的原因和 agy 列的三种退化态一一对应。

### 切片 4（可选，等拍板项 4 选 B 再做）

- Agent Run 结束后，对本机节点做一次节流刷新（间隔 ≥3 分钟）；
- 默认关闭的定时刷新，间隔 ≥5 分钟，只刷新本机和 loopback 节点，连续失败 2 次就暂停。

## 3. 架构清单

| 项 | 结论 |
| --- | --- |
| 状态所有者 | `ComputeSlotService`，只有一个 |
| 生命周期 | 启动时不探测；随主进程启动和销毁，沿用现有 `dispose` |
| 权限面 | 新增读一个本机文件（经用户确认）；不碰钥匙串，不读 Claude 凭证 |
| 人工确认点 | 导入本机 CodexHost 令牌 |
| 诊断 | 沿用节点的 `diagnostics` 字段；发现失败时只记录原因码，不记路径内容或令牌 |
| 验证 | 写 `quota-view` 和 `local-discovery` 的单测；跑 `pnpm verify`；最后做 §2 的真人验收 |

## 4. 开工前必须复核（agy 的结论，Claude 尚未验证）

1. CodexHost 0.35.1 的 `claude-code` 插件确实通过 `get_usage` 拿到订阅窗口，并且这些窗口出现在 `codexhost/harness/accounts/list` 的返回里。
2. `web-service-ready.json` 的字段和权限与 agy 的描述一致，令牌只在 `loginUrl` 里。
3. 本机没有独立安装的 `claude` 时，CodexHost 返回的确切状态值，用来写退化文案。

任何一条不成立，切片 2 或 3 先停，回报用户后再继续。

## 5. 估算

- 切片 1：约 1 天
- 切片 2：约 1 天
- 切片 3：约 0.5 天（前提是 §4 第 1 条成立）
