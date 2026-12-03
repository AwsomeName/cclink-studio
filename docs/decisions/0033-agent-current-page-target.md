# ADR 0033：Agent 关联当前页面与用户登录环境的按轮授权

- 状态：proposed（2026-11-30，等待用户确认设计 `docs/design/agent-current-page-2026-11-30/`）
- 日期：2026-11-30
- 负责人：
- 修订：ADR 0016（补充“用户指定页面”与“猜测账号”的区分）；取代提交 `84578e4a`
  中“草稿 Profile 不交给 Agent”的未成文规则

## 问题

用户在 Studio 中手动打开的本地 Browser Tab 都带登录草稿 Profile（架构文档“网站与账号”节）。
2026-11-30 的代码中，Agent 浏览器目标由三条路径分别推断：

1. 资源上下文 `buildAgentResourceContext` 取工作台可见 Tab（含草稿）写给模型；
2. 浏览器工具 `resolveTargetTab` 取“可用”Tab，排除草稿和已登记账号，找不到时回退到
   `BrowserManager.getViewIdForWorkspace` 中按 Map 插入顺序的第一个同项目 Tab；
3. 导航动作在只有草稿时新开普通 Tab。

结果：模型被告知的页面与实际读写的页面可能不同；Agent 可能操作用户已遗忘的旧 Tab；用户手动
登录的页面只能截图读取，点击输入被拒并要求“保存账号”；导航动作丢失登录态。用户看不到 Agent
会操作哪一页。“草稿不交给 Agent”只写在代码注释里，没有 ADR。

ADR 0016 要求 Agent 使用显式账号，禁止“根据当前 Tab、URL、Cookie、Profile 名称或最近使用
记录猜测”。该约束针对 Agent 自行推断，但现实现把“用户在发送前可见地指定这一页”也一并拒绝。

## 决策

### 1. 每个对话只有一个“关联页面”

- 关联页面即该对话 Mounted Resource 中的 `browser` 资源（`ref.tabId + ref.workspaceKey`），
  不新增 Store。每个对话最多一个；挂载新页面即替换。
- 对话没有关联页面且工作台激活的是本项目 Browser Tab 时，renderer 显示“将关联”；用户发送该条
  消息时挂载。发送前可见、可移除，因此视为用户指定，不属于 ADR 0016 所禁止的猜测。
- 用户切换到其他 Browser Tab 不改变关联页面，只提示“改为此页”。运行中的 BrowserTask 永远
  不换页（沿用架构文档对 BrowserTask 的约束）。
- 草稿 Tab 进入 `@` 挂载候选。

### 2. 主进程单一解析

新增 `resolveAgentBrowserTarget(conversationId, context, actionType)`，资源上下文、读取工具、
写入工具和导航工具全部使用其结果：

1. 该对话活动 BrowserTask 绑定的 `tabId`；
2. 对话关联页面（含跨项目校验）；
3. 仅导航类动作：新开普通环境 Tab，并把它回写为关联页面；
4. 其他动作：返回“没有关联页面”，不再回退到任意同项目 Tab。

`getViewIdForWorkspace` 的“首个同项目 Tab”回退不得再用于 Agent 目标选择。资源上下文的
`activeBrowser` 只描述解析结果，并带 `permission`；用户正在查看的其他 Tab 只以 note 形式提示。

### 3. 读写按环境区分，用户登录环境写入需按轮授权

| 环境 | 读取 | 写入 |
|---|---|---|
| 普通环境（无草稿、无账号） | 直接 | 直接 |
| 草稿（用户未保存的登录环境） | 直接 | 本 Run 首次写入前请求页面授权 |
| 已登记账号 | 直接 | 本 Run 首次写入前请求页面授权；同意后按 ADR 0016 账号执行链绑定 `accountId` |

- 读取动作沿用现有 `DRAFT_PROFILE_OBSERVATION_ACTIONS` 清单。
- 页面授权是**任务授权**，由 BrowserTask 承载：用户同意后，为当前 `agentRunId` 创建或更新
  BrowserTask，`correlation` 冻结 `tabId`、`profileId`、站点（registrable domain）、
  `accountId`（账号环境时由主进程从 Tab 绑定读出，不由模型提供）。
- 授权失效条件：Run 结束、Tab 关闭、关联页面被替换、主框架跳到其他站点。失效后下一次写入
  重新请求。
- 页面授权与 `PermissionManager` 通用工具确认分离；通用确认不得扩大页面授权，页面授权也不得
  绕过 Browser 动作守卫。付款、验证码、2FA、协议、删除、范围扩大和未知动作仍按 ADR 0016 暂停
  转人工。
- 用户拒绝时工具返回明确拒绝；Agent 可继续使用只读能力。

### 4. 状态所有者

| 事实 | 所有者 |
|---|---|
| 对话关联哪一页 | Mounted Resource（现有） |
| Tab 环境类型 | `BrowserManager` + `WebResourceService`（现有） |
| 本 Run 页面授权 | `BrowserTaskRuntime`（现有 BrowserTask，扩展 correlation） |
| 敏感动作暂停 | Browser 动作守卫（现有） |
| 目标解析 | `resolveAgentBrowserTarget`（无状态函数） |

## 不变量

1. Agent 读取、写入和上下文中描述的页面必须是同一个解析结果。
2. 不存在“任意同项目 Tab”回退；无目标即明确失败。
3. 模型不能指定或改写 `accountId`、`profileId`；账号环境的身份只来自主进程 Tab 绑定。
4. 页面授权最长存活一个 Run，不持久化，不跨站，不跨 Tab，不跨对话。
5. 页面授权不改变敏感动作守卫和人工接管规则。
6. `WebResourceService` 不可用、无法判定环境类型时按“用户登录环境”处理（fail-closed）。
7. 跨项目 Tab 一律拒绝（沿用现有校验）。
8. Agent 模块故障不影响用户手动浏览、保存账号和其他本地能力。

## 备选方案

- **维持草稿只读、要求保存账号**：拒绝。把“请 Agent 帮忙点一下”变成账号登记仪式，用户主线
  任务被打断；真正的风险边界本就由动作守卫承担。
- **默认跟随工作台激活 Tab**：拒绝。用户看一眼别的页面就会让运行目标漂移，与 BrowserTask
  固定 Tab 的约束冲突。
- **每个写动作都确认**：拒绝。普通填写和导航无法连续执行（ADR 0016 已否决逐项弹窗）。
- **本对话持续授权**：暂不采用。跨轮残留授权使用户难以判断何时 Agent 能动自己的登录页面。
- **全局“允许 Agent 使用我的登录”开关**：拒绝，理由同 ADR 0016。

## 风险与影响

- 动作守卫成为用户登录环境写入的主要保护层；ADR 0016 记录其迁移尚未完成，可能仍把“提交”
  一律转人工，这会降低体验但不降低安全。
- registrable domain 判断需要公共后缀表；判断失败按“跨站”处理并重新请求授权。
- 关联页面改为显式后，依赖“自动落到某个 Tab”的旧提示词或流程（文章发布、图片检索）需核对：
  它们已通过显式 `browser` 资源或 BrowserTask 绑定，预计不受影响，需回归确认。

## 迁移计划

1. 切片 1（无新 UI）：引入 `resolveAgentBrowserTarget`，资源上下文与工具共用；移除随机回退；
   关联页面关闭时明确失败。
2. 切片 2：资源行“将关联 / 环境 / 权限”标签、Tab 关联标记、草稿进入 `@` 候选、页面授权卡与
   BrowserTask 授权 correlation。
3. 切片 3：账号环境页面授权接入 ADR 0016 账号执行链。

## 回收或复审条件

- 真实使用中按轮授权打断过多，需要“本对话持续授权”；
- 动作守卫在真实站点无法可靠识别敏感动作；
- 需要一个对话同时操作多个页面。

## 验证

- 单测：解析优先级、无回退、跨项目拒绝、授权失效条件（Run 结束 / Tab 关闭 / 替换 / 跨站）、
  模型无法注入 `accountId`。
- 真实 Electron 真人验收（`docs/design/agent-current-page-2026-11-30/product-logic.md` 第 1 节
  步骤 1～9）：手动登录的页面在一次授权后被同一 Tab 操作；不新开 Tab；切 Tab 不漂移；关闭后
  不误操作旧 Tab；账号页面身份不串。
- 受影响 smoke 与 `pnpm verify` 通过后，才可声明对应切片完成。
