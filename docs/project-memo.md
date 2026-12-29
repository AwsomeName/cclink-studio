# CCLink Studio 项目备忘录

> 本文件记录尚未进入正式方案的候选想法，以及已退出当前主线的暂缓事项；不是当前实现事实源。
> 最后更新：2026-12-27。

## 2026-12-27 · 底栏显示当前项目主机负载（评估备忘，暂缓）

状态：已完成 Codex 与 Claude Opus 5.6 联合只读评估，暂缓开发，以后再做。

**想法**　在底部状态栏当前项目主机胶囊（如 `🟢 🌐 副Mac-Pro`，`src/renderer/src/features/runtime-quota/RemoteHostBar.tsx`）中以低频刷新方式显示当前项目主机的系统负载，点击主机弹窗查看完整指标。

**可行性与暂缓原因**

| 项目主机类型          | 当前状态     | 说明                                                                                                                                                                                                        |
| --------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 本地项目 / 本机回环   | 可直接实现   | Node/Electron 本地接口已具备，低难度                                                                                                                                                                        |
| `studioPeer` 直连主机 | 本仓可控     | 两端均在 `cclink-studio` 内，可自行扩展                                                                                                                                                                     |
| CodexHost 远程主机    | **缺少接口** | 0.55.0 的 `codexhost host info` 只查本机、缺 CPU%/loadavg/内存压力且 `freeMemoryGiB` 用 `os.freemem()`；Studio 调用的 `/api/peer/v1/*` 与 `/api/ch/v1/rpc` 无主机负载接口，需上游新增轻量只读接口与能力声明 |
| CCLink 远程主机       | 缺少接口     | `RemoteProvider` / `RemoteStatus` 无负载字段，需同步扩展独立 Agent 协议                                                                                                                                     |

核心诉求集中在远程主机，而 CodexHost 远程需跨仓上游配合；单做本机版价值有限，故先记入备忘暂缓。

**关键技术约束（重启时勿踩坑）**

- **CPU% 采集**：须由采集端维护两次 `os.cpus()` tick 差值；远程应由服务端维护采样差值，避免多客户端互相干扰。
- **macOS 内存口径**：禁止用 `1 - os.freemem() / os.totalmem()` 或 `process.availableMemory()` 判紧张（macOS 文件缓存会导致两者严重虚低），应采用系统内存压力等级（如 `kern.memorystatus_vm_pressure_level` / `memory_pressure`）；可靠压力指标接入前不做红黄告警。
- **禁止旁路采集**：不通过后台隐藏 Terminal 执行 `top`/`vm_stat`、读 `/proc` 或后台定时 SSH 绕过协议缺口。
- **架构与刷新**：主进程新增唯一状态所有者 `HostLoadService`，按主机身份去重缓存，与额度刷新（`ComputeSlotService`）解耦；仅轮询当前项目主机（低频 15–60s），5s 超时 + 指数退避，窗口隐藏/最小化暂停，离线复用现有连接状态不单独重连，旧版按能力声明静默降级隐藏，远端失败绝不拿本机数据填补；抽取 `QuotaStatusItem.tsx` 中的本机回环判断为共用逻辑。
- **UI 边界与文案歧义**：主机胶囊旁的 `[🟢 🟢]` 是其他主机折叠点，勿复用圆点颜色表示负载；现有主机胶囊的「高」实指额度已用 ≥ 90%（`remote-hosts.ts`）但悬停写成“高载”，接入负载前应先改为“额度高”。完整详情（CPU、1m 负载/核数、内存压力、项目分区磁盘可用、采样时间）复用现有主机弹窗。

**以后重启时先决事项**

1. 确认目标远程主机通道（CodexHost vs `studioPeer`）；若需覆盖 CodexHost，先向上游确认新增轻量只读主机负载接口（如 `GET /api/peer/v1/host-load`）及能力声明（如 `capabilities.hostLoad`）。
2. 拍板底栏常驻样式：常驻显示 `CPU 32%`（Codex 建议，窄屏收起） vs 平时保持安静、仅持续高载时弹出 `CPU 92%` / `内存紧张` 并提供可选“常驻显示”开关（Opus 建议），以及窗口仅失焦时暂停还是降频到 60s。
3. 按产品交付纪律，开发前先由 agy 基于真实底栏截图出原型确认，再进入开发与本机/远程闭环验收。

## 2026-12-19 · 个人微信与商业客服渠道（调研备忘，未立项）

**目标**　在 Studio「我的公司 → 客户与售后」看见不同店铺的咨询和可用历史，自己回复或让 AI 接待，随时转人工。优先采用现成产品，排除会增加实质封号风险的接入方式。普通卖家、企业／ERP 商家、服务商三种身份都保留，实际资质待核实。

**选型结论**　未找到同时满足淘宝、闲鱼、Studio 统一收发和上述账号安全要求的现成产品。以下三款可分别试用或订购，均未用真实店铺验证。先区分在产品内接待和允许 Studio 读写会话。

1. **淘宝、天猫用 AI 店小蜜。** 在[千牛搜索「阿里店小蜜」](https://developer.alibaba.com/docs/doc.htm?articleId=121102&docType=1&treeId=759)配置常见问答。订购店小蜜不授予 Studio 收发权限。千牛面板可以辅助填入草稿，机器人接待需另核授权。商家自研面板曾列为关闭，优先核对已有服务商能否授权对接。
2. **闲鱼用闲管家。** [IM 客户端](https://goofish.pro/learn)在线时可按预设内容智能回复。[闲管家明确不提供聊天 API](https://s.apifox.cn/35842026-8755-4ac7-a61e-9b07fbcac599/doc-9547461)，不要为收发私信购买 ERP。闲鱼同城 IM 仅作专项资格线索。
3. **微信客服优先试腾讯云 Desk。** 支持 AI 接待、人工转接和[查询会话记录](https://cloud.tencent.com/document/product/269/117390)。[试用说明](https://cloud.tencent.com/document/product/269/96059)列明每应用两次、每次七天。[该授权方式会接管企业全部微信客服账号](https://cloud.tencent.com/document/product/269/117050)，先用隔离测试企业验证接管与恢复。个人微信好友、群聊和历史需单独解决，见[个人微信调研](research/wechat-2026-12-17/README.md)和[Mac 首连实测](research/wechat-2026-12-17/wx-cli-mac-check.md)。

**筛选与验收**　感尊、闪回虽宣称覆盖淘宝和闲鱼，涉及网页版自动操作或接管客户端，暂不选。下次先让候选服务商用获准测试店演示一条买家消息进入 Studio、原会话回复、买家端只收到一次、人工接手后 AI 停答。仅能复制草稿或查询订单的渠道保留人工发送。退款由本人在原平台确认。

[多渠道评估与 GitHub 核查](design/business-channels-2026-12-17/README.md) · [离线交互原型](design/business-channels-2026-12-17/demo.html)（仅模拟，尚未确认，未开发真实渠道）

## 候选方向与重启条件

| 方向 | 重启前需要的证据 |
| --- | --- |
| 远程客户端查看本地会话 | 确认项目与会话授权、历史脱敏、撤权与离线处理。先验收只读单会话，再讨论发送。 |
| 用户自有云环境 | 验证离线可用、账号隔离、费用归属及撤销后的数据清理。远程桌面见[真实桌面](features/remote-mac-workspace-discussion.md#真实桌面)。 |
| Windows x64 | 在目标机核对签名、安装、升级与卸载，逐项验证原生依赖、终端、路径和运行组件的降级。 |
| macOS 菜单 | 用一组快捷键和焦点切换验证菜单复用工作台命令，尤其检查编辑器与网页的撤销归属。 |
| 定时任务 Markdown 入口 | 先定义文件改名、重复导入、跨设备启用和冲突恢复，复用[定时任务](features/scheduled-tasks.md)的调度状态。 |

## 已有专门文档的议题

- 公司经营参考[销售与售后](design/company-home-aftersales-2026-11-22/README.md#每天打开看什么ar-眼镜一代在售)、[市场愿景](features/company-marketing-product-vision.md#在公司项目里的位置)和[账目验收](features/company-accounts-product-design.md#实施边界与真实账目退出条件)及[对账去重](features/company-accounts-product-design.md#对账去重与私有仓同步取舍)。
- [工作模式](features/work-modes.md)、[项目同步](features/project-sync-product-design.md)与[本地运行时](features/agent-system.md#受控-acp-与本机-agy-边界)分别维护当前约束。跨仓 Runtime 统一继续按 [ADR 0019](decisions/0019-freeze-cclink-agent-runtime-unification.md) 冻结。

历史材料可按问题回查。[早期公司首页评估](design/company-dashboard-2026-11-22/README.md)中的覆盖度假设与[销售售后定稿](design/company-home-aftersales-2026-11-22/README.md)分开看。[远程桌面概念图](design/remote-mac-novnc-tab-concept.png)只示意连接后的布局，不能证明远端登录通过。
