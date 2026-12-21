# Claude 对 agy 评估的核对与硬质疑

[agy 评估](agy-evaluation.md) · [交互原型](mockup.html)

agy 引用的代码证据我已逐条抽查，均属实。下面只写它漏掉、说轻或说错的部分。

## 一、真正的根因（按严重度）

1. **删除能力不是“云端没有”，而是 Studio 没接。** agy 判断“未找到删除接口，需要业务云新增 `deletePairedAgent`”，这一点说重了。托管包 `chatcc-agent@0.8.50` 的 README 写明“To unpair, delete the server in the CCLink app”，Agent 会从云端同步解绑结果（`src/index.js:880` `reconcilePairedClients('app_unpair')`）。所以手机 App 已有删除主机的云函数。缺的是：Studio 没调用它，也没核实它是否接受桌面身份（`client_im_user_id` + `device_id`）。这件事先查业务云现有函数，再决定是否新增接口。
2. **设置页的主机行全部不可点。** `CclinkPanel.tsx` 中 `disabled={configuration || ...}`，设置页传入 `configuration`，每行都被禁用，右箭头却照常显示。用户点任何主机都没有反应。
3. **重复主机由 Agent 身份重置产生，旧身份不会自动消失。** 重装、清空 `~/.chatcc` 或重新配对后会生成新 `agent_id`，旧记录留在云端。Studio 自己的报错文案（`cclink-agent-host-service.ts:530`）让用户“去手机 App 删除旧电脑”；另一处文案（`cclink-agent-checks.ts:28`）让用户执行 `chatcc reset`。Studio 托管安装不提供全局 `chatcc` 命令，用户照着做也走不通。
4. **列表混入了本机。** 截图里 `appledeMacBook-Pro.local` 出现两次，其中一台很可能是这台 Mac 自己的托管 Agent。Studio 丢弃了本机 `agent_id`（`localAuthorization()` 只返回枚举），因此无法标注“本机”，也无法从“我能连接的主机”中排除本机。
5. **与 CodexHost 主机的实现彻底分叉。** 同一页的 CodexHost 主机支持改名、移除、单机检查和打开项目，由 `ComputeSlotService` 统一管理。`ComputeSlotSource` 已预留 `'cclink'`，但 CCLink 没有接入。按 AGENTS.md，这属于“同类产品逻辑维护两套代码”，应该收敛。

## 二、原型的问题

- **离线原因是编的。** 原型显示“心跳超时”“连接断开”，但 `getPairedAgents` 只返回 `status` 和 `last_seen`（`PairedAgentResponse`），没有离线原因。真实版本只能显示“最后在线时间”，原因需要业务云提供。
- **“主机 6/10” 名额同样没有数据来源。** 当前接口不返回名额，需要业务云补充。
- **统一列表要靠 `ComputeSlotService` 接入 CCLink 来实现**，不能只把两套卡片画在一起。否则又是“只复用界面、底层两套流程”。

## 三、建议分两刀

| 刀 | 范围 | 依赖 |
|---|---|---|
| 1 · Studio 单侧 | CCLink 主机接入 `ComputeSlotService`，与 CodexHost 共用主机卡（打开项目、检查、详情、本机标识、同名提示与 ID 尾码、最后在线时间）；账号区改为手机号尾号，删除重复的托管按钮；托管包内 `reset` 改为带强确认的按钮 | 无 |
| 2 · 删除与解绑 | 调用手机 App 已在使用的删除主机云函数；确认云端不会在 `getPairedAgents` 时自动恢复已删除的配对 | 先核实业务云现有函数和桌面身份是否可用，再在协作仓登记跨仓变更 |

第一刀能立刻解决“点不动、分不清、不知道哪台是本机”；只有第二刀能解决“删不掉”。

## 四、需要用户决定

1. ~~CCLink 和 CodexHost 主机是合并成一个列表，还是分区展示、共用主机卡？~~ **2026-12-21 用户决定：分区展示，共用主机卡。**
2. “删除”默认是**从账号删除主机**（释放名额，所有设备都看不到），还是**仅当前电脑不再连接**？
3. 确认业务云前，旧主机要不要允许**在本机先隐藏**？我倾向不做假删除，只显示“请在手机 App 删除”。

## 五、第一步实现状态（2026-12-21）

已实现，只改 Studio：

- CodexHost 与 CCLink 共用 `src/renderer/src/components/settings/HostCard.tsx`，动作顺序统一为：打开远程项目、检查连接、重命名、（来源特有动作）、移除。两个来源各自管理自己的状态，只把主机信息映射到同一张卡片。
- CCLink 主机卡显示在线、连接中或离线，离线时带最后在线时间；同名主机带 ID 尾码，列表上方提示同名；只有在线主机可以打开远程项目；改名和移除按钮禁用，悬停说明原因。
- “这台电脑”：托管服务调用托管包的 `ping --json`，读取本机 Agent ID，与主机列表比对，不读 Agent 文件。触发时机为托管上线、配对成功、打开设置页（每次启动一次）以及点击“检查连接”。
- 账号区显示手机号尾号，退出需要二次确认；被控端去掉重复的“开启托管”按钮；在“管理 Agent”中新增“重置本机配对”，需勾选确认后执行（`reset --yes`）。原先让用户在终端执行 `chatcc reset` 的提示已改为指向该按钮。

未验收：真实账号下的设置页效果。Claude 没有屏幕权限，未能在开发版中查看。删除主机（第二步）尚未开始。

## 六、第二步：删除主机（2026-12-21）

- 业务云（`sszz-cloud`，`deploy/handlers/agent.js`）已有 `unpairAgent`，就是手机 App 删除主机时调用的函数。它与 `getPairedAgents` 使用相同的鉴权（`user_id` 加 `auth_token`），桌面可以直接调用，不需要改业务云，也不需要登记跨仓变更。
- 删除语义以现有云函数为准：撤销**本账号所有设备**到这台主机的配对；主机记录本身保留，其他账号不受影响。旧配对迁移遇到已撤销的配对会跳过，所以刷新列表后主机不会再出现。目前不支持“只让这台电脑不再连接”，这需要业务云新增接口。
- Studio：`CclinkRemoteService.unpairServer` 经 IPC `cclink:unpairServer` 调用；主机卡的「移除」与 CodexHost 共用同一个确认弹窗，弹窗写明删除后的影响，确认后刷新列表。“这台电脑”的记录也可以删除，弹窗会单独提示。
- 未验收：没有用真实账号删除过主机。仓库的 `HEAD` 不等于线上部署版本，线上返回的数据可能有细微差异。
