# 运行组件与能力插件边界

## 第一部分：现行受管固定 Runtime 组件

组件安装与模型调用分开。内置 Claude 可先安装，缺 Studio API Key 时不能发起模型请求。[旧打包实验](../ops/bundled-claude-runtime-m0.md)没有给出再分发授权。Android Helper 的制品准备与宿主激活分开，不能据下载成功推断已接入。

内置 Claude 的可执行引擎与 [SDK Worker](../decisions/0093-isolated-managed-claude-sdk-worker.md)分开按需安装，校验固定版本和摘要，在隔离进程中使用受管 SDK。OCCT WASM、scrcpy server 和 [ADB](../decisions/0044-adb-platform-tools-one-click.md)按各自目录和平台要求核对。组件损坏或缺失时只降级对应能力，覆盖安装后重新核验再复用。独立的 chatcc-agent 按 [ADR 0059](../decisions/0059-cclink-agent-managed-download-follow-latest.md) 处理，不能将其更新策略套给其他组件。

[受管 Claude 引擎](../../src/main/runtime-components/runtime-component-manager.ts#L547-L602)同版本替换失败时恢复原目录。进程在替换中断后再次检查，优先保留核验有效的目标，目标无效时只从验证通过的备份恢复。坏备份不得激活。这项保护不代表跨版本更新和回滚已开放。

## 第二部分：已暂停的通用能力插件扩展

远程版本目录、通用插件宿主、内容包及通用双版本回滚仍暂停。受管下载不开放任意 npm 安装、生命周期脚本或任意代码执行。重启须先证明独立发布需求和两个真实版本的兼容性，通过 ADR 明确隔离、权限、回滚和卸载，再单独验证。完整 App 更新仍由 UpdateService 管理。

## 安装和故障核对

1. 打开[组件管理](component-management-settings.md)，核对本机架构、选择来源与探测状态。受管目录与用户自行安装的 CLI 分开，修复或卸载不能删除外部安装。
2. 检查[组件目录](../../src/main/runtime-components)中的版本、大小、来源、完整性和适用的签名要求。下载失败或摘要不符时停止激活，不使用未验证的缓存。更新应用后重新探测已有组件。
3. 分别验证未安装、离线、下载中断、损坏、修复和移除。用依赖方实际打开模型、设备或会话，核对退出释放与重启复用。安装成功只代表组件准备就绪。
4. 原生依赖和 SDK 能力按[受管资源决策](../decisions/0008-managed-runtime-resources.md)及后续专项 ADR 处理。普通 MCP 工具、现有 Provider 和 Adapter 不获得任意插件加载权。
