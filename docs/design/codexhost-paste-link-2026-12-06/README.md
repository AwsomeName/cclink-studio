# CodexHost 粘贴链接添加机器 · 设计

> 2026-12-06。用户要求由 **agy（Antigravity CLI）设计产品逻辑和界面**。Claude 只负责出题、核对事实、修正一处命令错误，并把结果落盘。设计取舍保持 agy 的原样。只是设计，不授权开发。
>
> 依据：[CodexHost 访问方式复核](../../research/codexhost-access-model-2026-12-06.md)。

## Claude 核对意见

**核对属实（已读代码或实测确认）**

- 现有弹窗与卡片：
  - 名称是必填；
  - 地址栏预填 `http://127.0.0.1:`；
  - 占位符写的是 `4310` 和 `xxx.chost.dev`；
  - “重命名”“更新令牌”用的是 `window.prompt`，“移除”用的是 `window.confirm`（见 `ComputeSlotsSettings.tsx:240`、`254`、`265`）。
- 主进程：
  - 客户端超时是 15 秒；
  - 已有 `not-ready`（503）错误码；
  - 本机一键导入相关代码都存在：`codexhost-local-discovery.ts`、`shouldOfferLocalImport`、`dismissedOrigins`、`thisMachine`；
  - 设计里提到的 `FloatingSurface`、`TrustedRendererGuard`、`useRuntimeQuotaStore` 也都在仓库里。
- CodexHost 一侧：
  - `web pair --json` 输出的是两个字段 `{url, token}`，`url` 不带 `#token=`；
  - 二维码和“复制登录链接”给出的是 `url#token=…`。

**已修正**

- agy 原文写“跨网中转运行 `codexhost web pair --relay`”。这条命令不对：`--relay` 后面必须跟自建中转的主机名。走官方中转，应该运行 `codexhost web pair`，在向导里选官方中转。README 和效果图都已改正。

**需要注意**

- 第 2.4 节说 429 时“读取 `Retry-After`”。在 CodexHost 的认证限流代码附近，没有找到它发送 `Retry-After` 头。实现时以 60 秒窗口为准，有这个头再用它的值。
- 第 2.3 节引导用户运行 `codexhost web pair --lan`。这条命令会把对方的 Web 切到 `0.0.0.0` 并重启 Web，对方 Web 终端会断开，但任务不受影响。引导文案里应该提一句。

**效果图检查**

在内置浏览器里按 1280×1000 逐个打开了 12 个状态：empty、ready-lan、ready-https、local-link、connecting、error-401、error-unreachable、error-429、duplicate、added、update、manual。都能切换，弹窗居中，没有错位，图上没有真实令牌。

用 `file://` 静态快照打开时，`?screen=` 参数不会生效，要点页面顶部的按钮切换。

**需要你拍板**：见第 3 节 D1–D4。agy 的推荐依次是：

- D1：同一台电脑只原地更新，不建第二张卡；
- D2：令牌只放在弹窗的局部引用里，脱敏预览由主进程生成；
- D3：粘贴后不自动联网，点“添加”才发唯一一次请求；
- D4：移除改用 Studio 的深色确认弹窗。

## 实现与验收（2026-12-06，按 D1–D4 推荐实现）

用户现在能做的：在“运行时额度 → 添加机器”里粘贴另一台电脑 CodexHost 的登录链接（或 `web pair --json` 输出），看到脱敏预览后一键添加；同一台电脑换地址只会原地更新；卡片上可用同一弹窗“更新连接”；“移除”会说明不收回令牌。

- 主进程：`codexhost-connection-input.ts` 离线解析与脱敏；客户端区分本机令牌 401、令牌失效 401、429（无 `Retry-After` 时按 60 秒）、网络错误码；连接文件新增 `remoteNodeId`，探测与本机导入时回填；`add` 返回 `saved / duplicate / failed`，`updateConnection` 先验证、拒绝别的电脑。
- IPC：新增 `previewCodexHostInput`、`updateCodexHostConnection`，`addCodexHost` 改收粘贴原文或手动输入，移除 `updateNodeToken`。
- 界面：`CodexHostConnectionDialog`（添加 / 更新共用）与 `RemoveMachineDialog`，取代原三栏表单、`window.prompt` 更新令牌和 `window.confirm`。
- 真实 Electron 验收：`node scripts/codexhost-paste-link-smoke.mjs`（先 `npx electron-vite build`）。在本机局域网地址上启动临时模拟 CodexHost（本次生成的测试令牌，不读取、不输入真实令牌），12 项全部通过，截图在 [acceptance/](./acceptance/)。
- **尚未验收**：真实的另一台电脑（真实 CodexHost、真实令牌、跨机局域网 / Tailscale / 中转）。需要你在另一台电脑上“复制登录链接”，粘进 Studio 走一遍。

---

> **日期**：2026-12-06 · **角色**：产品设计 · **交付范围**：仅产品逻辑设计与静态交互效果图，不改代码、不改文件。
>
> **效果图**：[mockup.html](./mockup.html)（单文件零外部依赖，深色工作台风格，支持顶部切换与 `?screen=empty|ready-lan|ready-https|local-link|connecting|error-401|error-unreachable|error-429|duplicate|added|update|manual` 全部 12 个状态；所有地址、账号与脱敏令牌均为虚构示例）。
>
> **依据与现有实现**：[codexhost-access-model-2026-12-06.md](../../research/codexhost-access-model-2026-12-06.md)、[ComputeSlotsSettings.tsx](../../../src/renderer/src/components/settings/compute-slots/ComputeSlotsSettings.tsx)、[codexhost-origin.ts](../../../src/main/codexhost/codexhost-origin.ts)、[codexhost-slot-adapter.ts](../../../src/main/codexhost/codexhost-slot-adapter.ts)、[codexhost-client.ts](../../../src/main/codexhost/codexhost-client.ts)、[codexhost-connection-store.ts](../../../src/main/codexhost/codexhost-connection-store.ts)、[codexhost-local-discovery.ts](../../../src/main/codexhost/codexhost-local-discovery.ts)、[LocalCodexHostImportDialog.tsx](../../../src/renderer/src/features/runtime-quota/LocalCodexHostImportDialog.tsx)。

---

## 结论先行与进度声明

- **一句话设计结论**：把“添加机器 → CodexHost”从当前的「必填名称 + 预填 `http://127.0.0.1:` + 拆开填地址和令牌（贴整条链接反而报错）」改造为 **「单框粘贴远程登录链接（或 `web pair --json`）→ 离线脱敏预览 → 选填名称 → 单次只读校验后添加」**，并用同一套粘贴弹窗取代卡片上的 `window.prompt` 更新令牌与 `window.confirm` 移除提示，同时用 `manifest.nodeId` 消除同机多地址重复卡片。本机一键导入维持现有实现不动，只做误贴本机链接时的无缝分流衔接。
- **用户功能进度**：用户在真实 Studio 中**还不能**粘贴 CodexHost 登录链接添加另一台电脑，**还不能**留空名称自动取主机名，**还不能**收到区分“本机令牌跨机 / 429 限流 / macOS 本地网络权限”的指引，**还不能**避免同一台电脑因换地址产生重复卡片，卡片更新令牌也仍是明文 `window.prompt`。本轮仅产出设计与效果图，尚未进入实现与真人验收。
- **工程准备度**：本机 CodexHost 一键发现与确认导入（[codexhost-local-discovery.ts](../../../src/main/codexhost/codexhost-local-discovery.ts)）、只读 HTTP 客户端（[codexhost-client.ts](../../../src/main/codexhost/codexhost-client.ts)）与 `0600` 连接存储（[codexhost-connection-store.ts](../../../src/main/codexhost/codexhost-connection-store.ts)）均已存在；本设计直接在其上做增量演进，不新增第二套状态所有者或凭证文件。

---

## 1. 用户端到端验收动作（真实 Studio 可执行）

> 以下动作均在真实 Studio（`设置 → AI 与服务 → 运行时额度`）及另一台装有 CodexHost 的电脑上执行；全部通过后才可宣称本能力闭环完成。

| #      | 验收场景                                      | 真人执行步骤                                                                                                                                                                                                                                   | 可观察通过标准                                                                                                                                                                                                                                                                                                 |
| ------ | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A1** | **主流程：粘贴远程链接 2 步添加（名称留空）** | 1. 在另一台电脑的 CodexHost 打开「设置 → 连接设备」，启用 Tailscale HTTPS 或官方加密中转（或同一 Wi‑Fi），点「复制登录链接」。<br>2. 在 Studio 打开「运行时额度」→ 点「＋ 添加机器」→ 把链接直接粘进唯一输入框 → 名称留空 → 点「测试并添加」。 | ① 粘贴后立即展示**脱敏预览**（主机地址、连接方式徽章、令牌尾号 `••••xxxx`，原文本框不再暴露完整明文），不自动发网；<br>② 若为局域网 HTTP，预览区出现琥珀色明文传输提示；<br>③ 点击「测试并添加」后弹窗关闭，看板出现新卡片，名称自动使用对方 `manifest.hostname`，并自动完成首次只读探测显示在线与各 AI 额度。 |
| **A2** | **无界面 `web pair --json` 粘贴**             | 在另一台电脑终端运行 `codexhost web pair --lan --json`，复制完整 JSON 输出粘贴到 Studio 唯一输入框并添加。                                                                                                                                     | 与 A1 同样解析出主机与脱敏令牌并成功添加，不需要手工提取字段。                                                                                                                                                                                                                                                 |
| **A3** | **误贴本机链接引导与一键导入衔接**            | 在「添加机器」框中粘贴 `http://127.0.0.1:4400/?token=<任意>=`（本机回环或 `?token=` 链接）。                                                                                                                                                   | ① 主按钮保持禁用，**不发送网络请求**；<br>② 明确提示「这是本机登录链接，跨电脑使用会返回 401」；<br>③ 若本机正运行 CodexHost，点提示区「改用本机一键接入」直接切换至现有本机确认导入弹窗（`LocalCodexHostImportDialog`），不重复造流程。                                                                       |
| **A4** | **异常输入实时识别**                          | 依次粘贴：① 仅地址无令牌 `http://192.168.1.20:4400`；② 截断令牌 `http://192.168.1.20:4400/#token=abc`；③ `chc_` 开头文本；④ 普通乱文本；⑤ 明文公网 `http://example.com:4400/#token=<20位>`。                                                   | 每种都无需联网即给出对应中文反馈，主按钮禁用；仅地址时点「带此地址转去手动填写」能自动展开手动区并预填地址。                                                                                                                                                                                                   |
| **A5** | **真实错误映射与可操作下一步**                | 触发：① 用本机令牌访问局域网地址（401a）；② 在对方重新生成远程令牌后用旧链接添加（401b）；③ 连续错误 10 次触发 429；④ 关闭 macOS「本地网络」权限或关闭对方局域网开关连局域网地址；⑤ 指向非 CodexHost 端口（404）。                             | ① 401a 明确指出“本机令牌不能跨机”；② 401b 指出“令牌无效或已重新生成”；③ 429 明确提示限流与等待秒数；④ macOS 局域网不可达给出「系统设置 → 隐私与安全性 → 本地网络」排查指引；⑤ 404 指出非 CodexHost 或版本不兼容；所有失败均**不写入** `connections.json`。                                                     |
| **A6** | **同机换地址去重（`nodeId` 一致）**           | 先用局域网地址添加书房 Mac；再复制同一台书房 Mac 的官方中转或 Tailscale 链接，在「添加机器」里粘贴并点「测试并添加」。                                                                                                                         | 不生成第二张重复卡片；弹窗切换为「同一台电脑已存在」对比态，显示已有记录与新链接对比，点「更新为新地址与令牌」后原地替换连接并刷新成功，保留原名称。                                                                                                                                                           |
| **A7** | **卡片「更新连接」取代 `window.prompt`**      | 在对方 CodexHost 点「重新生成」使卡片变 401；点击卡片上的「更新连接」→ 先故意粘贴错误令牌看拦截 → 再粘贴正确新链接点「验证并更新」。                                                                                                           | ① 全程无 `window.prompt`；② 错令牌不覆盖旧配置；③ 误贴另一台电脑链接时弹出 `nodeId` 不一致拦截；④ 新链接校验通过后原地更新并恢复在线。                                                                                                                                                                         |
| **A8** | **移除机器与安全真相核查**                    | 点卡片「移除」，检查确认弹窗文案并确认移除；同时检查 Studio 诊断面板、控制台日志、DevTools 网络/状态与 `userData/codexhost/connections.json`。                                                                                                 | ① 确认弹窗明确说明「只删除本机副本，不会吊销令牌，收回权限需去对方 CodexHost 重新生成」；② 确认后卡片消失且 `connections.json` 删除该条记录；③ 整个过程无任何明文令牌出现在诊断面板、日志、渲染进程全局 store 或错误信息中，未触碰系统钥匙串。                                                                 |
| **A9** | **折叠手动填写兜底**                          | 打开「添加机器」，展开「改为分别填写地址和令牌」，确认地址栏默认为空（不再预填 `http://127.0.0.1:`）、占位符为 `4400` 与 `.r.chost.dev`、令牌框为密码掩码，填写后可正常添加。                                                                  | 手动模式可独立完成添加，校验规则与粘贴模式完全一致。                                                                                                                                                                                                                                                           |

---

## 2. 完整产品逻辑

### 2.1 主流程（粘贴一条链接 → 预览 → 添加 → 卡片出现）

```mermaid
flowchart TD
  A["点击「＋ 添加机器」<br/>默认选中 CodexHost 标签"] --> B["唯一粘贴框（空态）<br/>下方展示紧凑「去哪复制链接」引导"]
  B --> C["用户粘贴远程链接或 pair JSON"]
  C --> D["主进程离线解析（零网络、零落盘）<br/>parseCodexHostInput"]
  D -->|本机链接 / 缺令牌 / 截断 / 明文公网 / 无效文本| E["原地展示分类反馈与下一步动作<br/>主按钮保持禁用"]
  D -->|解析为有效远程连接| F["原输入框折叠为「已识别连接」脱敏预览卡<br/>主机 + 传输方式 + 令牌 ••••xxxx + 清除重贴<br/>（局域网 HTTP 附琥珀色明文提示）"]
  F --> G["名称栏选填（留空默认 manifest.hostname）<br/>用户确认后点击「测试并添加」"]
  G --> H["主进程调用 GET /api/peer/v1/manifest<br/>Authorization: Bearer（单次只读校验）"]
  H -->|401 / 429 / 不可达 / 超时 / 不兼容| I["停留弹窗展示原因与可执行下一步<br/>不写入磁盘，可改贴或重试"]
  H -->|校验通过，但 nodeId 命中已有卡片| J["进入「同一台电脑已存在」对比态<br/>推荐：原地更新为新地址与令牌"]
  H -->|校验通过且为新机器| K["写入 userData/codexhost/connections.json（0600）<br/>记录 origin / token / remoteNodeId / name"]
  J -->|确认更新| K
  K --> L["关闭弹窗，清空临时引用<br/>看板出现新卡片并立即发起首次只读探测"]
```

**关键交互设计原则**：

1. **名称改为选填**：留空时占位符明确提示 `留空将自动使用对方主机名（如 Mac-Studio）`，主进程在 `manifest` 校验通过后取 `manifest.hostname` 作为初始名（超长截断至 64 字符），用户事后仍可点卡片「重命名」。
2. **先离线预览，点击主按钮再联网**：粘贴后只做离线语法与安全分类，**绝不在用户未确认时自动向刚粘贴的任意 URL 发送带 Bearer Token 的网络请求**，防止用户误贴钓鱼链接时把令牌直接发往陌生服务器，也避免手误粘贴未完成文本消耗对方 429 限流配额。
3. **有效粘贴即收起明文**：一旦离线解析为有效远程连接，原输入框立刻切换为结构化「已识别连接」脱敏预览卡（只显示主机地址、连接方式、令牌后 4 位 `••••a1b2` 和「清除/重新粘贴」按钮），既防止肩窥/截图泄露，也让用户一眼确认连的是哪台主机、走明文还是加密。

### 2.2 输入识别矩阵（零网络实时反馈）

主进程 `parseCodexHostInput(raw)` 统一处理首尾空白，按以下优先级判定：

| #     | 输入类型                                                   | 判定规则                                                                                                                                                              | 弹窗反馈与可执行下一步                                                                                                                                                                                                                                                                                                                                      | 主按钮                     |
| ----- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| **1** | **有效远程链接**（中转 / Tailscale / 局域网 / 公网 HTTPS） | 标准 URL，`http:` 或 `https:`，无 `username/password`，`hash` 中含 `#token=<16..512 非空白>`，非回环地址，且公网主机必须为 `https:`                                   | 折叠为脱敏预览卡：显示 `host[:port]`、传输方式标签（`官方加密中转 · HTTPS` / `Tailscale · 加密` / `自定义 HTTPS` / `局域网 · HTTP 明文`）、令牌尾号 `••••xxxx`。若为 `lan` 明文 HTTP，加显琥珀色明文提醒；「去哪复制链接」自动折叠。                                                                                                                        | **可用**（「测试并添加」） |
| **2** | **有效 `pair --json` 输出**                                | 合法 JSON 对象，含字符串 `url` 与 `token`（兼容 `url` 自带 `#token=` 且与 `token` 一致，或 `url` 为纯 origin + 独立 `token`）；应用与 #1 相同的地址/回环/明文公网校验 | 与 #1 展示相同的脱敏预览卡，额外标轻标签 `来自 web pair --json`。若 JSON 中 `url` 所带 token 与 `token` 字段不一致，报错提示重新复制完整输出。                                                                                                                                                                                                              | **可用**                   |
| **3** | **本机链接**（回环地址或 `?token=`）                       | 主机属 `loopback`（`127.0.0.1`、`localhost`、`[::1]`），**或** URL 使用查询参数 `?token=`（CodexHost 本机启动链接特征）                                               | 蓝色/琥珀色分流卡：**「这是一条本机登录链接，不能用来连接另一台电脑」**——说明本机令牌跨机必然返回 401。<br>· 若要添加**这台电脑**：检测到本机运行时给出主动作 **「改用本机一键接入」**（直达已有 `LocalCodexHostImportDialog`），未运行时提示执行 `codexhost web`。<br>· 若要添加**另一台电脑**：引导回对方「设置 → 连接设备」复制带 `#token=` 的远程链接。 | **禁用**                   |
| **4** | **只有地址，没有令牌**                                     | 合法 `http(s)://` 非回环地址，无 `#token=` 也无 `?token=`（用户常误从浏览器地址栏复制）                                                                               | 提示：**「已识别主机地址 `192.168.1.20:4400`，但缺少远程访问令牌」**。<br>给出两步选择：① 回对方 CodexHost 点「复制登录链接」（整条复制，别只复制地址栏）；② 点快捷按钮 **「带此地址转去手动填写」**（展开手动模式并预填该地址，光标落入令牌框）。                                                                                                          | **禁用**                   |
| **5** | **明文公网 HTTP**                                          | 含令牌，但主机为非回环/非 RFC1918/非 `.local`/非 Tailscale `100.64.0.0/10` 且协议为 `http://`                                                                         | 红色安全拦截：**「公网地址必须使用 https://，否则远程令牌会以明文在公网传输」**。提示检查中转/反代 HTTPS 地址，严禁放行。                                                                                                                                                                                                                                   | **禁用**                   |
| **6** | **令牌被截断或含非法字符**                                 | 存在 `#token=`（或 JSON `token`），但为空、长度 `< 16` 或 `> 512`、含空格/换行、或含省略号 `...` / `••••`                                                             | 警告：**「链接里的令牌不完整（当前仅 N 位，疑似复制截断）」**。提示在 CodexHost 里直接点「复制登录链接」按钮，不要手动拖选复制或粘贴脱敏文本。                                                                                                                                                                                                              | **禁用**                   |
| **7** | **误贴 `chc_` 外部客户端令牌**                             | 文本以 `chc_` 开头（或包含 `:4398`）                                                                                                                                  | 明确告知：**「这是本机外部客户端令牌（4398 端口），不含账号额度接口，无法用于跨机看板」**。引导从「设置 → 连接设备」复制远程登录链接。                                                                                                                                                                                                                      | **禁用**                   |
| **8** | **明显不是链接的文本**                                     | 非法 URL 且非 JSON（如自然语言、终端报错、纯 IP 缺协议、单串裸令牌）                                                                                                  | 提示：**「未识别出 CodexHost 连接链接」**。给出两行示例：`https://my-mac.r.chost.dev/#token=…`、`http://192.168.1.20:4400/#token=…`；若识别为纯 16+ 位单串文本，补充提示「如果你只有单独的令牌，请展开下方『分别填写地址和令牌』」。                                                                                                                        | **禁用**                   |

> **换行容错边界**：若用户从终端复制 `codexhost web pair --lan` 被窗口宽度折断的链接，仅在去除首尾空白后仍以 `http://` 或 `https://` 开头且包含 `#token=`、各行均不含空格时，允许合并行内换行再做严格 URL/令牌长度校验；含空格的多行普通文本绝不做拼接。

### 2.3 「去哪复制链接」弹窗内极简引导

空态下直接内置在输入框下方，用最少文字覆盖桌面与无界面两种电脑；粘贴有效链接后自动收起为一行 `▸ 去哪复制链接？`（点击可重新展开）：

- **另一台电脑有桌面 / 网页界面**（3 步）：
  1. 打开对方 CodexHost → **设置 → 连接设备**
  2. 启用一种连接方式（推荐 **Tailscale HTTPS** 或 **加密中转**；同局域网可选 **同一 Wi‑Fi**）
  3. 点 **「复制登录链接」**，回到这里直接粘贴
- **另一台电脑无图形界面（仅终端）**：
  - 同一局域网：`codexhost web pair --lan`（或加 `--json`，整段复制粘贴即可）
  - 跨网中转：`codexhost web pair`（交互向导里选官方中转；`--relay <主机名>` 只用于自建中转）

### 2.4 连接校验错误与用户可执行下一步

点击「测试并添加」或「验证并更新」后，主进程单次调用 `GET /api/peer/v1/manifest`，错误映射如下：

| 错误场景                                 | 判定依据                                                                                                              | 弹窗展示标题与原因                                | 用户可执行的下一步                                                                                                                                                                                                                                                                |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **401a · 本机令牌跨机**                  | HTTP `401` 且响应正文含本机令牌跨机特征（如 `local` / `original local port` / `codexhost web pair`）                  | **「这是本机令牌，不能用来跨电脑连接（401）」**   | ① 回到那台电脑的「设置 → 连接设备」启用连接方式并点「复制登录链接」（带 `#token=`）；② 若要连**本机**，点「改用本机一键接入」。                                                                                                                                                   |
| **401b · 远程令牌无效或已重生成**        | HTTP `401`/`403`（非 401a）                                                                                           | **「远程访问令牌无效或已被重新生成（401）」**     | 回到那台电脑的「设置 → 连接设备」确认是否点过「重新生成」，重新点「复制登录链接」粘贴。（提示：1 分钟内连续出错 10 次会被限流。）                                                                                                                                                 |
| **429 · 触发限流**                       | HTTP `429`，读取 `Retry-After`（默认 60 秒）                                                                          | **「验证失败次数过多，已被对方暂时限流（429）」** | 显示倒计时（如「请等待约 60 秒后重试」）；提示先回对方电脑确认拿到最新链接再试，修改输入可随时重新准备。                                                                                                                                                                          |
| **连不上 · 局域网（macOS）**             | 网络异常且 `originKind === 'lan'`，当前系统为 macOS（常见 `EHOSTUNREACH` / `ENETUNREACH` / `EPERM` / `ECONNREFUSED`） | **「无法连接局域网主机（`192.168.1.20:4400`）」** | 按概率列出 3 步排查：① **检查 macOS「本地网络」权限**：系统设置 → 隐私与安全性 → 本地网络 → 开启 **CCLink Studio**（开启后若仍无效请重启 Studio）；② 确认两台电脑在同一 Wi‑Fi 且对方已开启「同一 Wi‑Fi」连接；③ 检查对方防火墙是否放行 `4400` 端口，或改用 Tailscale / 加密中转。 |
| **连不上 · 中转 / Tailscale / 非 macOS** | 网络异常（其余 `originKind` 或系统）                                                                                  | **「无法连接到该 CodexHost 地址」**               | 检查对方 `codexhost web` 是否正在运行、中转/Tailscale 是否在线、端口号（默认 `4400`）是否正确，以及本地网络代理是否拦截。                                                                                                                                                         |
| **版本不兼容 / 非 CodexHost**            | HTTP `404`，或响应不是 JSON / 缺少 `version` 或 `hostname`                                                            | **「该地址不是 CodexHost，或版本不兼容」**        | 确认端口是否正确（Web 默认 `4400`，不是外部客户端端口 `4398`）；若确为 CodexHost，请升级对方 `@codexhost/cli` 后重试。                                                                                                                                                            |
| **连接超时**                             | 15 秒无响应（`timeout`）                                                                                              | **「连接超时（15 秒未响应）」**                   | 检查对方电脑是否休眠、两机网络是否互通、跨网中转是否可达；点「重试」或换用另一种连接方式。                                                                                                                                                                                        |
| **对方正在启动**                         | HTTP `503`（`not-ready`）                                                                                             | **「对方 CodexHost 正在启动（503）」**            | 等待几秒后点「重试」。                                                                                                                                                                                                                                                            |

### 2.5 同一台电脑重复添加处理（`origin` + `manifest.nodeId` 双重去重）

1. **同 `origin` 已存在**：
   - 在离线解析阶段主进程即可匹配已保存列表，或提交时命中。
   - 不允许重复新建，直接展示已有卡片名与地址，提供 **「用此链接更新该机器连接」**（走校验后覆盖）与 **「取消」**。
2. **不同 `origin`，但 `manifest.nodeId` 与已有 CodexHost 卡片相同**（例如先前是局域网 `http://192.168.1.20:4400`，现在粘贴官方中转 `https://study-mac.r.chost.dev`）：
   - `manifest` 校验通过后发现 `remoteNodeId` 命中已有记录，**暂不落盘**，弹窗切入 **`duplicate` 对比态**。
   - 同屏对比：已有卡片（名称、旧地址与方式） vs 本次粘贴（新地址与方式、脱敏尾号），注明「设备标识（`nodeId`）一致，属于同一台电脑」。
   - **默认主操作**：「更新为新地址与令牌（推荐）」——原地替换该卡片的 `origin` 与 `token`，保留卡片 ID 与用户自定义名称，并立即刷新。
   - **次操作**：「取消」（保留原配置不变）。
   - **特殊保护（命中本机一键导入的回环节点）**：若命中的已有卡片是 `originKind === 'loopback'` 的「本机 CodexHost」，明确提示「这台电脑已通过本机回环地址接入（更安全且不依赖局域网）」，默认推荐 **「保留本机直连并关闭」**，不推荐把本机降级为局域网 HTTP。
3. **跨来源隔离不变**：`remoteNodeId` 去重**仅在 `codexhost` 来源内部生效**，绝不合并 `local`（Studio 本机直用）卡片与 `codexhost` 卡片，保持既有「同机多来源不合并」架构约定。

### 2.6 卡片「更新连接」（取代 `window.prompt`）

- **更名理由**：用户需要维护连接不仅发生在令牌重新生成（401），也发生在换用中转域名、局域网 IP 变化、从 HTTP 升级到 HTTPS 时；叫 **「更新连接」** 覆盖全部场景。
- **入口**：
  - 远端 CodexHost 卡片头部操作区常驻次级按钮 `更新连接`（与 `刷新`、`重命名`、`移除` 并列）；
  - 当卡片状态为 `auth-failed`（401）或 `unreachable` 时，在卡片告警条内直接突出主按钮 `更新连接`（本机 `loopback` 卡片在 401 时继续优先展示 `重新读取本机令牌`，避免让本机用户粘贴）。
- **弹窗流程**（复用同一个组件，`mode: 'update'`）：
  1. 标题 `更新连接 · <机器名>`，顶部展示当前地址（如 `当前：192.168.1.20:4400`），不显示名称栏（重命名归独立操作，避免混淆）。
  2. 支持直接粘贴新链接（或 `pair --json`）；若展开下方「改为分别填写地址和令牌」，地址栏自动预填当前 `origin`，方便只替换令牌。
  3. **先校验后覆盖**：点「验证并更新」后先调 `manifest`；任何失败都**不改动**原有 `connections.json`。
  4. **防张冠李戴校验**：若原卡片已记录 `remoteNodeId`，且新链接 `manifest.nodeId` 与之不同，弹窗拦截提示「这个链接指向的是另一台电脑（`office-linux`），而非当前卡片（`study-mac`）」，给出 **「改作新机器添加」** 或 **「返回重新粘贴」**，禁止误覆盖。
  5. 校验通过后原子覆盖 `origin`、`token`（并补齐/确认 `remoteNodeId`），关闭弹窗并立刻刷新该卡片。

### 2.7 移除机器说明（取代 `window.confirm`）

点击卡片「移除」打开与 Studio 深色风格一致的轻量确认弹窗（复用 [LocalCodexHostImportDialog.tsx](../../../src/renderer/src/features/runtime-quota/LocalCodexHostImportDialog.tsx) 的层级与 `FloatingSurface` 注册），清晰写明两点：

1. **本地影响**：从看板移除「书房 Mac」会**立即删除 Studio 本机保存的地址和远程令牌副本**，不会停止或修改那台电脑上的 CodexHost。
2. **权限收回真相**：该远程令牌由所有已连接设备共用且不过期，**移除机器不会吊销令牌**。若要彻底收回访问权限，请到那台电脑的 CodexHost「设置 → 连接设备」点击 **「重新生成」**（注意：手机及其他已连设备届时也需要重新登录）。

### 2.8 安全告知（不包装成只读授权）

| 出现位置                      | 触发条件                                 | 精准文案（控制字数，直说真相）                                                                                                                                            |
| ----------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **添加/更新弹窗底部常驻提示** | 始终可见（不可折叠隐藏）                 | **权限说明**：此链接里的远程令牌等同于那台电脑的**完整控制权**（与手机等设备共用、不过期）。Studio 仅调只读接口查额度，不派活；令牌只存本机 `0600` 文件，不进系统钥匙串。 |
| **预览区明文警示条**          | 仅 `originKind === 'lan'` 且为 `http://` | **局域网明文传输（HTTP）**：令牌会以明文经过当前局域网，仅建议在受信任的私有 Wi‑Fi 使用；公共网络或跨网请改用 **Tailscale HTTPS** 或 **加密中转**。                       |
| **移除确认弹窗**              | 点击「移除」                             | 移除只删 Studio 本机副本，不会让令牌失效；要收回权限请在对方 CodexHost「设置 → 连接设备」点「重新生成」（其他设备会同时掉线）。                                           |

### 2.9 状态所有者、令牌生命周期与诊断日志边界

| 维度                       | 约束设计                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **唯一持久化所有者**       | [CodexHostConnectionStore](../../../src/main/codexhost/codexhost-connection-store.ts)（`userData/codexhost/connections.json`，目录 `0700`、文件 `0600`，严格遵守 `NO_SYSTEM_KEYCHAIN`）。对外摘要 `CodexHostConnectionSummary` 永不含 `token`。                                                                                                                                                                             |
| **唯一快照所有者**         | [ComputeSlotService](../../../src/main/compute-slots/compute-slot-service.ts)（内存态）；渲染进程 [useRuntimeQuotaStore](../../../src/renderer/src/features/runtime-quota/runtime-quota-store.ts) 仅作只读镜像，绝不存放任何输入草稿或令牌。                                                                                                                                                                                |
| **预览在主进程做**         | 新增无网络、无状态 IPC `parseCodexHostInput({ raw })`：主进程统一复用 `parseCodexHostOrigin`（含 `node:net` `isIP` 与 RFC1918/Tailscale 判定）解析链接与 JSON，**只返回脱敏预览结构**（`origin`、`originKind`、`maskedToken: '••••a1b2'`、`tokenLength`、`duplicateOriginNode?`、`classification`），永不回传原文或完整令牌。避免渲染进程再写一套解析器造成规则漂移。                                                       |
| **令牌在渲染进程停留边界** | ① 仅在弹窗打开期间存在于弹窗组件内部局部引用（绝不入 Zustand、`localStorage`、URL 或错误态）；<br>② 一旦 `parseCodexHostInput` 判定为有效连接，UI 立刻隐藏原输入并替换为脱敏预览卡，**DOM 中不再保留明文**；<br>③ 弹窗提交成功、点「清除/重新粘贴」、点击取消、按 `Esc` 或组件卸载时，立即把局部引用与输入框值清零；<br>④ 经 `preload` 白名单 IPC 送入主进程时，走类型化 Zod 契约且经 `TrustedRendererGuard` 校验可信窗口。 |
| **日志与诊断允许项**       | 操作类型（`add` / `update`）、`originKind`、`host:port`（零路径/query/hash）、`manifest.version`、HTTP 状态码、网络错误码（如 `EHOSTUNREACH`）、耗时 `durationMs`、错误分类码。                                                                                                                                                                                                                                             |
| **日志与诊断严禁项**       | 任何完整或可还原的 `token`、原始链接（含 `#token=` / `?token=`）、`pair --json` 原文、`Authorization` 请求头、明文邮箱。错误消息由主进程按固定中文模板生成，禁止直接拼接用户输入或远端原始错误正文。                                                                                                                                                                                                                        |

### 2.10 手动「分别填写地址和令牌」的去留与位置

- **决定：保留，降级为弹窗底部默认折叠区**（`▸ 改为分别填写地址和令牌`）。
- **放置位置**：在单粘贴框与（选填）名称栏下方、权限说明上方；展开后原地切换表单区域（顶部可一键「← 回到粘贴整条链接」）。当用户只贴了地址缺令牌时，提示条提供「带此地址转去手动填写」一键展开并带入地址。
- **同步修正的旧缺陷**：删除现有 [ComputeSlotsSettings.tsx](../../../src/renderer/src/components/settings/compute-slots/ComputeSlotsSettings.tsx) 中预填的 `http://127.0.0.1:` 初始值；地址占位符修正为 `http://192.168.1.20:4400 或 https://my-mac.r.chost.dev`；令牌继续使用 `type="password"`。

---

## 3. 需要用户拍板的决定

| #      | 待拍板事项                                                          | 备选方案                                                                                                                                                                                                                          | 推荐与理由                                                                                                                                                                     |
| ------ | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **D1** | **同机不同地址（`nodeId` 相同）重复添加时，是否允许保留两张卡片？** | **A（推荐）**：只提供「原地更新为新地址与令牌」或「取消」，不建第二张卡。<br>**B**：额外提供「仍作为独立卡片添加」次级按钮。                                                                                                      | **推荐 A**。同一来源（CodexHost）下出现两张同机卡片会导致刷新翻倍、紧张计数重复、用户难辨哪张是当前通道；若确需换通道，原地更新最干净。                                        |
| **D2** | **有效粘贴后到点击「添加」之间，令牌暂存方式**                      | **A（推荐）**：主进程无状态解析，渲染进程用脱敏预览卡替换 DOM，明文仅留组件 `useRef` 并在提交/关闭/清除时立即置空。<br>**B**：主进程内存存短期 `draftId`（TTL 10 分钟、单次有效），粘贴解析成功瞬间渲染进程彻底清空一切明文引用。 | **推荐 A**（若追求极致渲染进程零驻留可选 B）。A 无草稿过期重贴摩擦、无额外主进程状态，且已杜绝 DOM 截屏、store、日志和持久化泄露；B 仅在应对渲染进程内存转储威胁时有增量收益。 |
| **D3** | **粘贴完有效链接后，是否自动静默请求 `manifest` 预览主机名？**      | **A（推荐）**：粘贴只做离线解析预览（零网络），用户点「测试并添加」才发唯一一次 `manifest` 请求。<br>**B**：粘贴完自动联网拉取 `manifest.hostname` 展示在预览卡里。                                                               | **推荐 A**。远程令牌 = 整机控制权，不应在用户未看清地址和明文提示前就自动把令牌发给刚粘贴的任意 URL（防误贴钓鱼链接、防误耗 429 限流）。                                       |
| **D4** | **移除机器确认框形式**                                              | **A（推荐）**：改为 Studio 统一深色确认弹窗（可清晰呈现「只删本机副本 + 去 CodexHost 重新生成」两层信息）。<br>**B**：继续用原生 `window.confirm`，只改文案。                                                                     | **推荐 A**。现有 `LocalCodexHostImportDialog` 已建立深色弹窗样式，移除确认复用同套壳体改动极小，可读性和安全告知效果远好于 `window.confirm`。                                  |

---

## 4. 对现有实现要改哪些点（仅清单，不写代码）

1. **新增连接输入解析模块**：`src/main/codexhost/codexhost-connection-input.ts`（新文件）
   - 统一解析远程登录链接（`#token=`）、`codexhost web pair --json`（`{url, token}`）和手动分离输入；
   - 识别本机链接（`?token=` / loopback）、缺令牌、截断令牌、`chc_` 令牌、明文公网 HTTP 与明显无效文本；
   - 产出脱敏预览对象（`maskedToken`、`originKind`、分类码与下一步文案），复用 `parseCodexHostOrigin`。
2. **复用并修正地址校验模块**：[src/main/codexhost/codexhost-origin.ts](../../../src/main/codexhost/codexhost-origin.ts)
   - 保持 `parseCodexHostOrigin` 对入库 `origin` 的严格约束（拒绝携带路径/query/hash 落盘），供新解析模块调用；
   - 核对错误提示中的示例与端口口径（`4400`、`.r.chost.dev`）。
3. **增强错误细分**：[src/main/codexhost/codexhost-client.ts](../../../src/main/codexhost/codexhost-client.ts)
   - `CodexHostErrorCode` 增加 `'rate-limited'`（429），并在 401 时限定字节读取正文区分 `'local-token-rejected'` 与普通 `'auth'`（严禁把正文原文或请求头写入日志）；
   - 429 时解析 `Retry-After` 头并传递冷却秒数；
   - 网络不可达时保留结构化底层错误码（如 `EHOSTUNREACH`/`EPERM`），以便结合 `originKind === 'lan'` + `darwin` 生成 macOS「本地网络」权限排查指引。
4. **连接存储补 `remoteNodeId` 与原地更新**：[src/main/codexhost/codexhost-connection-store.ts](../../../src/main/codexhost/codexhost-connection-store.ts)
   - `connectionSchema` 增加可选字段 `remoteNodeId?: string`（向后兼容存量 `connections.json`，不触发 quarantine）；
   - 新增 `findByRemoteNodeId(remoteNodeId)`、`recordRemoteNodeId(id, remoteNodeId)` 与 `updateConnection(id, { origin, token, remoteNodeId? })`（校验新 `origin` 不与其他记录冲突，原子写入 `0600`）。
5. **适配器支持选填名、同机识别与先验后改**：[src/main/codexhost/codexhost-slot-adapter.ts](../../../src/main/codexhost/codexhost-slot-adapter.ts)
   - `add()` 改为解析统一输入，名称留空自动取 `manifest.hostname`；校验后检查 `remoteNodeId` 冲突，未确认替换前抛结构化重复冲突供 UI 展示对比态；
   - 新增 `updateConnection(nodeId, input)`：先调 `manifest` 验证，若原记录有 `remoteNodeId` 且与新主机不一致则拦截（防贴错电脑），验证通过后原子覆盖；
   - `probeNode()` 与 `importLocal()` 拿到 `manifest.nodeId` 后回填 `remoteNodeId`。
6. **服务、共享契约与 IPC 通道**：
   - [src/shared/compute-slots.ts](../../../src/shared/compute-slots.ts)、[src/shared/ipc/compute-slots.ts](../../../src/shared/ipc/compute-slots.ts)、[src/shared/ipc/compute-slots-contract.ts](../../../src/shared/ipc/compute-slots-contract.ts)、[src/preload/compute-slots-api.ts](../../../src/preload/compute-slots-api.ts)、[src/main/compute-slots/compute-slots-ipc.ts](../../../src/main/compute-slots/compute-slots-ipc.ts)、[src/main/compute-slots/compute-slot-service.ts](../../../src/main/compute-slots/compute-slot-service.ts)：
   - 新增无网络、无落盘 IPC `parseCodexHostInput`（只回传脱敏预览与本地 candidate/已存在匹配信息）；
   - 升级 `addCodexHost` 入参支持粘贴原文或手动分离输入、选填 `name`、`replaceExistingNodeId?`，错误返回支持结构化元数据（如 `retryAfterSec`、`existingNode`、`isLocalMacLan`）；
   - 新增 `updateCodexHostConnection` 替代裸 `updateNodeToken`（支持同时更换地址与令牌，先验后写并立即刷新）。
7. **渲染进程弹窗与卡片改造**：[src/renderer/src/components/settings/compute-slots/ComputeSlotsSettings.tsx](../../../src/renderer/src/components/settings/compute-slots/ComputeSlotsSettings.tsx)、[compute-slots.css](../../../src/renderer/src/components/settings/compute-slots/compute-slots.css)
   - 重写 `AddMachineDialog` 为统一 `CodexHostConnectionDialog`（支持 `mode: 'add' | 'update'`）：单粘贴框、脱敏预览卡、可折叠引导、选填名称、折叠手动填写、各类错误与重复对比态、误贴本机链接时跳转 `LocalCodexHostImportDialog`；
   - 删除 `http://127.0.0.1:` 初始预填与错误端口 `4310` / 错误域名 `xxx.chost.dev`；
   - 卡片操作区用弹窗式「更新连接」替换 `window.prompt`，用深色确认弹窗替换 `window.confirm`；
   - 修正页面未配置横幅文案为粘贴远程登录链接指引。
8. **配套文档口径同步**（非功能阻塞，随实现同步）：更新 `docs/features/codexhost-integration.md` 中过时描述（见调研结论 5.2 节）。

---

## 5. `/grilling` 自我拷问（先给结论，再挑刺）

### 总体判断

这套方案能把添加另一台 CodexHost 的操作压到**“对面复制一次 → Studio 粘贴一次 → 点添加”**，同时堵住 401 盲猜、429 死磕、macOS 本地网络权限黑盒、同机重复卡片和明文 `window.prompt` 5 个高频痛点。但落地时有 **6 个真实边界与失败路径** 必须在编码前钉死，不能靠“以后再补”。

### 逐条挑刺

1. **历史存量卡片没有 `remoteNodeId`，同机去重会漏判一次**
   - **问题**：老版本手动添加的 `connections.json` 记录里还没有 `remoteNodeId`。若那台机器当前离线（尚未经历新版本的首次在线探测），用户又粘贴了它的中转链接，此时去重比对会漏判，导致短时间出现两张卡片。
   - **处理**：① 任何 `probeNode()` / `importLocal()` 成功后立刻静默回填 `remoteNodeId`；② 若后续某次探测发现内存中两张 `codexhost` 卡片拥有相同 `remoteNodeId`，在较新或离线那张卡片顶部给出轻提示「与『书房 Mac』为同一台电脑，可移除多余入口」，绝不静默删用户数据。
2. **本机已一键导入，又粘贴了“本机的局域网/中转链接”会不会冲突？**
   - **问题**：用户在自己电脑上开了局域网/中转，顺手把“本机的远程链接”粘进了「添加机器」。这不会命中回环拦截（因为主机是 `192.168.x.x` 或 `.r.chost.dev`），但 `manifest.nodeId` 会命中本机已有的 `loopback` 节点！
   - **处理**：`importLocal()` 必须同步持久化 `remoteNodeId`；当 `duplicate` 命中的已有卡片 `thisMachine === true`（回环直连）时，默认推荐「保留本机直连（127.0.0.1）并关闭」，明确告知不要把本机降级成局域网明文或绕道中转。
3. **本机已有 `local` 卡片，会不会和 `codexhost` 卡片混淆或误去重？**
   - **问题**：`local`（Studio 直用）和 `codexhost`（宿主观测）是两个来源，但描述的是同一台物理机。
   - **处理**：`remoteNodeId` 仅属于 `CodexHostConnectionStore` 内部去重键，绝不跨来源合并；看板仍保持两张卡（`local` 标「Studio 直用」，`codexhost` 标「仅经宿主/远端」）。
4. **用户贴了本机链接，但之前点过本机导入条的「暂不提示」怎么办？**
   - **问题**：如果按 `shouldOfferLocalImport`（会过滤 `dismissedOrigins`）决定是否显示「改用本机一键接入」，点过「暂不提示」的用户就看不到按钮了。
   - **处理**：弹窗内识别到本机链接属于用户**主动尝试添加本机**，此时只要 `candidate` 非空（即本机确实运行着 CodexHost）就显示「改用本机一键接入」，不受 `dismissedOrigins` 抑制。
5. **429 限流不仅发生在添加弹窗，也会发生在看板刷新**
   - **问题**：如果用户在弹窗连续试错 9 次后关闭弹窗，去点看板刷新，第 10 次触发 429；若 `codexhost-slot-adapter.ts` 没有映射 `rate-limited`，卡片只会显示笼统的 `UNKNOWN / HTTP 429`。
   - **处理**：`codexhost-client.ts` 的 429 映射同时服务于添加/更新弹窗和日常 `probeNode`，看板节点也要能清晰展示“认证错误过多触发限流，请 1 分钟后再试”并附「更新连接」入口。
6. **把“安全告知”写太长没人看，写太软等于误导**
   - **问题**：把“远程令牌 = 整机控制权”写成“Studio 仅做只读查询，请放心使用”是在帮高危凭证背书；写三段小作文又没人读。
   - **处理**：压缩到 2 行加粗关键事实（**完整控制权 · 所有设备共用 · 不过期**），紧贴操作按钮上方常驻展示；局域网明文 HTTP 只在命中 `lan` 时点亮琥珀色警示，减少狼来了效应，同时在移除确认时把「重新生成收回权限」讲透。
