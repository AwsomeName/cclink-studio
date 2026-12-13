# ADR 0051：新安装默认使用 Studio 管理版本 Claude Code

- 状态：accepted（2026-12-11，用户确认）。已实现，待真人验收。
- 修订：`src/shared/settings-constants.ts` 中“法务/再分发门禁完成前，新旧安装都保持系统运行时默认值”的约束（用户取消）。
- 补充、不推翻：ADR 0007“不在启动时静默改写既有 `system` 和 `custom` 选择”。
- 不涉及：ADR 0050 的“本机 Claude（我的登录）”通道，它不读这组运行时设置。

## 背景

2026-12-11，一台 v0.2.72 的 Mac 上，Studio Key 通道的 Claude Code 运行时被保存为
`custom = /opt/homebrew/bin/claude`（来自缺少 `claudeRuntimeSource` 字段的旧设置迁移），之后该文件被删除。
每次发消息时主进程都抛出 `自定义 Claude Code 路径不可用: ENOENT ...`，界面只显示“发送失败”，
用户不知道去哪里改。

用户确认：Studio 管理版本（固定 `MANAGED_CLAUDE_RUNTIME_VERSION`，经组件管理“安装并启用”）应作为默认，
而不是依赖本机某个路径上恰好存在的 claude。

## 决定

1. **新安装默认 managed。** `DEFAULT_SETTINGS.claudeRuntimeSource = 'managed'`，
   `claudeManagedVersion = MANAGED_CLAUDE_RUNTIME_VERSION`。只有不存在 `settings.json` 的安装使用这个默认值。
2. **已有安装不改写。** 已保存的 `system`、`custom`、`managed` 原样保留；旧文件缺少来源字段时仍按原规则
   迁移（有路径为 `custom`，否则为 `system`），不套用新默认。
3. **不自动下载。** 默认 managed 但尚未安装时，Studio Key 通道报
   `MANAGED_RUNTIME_MISSING`，提示到“设置 → 组件管理”点击“安装并启用”。首次启动的组件引导页不变。
4. **恢复默认不再被运行时卡住。** “恢复全部默认”和运行时字段的单项“恢复默认”都回到 managed 默认；
   探测失败时设置照常保存，运行时不提交，`ClaudeRuntimeManager.markUnavailable` 撤下旧的 active
   并记录失败原因，后端拿到可操作的错误。运行时三个字段作为整体恢复，不留下旧路径。
   用户主动选择来源时仍是“先探测、通过才保存”。
5. **失效时给出启用入口。** 运行时错误码从 `ClaudeRuntimeManager` 经 `AgentBridge` 和后端配置带到
   `LocalClaudeCodeBackend`；Studio Key 通道抛出带错误码的 `ClaudeRuntimeUnavailableError`，
   `agent:sendMessage` 返回 `runtimeErrorCode`。renderer 只根据错误码（`claudeRuntimeFailureOffersManaged`）
   在“发送失败”系统消息下显示“启用 Studio 管理版本”按钮，按钮只打开“设置 → 组件管理”；实际安装和启用
   仍由现有 `activateInstalledManagedClaude` 完成，renderer 不持有运行时状态。缺 Key、会话不兼容、
   切换等待不显示该按钮；本机 Claude（我的登录）通道不带错误码，也不显示。

## 后果

- 新用户首条消息前必须先安装管理版本（约 240MB）或在设置里改选系统安装；报错和按钮会直接指过去。
- 老用户的失效路径不会被自动修好，需要点一次按钮完成“安装并启用”。这是遵守 ADR 0007 的代价。
- ADR 0007 的 Anthropic 授权/再分发书面结论仍未归档；本决定只改默认选项，不改变“由用户点击从 npm 安装”的分发方式。

## 验证

- 单测：新安装默认 managed；旧文件缺字段仍迁移为 custom/system；未安装时为 `MANAGED_RUNTIME_MISSING`；
  `markUnavailable` 撤下 active；后端抛出带错误码的错误；错误码白名单。
- 真人验收（待做）：空白 `userData` 启动，未安装时发消息看到“启用 Studio 管理版本”按钮，点击进入组件管理，
  安装并启用后发消息成功；把运行时设为失效的自定义路径后，同样出现按钮。
