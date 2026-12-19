# Studio 服务商与密钥 · 开发版验证记录

2026-12-19 · Apple 芯片 Mac · [产品逻辑](README.md) · [后台设计](backend.md)

## 已有 DeepSeek 账户怎么用

1. 打开本地项目，从输入框的[运行环境菜单](actual-menu.png)进入「本机 OpenCode」，或者打开设置 → Agent 与模型。未安装、未填 Key 也能看到入口。
2. 在[设置页](actual-settings.png)点「管理密钥」，选择 DeepSeek。核对主账户、搜索专用账户和现有用途，给需要的 Agent 点「关联使用」。不勾选新会话默认时，原有默认值保持不变。
3. 从相应用途点「设置」，各自选择模型。在本机 OpenCode 页可一键安装或更新。点「新建会话」，发送时核对账户、提供方和费用。新连接可以另开会话，交接说明只填写到新草稿。
4. 搜索单独管理。改用另一把密钥后重新验证，验证会执行一次搜索和一次网页读取，可能收费。解除 Agent 的关联不会清除搜索计数。
5. 检查重启后仍能看到原会话。替换密钥前先看涉及哪些功能，替换失败时保留旧值。成功轮换后，历史保留，旧授权不能使用新密钥。

![真实 Electron 窗口，隔离测试账户](actual-shared.png)

## 实现与验证

本轮定向回归覆盖 16 个测试文件，共 279 项通过。主进程与渲染进程改动做过定向 TypeScript 检查。Electron 验收使用隔离开发构建，未发布正式安装包。

- 本机凭证文件仍使用 v1 格式。旧地址与官方预设完全匹配时，按原用途识别 Claude、独立搜索和 OpenCode 项目密钥。读取不会写盘或查询服务商。首次修改时在既有凭证存储中原子写入命名记录。每把 Key 只存一份，关联记录保存用途、模型、默认值和版本。自定义地址和本机登录不参与复用。旧版本应用不认识新绑定，未验证降级兼容。
- 实际 Electron 操作从旧版 DeepSeek 配置启动，验证两个用途增加到三个，检查明文出现次数、搜索保持停用。随后添加 OpenAI 项目测试 Key，错误替换被拒绝。使用签名版 OpenCode 2.6.4，首发确认一次，严格权限下先拒绝写文件再允许，核对磁盘内容。重启后重新确认并恢复原生历史。在审批中停止，确认磁盘不变，运行记录为 cancelled。
- 真实 CLI 冷启动可能先报告内置免费模型。发送前重新核对同一 ACP 会话中的提供方、模型和推理选项，匹配失败就停止。两份官方 ZIP 实测覆盖 2.6.3 安装、损坏包拒绝、2.6.4 更新和原生会话恢复。
- 真实 OpenCode 分别运行 DeepSeek 和 Go 请求，核对工具范围、模型、回包和用量。Go 先核对订阅窗口，无法确认时停止。内置 Claude Code 2.1.211 通过 SDK 和本地转发使用旧版 DeepSeek 凭证，核对 Messages 请求。CLI 只收到临时本机令牌。
- 上游模型、密钥校验与订阅响应使用隔离测试数据。未用个人 Key、真实订阅或付费额度。真实模型权限、Go 的 Use balance 策略、账单归属和不同账户的可用模型仍需对应账户验收。正式使用前请在首发确认框核对提供方。Studio 仍按现有规则把凭证明文存于本机，不随项目同步。

## 复验入口

- [桌面脚本](../../../scripts/opencode-smoke.mjs) 使用 STUDIO_OPENCODE_FIXTURES 指向包含两个 ZIP 的目录，STUDIO_OPENCODE_APP 可指向隔离构建，STUDIO_OPENCODE_SCREENSHOTS 可选。
- [安装与升级](../../../src/main/runtime-components/opencode-manager.test.ts) 使用相同 ZIP 目录。[真实 ACP 测试](../../../src/main/runtime-components/opencode-providers.test.ts) 使用 STUDIO_OPENCODE_BINARY 指向 2.6.4 的可执行文件，执行前核对签名和散列。
- [密钥兼容与 Claude 测试](../../../src/main/credentials/model-connections.test.ts) 默认使用临时凭证文件。STUDIO_BUNDLED_CLAUDE_SMOKE=1 时还会核对项目已准备的内置运行时并启动真实 SDK。
