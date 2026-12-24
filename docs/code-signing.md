# CCLink Studio Mac 签名与公证指南

> 状态：本地构建使用 ad-hoc 签封；唯一正式 Studio Release 由本仓库受保护的 GitHub
> Environment 完成签名和公证。应用运行时与 CI 发布凭证边界见 ADR 0011。

## 结论

`cclink-studio` 仓库不内置 Developer ID、notarization 密钥或生产更新源。
普通本地构建用于开发测试；正式包由本仓库 `.github/workflows/release-oss.yml`
从不可变 Tag 构建，使用 `studio-release` Environment Secrets 完成签名和公证，
并在全部自动门禁通过后创建本仓库公开稳定 Release。
维护者的完整发布步骤和失败恢复见 `docs/ops/oss-release-runbook.md`。

## 背景

CCLink Studio 通过 DMG 分发时，如果要让普通用户无警告打开，需要：

1. Developer ID Application 证书签名。
2. Apple notarization。
3. 正确的 entitlements 和 hardened runtime 配置。

这些材料包含发布身份和权限，只能存在于受保护的 GitHub Environment Secrets，
不得进入源码、默认配置、安装包或日志。

## Studio 本地构建

```bash
pnpm package:local
```

Studio 本地包使用 `identity: '-'` 做 ad-hoc 签封，便于 macOS 接受应用包内的嵌套可执行文件。它不是 Developer ID 签名，也没有经过 Apple 公证。首次打开仍可能需要右键打开，或清除 quarantine：

```bash
xattr -cr /Applications/CCLink\\ Studio\\ 开源版.app
```

## Studio Release

本仓库只维护中性的发布流程：

- `.github/workflows/release-oss.yml`。
- Developer ID Application 签名和 P12 导入校验。
- Apple API Key 公证与 staple。
- 构建前生成源码指纹，并从签名 App 内重新读取验证当前 Tag 与产物一致。
- entitlements。
- GitHub 公开稳定 Release 资产上传。

证书、P12 密码、Apple API Key 和其他敏感值只存在于 `studio-release`
Environment Secrets。不要把它们、生产 feed URL 或长期 GitHub Token 写回
`cclink-studio` 默认路径。

迁移期 `cclink-dev` 不拥有第二套桌面正式发布状态，也不得触发或覆盖本仓库 Release。

`NO_SYSTEM_KEYCHAIN` 禁止的是 Studio 运行时访问用户钥匙串，不禁止隔离的 CI runner 使用
临时钥匙串完成签名。临时钥匙串和凭证必须在任务结束时销毁。

受保护的打包任务只导入一次 P12。证书密码只用于导入，临时钥匙串用独立生成的随机密码解锁和设置签名权限。
electron-builder 通过 `CSC_KEYCHAIN` 使用预检过的身份，DMG 也从同一钥匙串精确匹配配置的 Developer ID。
公证完成或任一步失败后都执行清理，删除临时钥匙串、P12 和公证密钥。

## 拷问

签名问题看起来只是打包配置，但本质是发布权限边界。源码可审计的 workflow
可以描述流程，敏感凭证不能进入仓库；迁移期遗留流程不能共享、触发或覆盖 Studio 的发布状态。
