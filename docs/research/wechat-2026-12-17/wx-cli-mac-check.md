# wx-cli-again 0.6.4 在本机的启动与首连评估

2026-12-18 · [前次首次连接调查](./mac-first-run.md)

**本机能启动 CLI，个人微信未连接。当前版本不适合直接内置。** 用户要验收的是只装 Studio，保留原版微信、SIP 和既有账号保护，只需一次常规授权即可看到从未聊过的好友、群成员、历史及实时消息。当前公开版本没有提供符合这一要求的首次授权入口。即使单独解决签名问题，首连仍依赖高权限访问微信进程。

## 本机实测

| 检查对象 | 结果 |
|---|---|
| 系统 | macOS 26.5.1，25F80，arm64。测试前后 SIP 均为 enabled |
| 微信 | 4.2.0，构建 270390，Hardened Runtime 开启。系统环境严格签名检查通过，Gatekeeper 接受，来源为 Notarized Developer ID，腾讯团队 5A4RE8SF68 |
| 微信完整性 | 测试前后主程序 CDHash 均为 `f40827a29051ef20bedab53c03b86663cc24d34e`。未写入微信目录 |
| [上游发布文件](https://github.com/jackwener/wx-cli-again/releases/tag/v0.6.4) | wx-macos-arm64，GitHub 元数据 9,122,352 字节，实测 SHA-256 与发布元数据一致，值为 `d070d9ab98957c4553d077d107f8b4b7ab4ca22d555737787791adc213134598` |
| 加载条件 | Mach-O arm64，最低系统 11.0，直接链接 CoreFoundation、libiconv、libSystem。此结果只覆盖可执行文件加载，未验证完整工作流依赖 |
| wx 签名 | 签名一致性检查通过，adhoc、linker-signed，无 Team ID。独立文件的 Gatekeeper 执行评估为 rejected，退出码 3 |
| 隔离对照 | 系统 true 返回 0，cat 读取隔离范围外的系统文件被拒绝。使用空环境和不存在的 HOME，禁止访问用户及应用目录、网络、写文件和派生子进程 |
| 真实运行 | 只执行版本与顶层帮助，退出码均为 0，版本输出 `wx 0.6.4`。帮助列出会话、历史、联系人、群成员、增量查询和监听。没有执行数据命令 |
| 清理 | 临时文件和目录已删除，复核目录不存在。未安装工具、变更系统设置、修改 Studio 或读写微信账号数据 |

## 为什么不继续到主号

1. [固定版本说明](https://github.com/jackwener/wx-cli-again/blob/v0.6.4/README.md)称可以保留 SIP 和原版客户端。针对本机这种启用 Hardened Runtime 的微信，文档仍要求本地终端和管理员权限。核对了[该版本命令定义](https://github.com/jackwener/wx-cli-again/blob/v0.6.4/src/cli/mod.rs)，未发现扫码或常规用户授权路径。进程访问涉及微信数据库密钥，未执行。
2. [Studio 打包配置](../../../electron-builder.yml)已有随包分发原生程序的机制。上游文件在终端能启动和通过 [Apple 分发信任检查](https://support.apple.com/zh-cn/102445)是两项独立结果。本次未验证打入 Studio 后的签名、公证及首次运行体验。
3. 没有针对这个版本与本机微信组合的证据证明账号风险不增加。[微信安全中心公告转载](https://xinwen.bjd.com.cn/content/s6b114699e4b0e42f8f03ae0e.html)涉及非正常自动化等行为，未对该版本只读场景给出结论。即使某次连通后账号无异常，也只能说明那次观察期内未见异常。

**重启评估的条件**　出现可核验的常规授权路径，保留原客户端和系统保护，无需高权限获取微信进程中的密钥，并有能覆盖该用途的账号授权依据。之后再执行[真实数据验收动作](./mac-first-run.md#先用真实用户动作区分能力)。
