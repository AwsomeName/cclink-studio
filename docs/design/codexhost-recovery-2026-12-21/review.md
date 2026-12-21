# 主机重启时，Studio 已经能恢复什么

以下是对工作区源码的静态核对，供 [产品方案](README.md) 评审。没有连接或重启真实设备。

| 用户遇到的情况 | 现有行为和缺口 | 设计要求 |
| --- | --- | --- |
| 会话面板已恢复，设置页仍显示离线 | [主机页](../../../src/renderer/src/components/settings/compute-slots/CodexHostHostsPanel.tsx) 读额度板，按节点手动刷新。[项目选择器](../../../src/renderer/src/features/codexhost-workspace/use-codexhost-machine-probes.ts) 另调 listProjects。[文件状态](../../../src/main/codexhost/codexhost-remote-provider.ts) 可以来自缓存的 manifest。三者都不能单独证明当前会话可操作。 | 复用主进程按机器维护的连接状态。入口只补查要用的能力。额度、文件、会话各自保留检查结果。 |
| 网络抖动，页面突出「更新连接」 | [主机卡](../../../src/renderer/src/components/settings/compute-slots/CodexHostHostsPanel.tsx) 对 unreachable 和 auth-failed 都突出更新。[会话面板](../../../src/renderer/src/features/codexhost-workspace/CodexHostAgentPanel.tsx) 离线提示只读，认证失败跳到整个设置页。 | 优先原址重连，显示上次成功与下一步。定向打开这台机器，保留返回位置。 |
| 主机断开半分钟再上线 | [会话同步](../../../src/renderer/src/features/codexhost-workspace/codexhost-session-store.ts) 按已打开工作空间去重 watch，离线暂停队列。[会话服务](../../../src/main/codexhost/codexhost-session-service.ts) 由 runLink 处理连接，失败后等待 1、2、4、8、最多 10 秒，首次进入重连后 15 秒标离线，仍继续重试。认证失败停试。 | 复用已有重试和停止条件。主机在列表里但没有打开项目时，说明是否还会检查。不要再开一套全局轮询。 |
| 主机换了进程，旧轮次没有结束事件 | handleEvent 处理 hello、reset 和 epoch，重新拉取快照。会话服务会比对已知活动轮次的 epoch，记录 host-restart。切换会话、重启 Studio 后可能缺少旧证据。 | 区分连接恢复、工作空间可用和上一轮结果。时长不能证明重启，reset 也不代表所有轮次中断。沿用远端结果，未知时保留待核实。 |
| 重新联网后文件树仍空 | [工作空间激活](../../../src/renderer/src/features/workspace-open/workspace-open-controller.ts) 允许打开离线记录。Provider 在重新读取 manifest 发现 epoch 改变时清缓存，遇到 gateway/lookup-not-found 会重新取一次文件作用域。 | 对当前项目主动核对目录与文件能力，先恢复可用部分。原路径缺失时保留旧关联，让用户选择其他项目。 |
| 重启后地址变化或原地址指向别的机器 | [连接适配器](../../../src/main/codexhost/codexhost-slot-adapter.ts) 的 updateConnection 对已有 remoteNodeId 做一致性检查，旧记录无标识则限制同地址。但 probeNode 发现非空标识不同也会调用 setRemoteNodeId。[连接库](../../../src/main/codexhost/codexhost-connection-store.ts) 会写回。两条路径对“同一台”的判断不一致。 | **自动恢复前必须统一身份核对**。检查只允许按规则补全缺失标识，已有标识冲突禁止覆盖。旧检查迟到也不能替换新配置。另存为新主机必须重新测试，不能继承原会话或授权。 |
| 更新链接后还要重开项目吗 | [主进程装配](../../../src/main/runtime/core-services.ts) 已在连接变更时调用 Provider.reset 和 SessionService.credentialsChanged，重建正在使用的连接。 | 身份相同就原位更新。保留 Studio 本地机器 ID、备注和规范路径。更新成功后继续核对原项目与会话，避免把保存成功当成恢复完成。 |

## 约束

遵守 [架构宪法](../../architecture.md#架构宪法)、[ADR 0045](../../decisions/0045-codexhost-remote-workspace.md)、[0058](../../decisions/0058-codexhost-remote-threads-as-session-list.md)、[0069](../../decisions/0069-codexhost-turn-steer.md) 和 [现有双入口流程](../remote-devices-2026-12-21/README.md)。保留 [HostCard](../../../src/renderer/src/components/settings/HostCard.tsx) 共用操作，CCLink 继续使用自己的状态和授权。恢复不新增远端命令、远程终端、后台常驻服务或凭据存储。
