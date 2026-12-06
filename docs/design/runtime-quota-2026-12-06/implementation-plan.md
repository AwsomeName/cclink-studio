# 运行时额度 · 实现方案（Claude）

> 2026-12-06。依据同目录 agy 的 [README.md](./README.md) 和 [mockup.html](./mockup.html)。

## 用户决定（2026-12-06）

agy 的 6 个拍板项全部按推荐执行：

1. 设置页改名为“运行时额度”；
2. 本机 CodexHost 采用“只读发现 + 弹窗确认后一键导入”；
3. Claude 订阅额度只经本机 CodexHost 观测，不放宽沙箱；
4. 刷新只按需，另外在 Agent Run 结束后对本机节点做节流刷新（≥3 分钟），默认没有定时刷新；
5. 与“模型用量”页保持分开，两页互相加链接；
6. 浮层里与本机重复的 Codex、agy 默认折叠。

第 4 项的推荐 A 本身就包含“Run 结束后节流刷新”，所以 §2 原来的切片 4 改为随切片 1 一起交付，不再是可选项。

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

## 4. 开工前复核结果（2026-12-06，Claude 用 Studio 自己的只读客户端实测）

1. **未能实测。** 这台机器没有独立安装的 `claude`，所以无法确认 CodexHost 的 `claude-code` 插件能否通过 `get_usage` 拿到订阅窗口。Studio 侧的映射不依赖这一点：插件返回什么窗口就显示什么；返回不了，就按 3 中的状态显示原因。
2. **属实。** `~/.codexhost/web-service-ready.json` 权限为 0600，含 `address`（`http://127.0.0.1:4400/`）、`version`（0.35.1）、`web_pid` 和 `loginUrl`。令牌只在 `loginUrl` 的 `?token=` 里。
3. **属实。** `codexhost/harness/inspect` 对 claude-code 返回 `notInstalled`，卡在 `resolve-executable` 阶段；经映射后，看板里的运行时状态是 `not-installed`。

## 5. 估算

- 切片 1：约 1 天
- 切片 2：约 1 天
- 切片 3：约 0.5 天（前提是 §4 第 1 条成立）

## 6. 交付与验收（2026-12-06）

**用户功能进度**：

- 状态栏右侧常驻“额度”入口：启动时显示“额度 · 未检查”，不探测；点开浮层后只刷新本机（本机节点和回环地址上的 CodexHost），状态栏随即显示最紧的窗口，例如“额度紧张 · Codex 93%”。
- 浮层里：
  - 分区显示本机直用的 Codex、agy、Claude Code，以及经本机 CodexHost 观测到的运行时；
  - 和本机重复的 Codex、agy 默认折叠；
  - 能直达完整看板和历史 Token 用量。
- 本机 CodexHost：
  - 能发现，并在确认后一键接入；
  - 确认之前不保存任何东西，令牌只在主进程读取；
  - 回环节点报认证失败时，可以“重新读取本机令牌”。
- Agent 面板“运行环境”菜单：Codex 选项下显示缓存的额度，例如“额度：每周已用 93%”，打开菜单不触发探测；另有“全部运行时额度 ↗”入口。
- 设置页“算力位”改名为“运行时额度”，与“模型用量”页互相加了链接。
- 本机 Claude Code 行会说明订阅额度看不到的具体原因。这台机器上的原因是“本机 CodexHost 没找到独立安装的 claude 命令行”。
- Agent Run 结束后，如果本机节点已经查过、距上次超过 3 分钟、且没有探测在途，就刷新一次本机节点。

**验收证据**：

- `scripts/runtime-quota-smoke.mjs`：真实 Electron（`out/main` + 构建产物 renderer），一次性 profile，只读探测本机真实的 Codex、agy、CodexHost。9 项全部 PASS。截图在 [acceptance/](./acceptance/)。

**工程门禁**：

- `pnpm typecheck`、`pnpm lint`、`format:check`、各项边界检查、`pnpm build` 通过。
- 受影响模块的单测全部通过。
- 完整 `pnpm test` 中有 6 个超时失败，都在 git 真实仓库测试和 agy ACP 取消测试里，与本改动无关：
  - 单独重跑时 git 的 3 个文件通过；
  - ACP 测试单独连跑 3 次都通过。

**还不能做 / 未验证**：

- 真实的 Claude 订阅窗口没有在任何机器上看到过：这台机器没有独立安装的 claude，无法证明 CodexHost 的 `get_usage` 路径可用。
- 远端 CodexHost 的浮层摘要只做了单测，没有用真实远端机器验证。
- “Run 结束后自动刷新”只有单测，没有在真实应用里跑一轮 Agent 验证。
