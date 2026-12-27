# ADR 0098：纠偏系统钥匙串边界——不得强绑定登录与凭证，允许可选可降级的系统网页认证

- 状态：accepted（2026-12-27 用户确认；`AGENTS.md` 已同步更新，具体网页认证接入与门禁白名单待选定方案后实施）
- 日期：2026-12-27
- 负责人：CCLink Studio Maintainers
- 修订：ADR 0003、ADR 0011、ADR 0050 及 `AGENTS.md` 中关于 `NO_SYSTEM_KEYCHAIN` “一刀切禁止所有系统钥匙串相关 API”的表述范围
- 不修订：ADR 0003 关于 Studio 自身第三方凭证继续使用 `userData` 本地文件与 `CredentialService` 的决定；ADR 0011 的正式发版签名与公证边界；ADR 0050 的本机 Agent 自有登录与内置 Claude 凭证沙箱

## 问题

`NO_SYSTEM_KEYCHAIN` 最初源于一个明确的产品诉求：Studio 的本地工作台、自身登录与第三方凭证保存**不得强绑定或依赖系统钥匙串**，避免 macOS 启动即弹钥匙串授权窗、钥匙串不可用时阻塞设置和凭证保存。

但在后续演进中，该约束被泛化为源码级的一刀切关键字禁令（`scripts/verify-credential-boundary.mjs` 在 `src/` 中全文正则禁止 `Keychain|keychain|safeStorage|keytar`），带来两个副作用：

1. 规则边界屡次过宽：此前已不得不通过 ADR 0011 豁免发版 runner 签名、通过 ADR 0050 豁免本机 Agent CLI 自有登录。
2. 阻碍内嵌浏览器接入可选的系统级标准认证能力：例如内嵌浏览器访问 GitHub 等站点时，Electron 43 默认不启用平台认证器，导致页面提示 `partial passkey support`；而要按需启用 Electron `app.configureWebAuthn({ touchID })`（或未来接入系统浏览器级 Passkey 框架），仅因涉及系统认证接口/配置字段就会被现有静态门禁拦下。

需要把规则纠偏回原始意图：**禁止“强绑定/依赖系统钥匙串存 Studio 自身登录与凭证”，而不是禁止所有按需、可选、可降级的操作系统标准认证能力。**

## 决策

### 1. 保留的硬约束（Studio 自身凭证与登录）

以下边界保持不变：

- Studio 启动、本地工作台、CCLink 账号 Session、模型 API Key、GitHub Token、数据源、SSH 密码及扩展密钥，**一律不得强绑定或依赖系统钥匙串**，继续由主进程 `CredentialService` 与 `userData` 下权限收紧的本地文件持有。
- 继续禁止在应用生产代码中引入 Electron `safeStorage`、`keytar`，禁止调用 `/usr/bin/security` 或直接读取、导出、迁移用户历史钥匙串密文。
- Studio 不得读取、缓存、展示或通过 IPC/Agent 外传操作系统钥匙串中的明文密码或其他应用凭证。

### 2. 允许的受控例外（可选、按需、可降级的系统标准认证）

允许 Studio 在明确隔离的受控模块中，为**用户主动触发的网页标准认证**（如内嵌浏览器的 WebAuthn / Passkey）按需接入操作系统标准认证能力（如 Electron `app.configureWebAuthn` 或后续另案评审的原生认证框架），但必须同时满足以下前提：

1. **绝不阻断启动与主流程**：在本地开发构建（`pnpm dev`）、ad-hoc 打包、缺少对应 macOS entitlement、无 Secure Enclave/Touch ID、或用户拒绝/取消认证时，必须静默降级，不得阻断应用启动、本地工作台或网页的其他登录方式（如密码、TOTP、OAuth）。
2. **启动零弹窗，仅由用户显式交互触发**：不得在应用启动或后台任务中主动触达系统钥匙串或弹出系统认证框；仅当用户在内嵌网页中显式触发 WebAuthn/Passkey 认证流程时才进入系统认证。
3. **凭证由操作系统托管，Studio 不接触秘密材料**：私钥生成、存储与生物识别校验完全交由操作系统完成，Studio 主进程只参与协议配置与必要的账号选择 UI（如 Electron `select-webauthn-account`）。
4. **严格遵守人工接管边界**：Agent、MCP 工具与后台自动化不得绕过用户交互静默触发或读取系统认证结果，与 ADR 0016 的登录验证人工接管规则保持一致。
5. **如实区分两种系统 Passkey 能力，不得混淆或虚报**：
   - **路径 A（Electron 本机 Touch ID，`app.configureWebAuthn({ touchID })`）**：依赖 `keychain-access-groups` entitlement，凭证仅绑定本机 Secure Enclave 与当前 App，**不通过 iCloud Keychain 同步**，也无法读取用户在 Safari / Chrome / 苹果「密码」App 中已有的网站 Passkey；用户在 Studio 内需为站点单独注册一把本机 Passkey。
   - **路径 B（系统浏览器级 iCloud Keychain Passkey）**：读取用户苹果「密码」/ iCloud 钥匙串中跨浏览器已有的网站 Passkey，需要 Apple Developer Account Holder 向苹果申请受控特权 `com.apple.developer.web-browser.public-key-credential` 并完成原生认证桥接，且仅对官方签名发行版有效。具体采用路径 A 或路径 B 须另行确认范围与原型后再实施。

### 3. 工程门禁的纠偏方式（随具体能力方案实施）

- `scripts/verify-credential-boundary.mjs` 在接入具体网页认证适配模块时，从“全文禁止 `keychain` 单词”改为**精确守卫**：
  - 全仓继续硬禁 `safeStorage`、`keytar`、已退役旧凭证 Store 以及 `/usr/bin/security` 调用；
  - 仅允许白名单内的受控适配模块（例如内嵌浏览器 WebAuthn 配置模块）出现批准的系统认证配置字段，并在测试中验证未授权路径仍会被拒绝。
- 在具体 Passkey 实现方案获确认前，现有门禁脚本、entitlements 与应用运行时代码保持不变。

## 不变量

- 禁用或缺少系统认证能力时，Studio 全部本地能力、设置保存、凭证管理和内嵌浏览器常规登录必须完整可用。
- Studio 自身登录与 `CredentialService` 管理的凭证永不写入或依赖系统钥匙串。
- 未经用户交互的后台进程、Agent 与第三方页面脚本永不获得静默访问系统认证的能力。
- 开源本地编译与 `pnpm dev` 不得要求拥有官方 Apple Team ID 或受控特权 entitlement 才能运行。

## 备选方案

### 维持现有一刀切的 `NO_SYSTEM_KEYCHAIN` 禁令

优点是规则简单、静态检查零例外。缺点是把“不得强绑定系统登录/凭证”过度扩大，导致内嵌浏览器连按需、可降级的标准 WebAuthn/Touch ID 能力也无法评估接入。

### 直接放开 Studio 使用 `safeStorage` / 系统钥匙串存自身凭证

拒绝。这会重新引入启动弹钥匙串授权、钥匙串异常阻塞设置保存和历史密文迁移失败等问题，违背 ADR 0003 已经验证的本地凭证边界。

## 风险与影响

- **边界回流风险**：如果门禁放松过宽，后续改动可能误把 Studio 自身凭证重新写进钥匙串。应对：保留 `safeStorage`/`keytar`/`security` 的全局禁令，仅对明确登记的受控 WebAuthn 适配模块开白名单。
- **签名与开发态差异**：macOS `keychain-access-groups` 与浏览器特权 entitlement 均绑定签名身份，开发态和正式签发包行为不一致。应对：必须实现运行时探测与降级，并在正式签名包上单独做真机验收，不得用开发态或 mock 替代验收结论。
- **用户预期偏差**：若仅启用路径 A（Electron 本机 Touch ID），用户可能误以为能直接读取苹果「密码」App 里已有的 Passkey。应对：产品文案与文档明确说明本机绑定与 iCloud 同步的差异。

## 迁移计划

1. （已完成，2026-12-27）用户确认本 ADR，状态更新为 `accepted`。
2. （已完成，2026-12-27）同步修订 `AGENTS.md` 中 `NO_SYSTEM_KEYCHAIN` 章节表述，明确区分“Studio 自身凭证/登录不得依赖系统钥匙串”与“可选、可降级的系统标准网页认证”。
3. （待后续确认）当具体 Passkey 方案（路径 A 或路径 B）获确认后，再按白名单方式调整 `scripts/verify-credential-boundary.mjs`、macOS entitlements 与对应运行时实现。

## 回收或复审条件

出现以下任一情况时必须复审本 ADR：

- 接入的系统认证在任意场景下导致应用启动弹出系统钥匙串密码框或阻断启动；
- 需要扩展到 WebAuthn/Passkey 之外的其他系统钥匙串能力；
- 决定申请并接入苹果受控特权 `com.apple.developer.web-browser.public-key-credential`。

## 验证

- 本阶段（`proposed`）：仅新增本 ADR 并更新 `docs/decisions/README.md` 索引，运行 `pnpm verify:credential-boundary` 确认现有门禁未被破坏。
- 后续实施阶段（`accepted` 后）：
  - 边界脚本单测覆盖：全仓仍拦截 `safeStorage`、`keytar` 及非白名单模块的钥匙串调用；
  - 降级验证：`pnpm dev` 和无 entitlement 的本地包启动无弹窗、无报错，内嵌浏览器常规登录不受影响；
  - 正式签名真机验收：在签名包上完成目标站点 WebAuthn/Passkey 流程与取消/降级路径验证。
