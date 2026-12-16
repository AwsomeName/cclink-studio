# CCLink Studio 核心产品与架构评估

2026-12-16 · 审查基线为 main 的 `40c8eace`（v0.3.2）及当时工作区。包含未提交的个人应用、STEP 产品设计和窗口生命周期调整，不能把工作区能力等同于已发安装包。依据[产品备忘](../project-memo.md)、[架构宪法](../architecture.md)及已接受的 ADR。本文是评估和建议，不修改既有决策。

> 评估后更新　三个 P1 和一组 P2 已在本地工作区修复。详见 [P1 复测](#p1-修复与复测记录)和 [P2 复测](#p2-修复与复测记录)。下文保留修复前的证据和判断。

## 一、用户功能进度

用户已经能在本地项目中与 AI 一起改文档、检查板子、修改部分零件并核对成果，也能把调研交给项目 Bot。**用户还不能把任意项目工作交给 Bot，再从一个地方可靠地找回进度、处理阻塞、核验证据和接收成品。** 本轮在服务层复现了发布工作被误记为中断、任务已保存却不进列表两类问题。先解决工作状态的可信度和可找回性，再扩大自动执行范围。

### 用一件事衡量产品

让用户打开一份眼镜研发项目副本，选中 PCB、物料清单和坐标文件，要求“定位缺坐标的器件，只写报告”。中途切走项目、退出并重新打开 Studio，不翻聊天记录就能找到这件事，知道由谁处理、卡在哪里。点击 U5 回到图纸和原始表格，核对报告与改动范围，确认交付后能查到文件和版本。

已有证据覆盖了板上定位与按范围提交，另有写作任务重启恢复记录。**同一件板子检查跨重启、交给 Bot 负责、从首页回到证据**尚未整体走通。下面每一行按独立用户动作判断，历史实测仅对应当时的样本和版本。

| 核心能力                    | 目前有证据支持的用户动作                                                                                                                                                                                        | 完成度与边界                                                                                                                                |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 项目与本地工作现场          | [切换 A/B 工作空间并恢复布局、网页视图](../testing/workspace-layout-memory.md)，[免登录进入个人及公司空间](../testing/personal-company-spaces.md)                                                               | **主要路径有实测**。布局有用户初步确认，未覆盖全部远程、异常退出和本次窗口改动                                                              |
| Agent、浏览器、编辑器与终端 | [本机 Codex 读写、停止、重启续聊](../testing/codex-default-local-agent.md)，[浏览器找回独立窗口](../design/navigation-review-2026-12-14/README.md)，[命令转入交互终端](../features/conversation-command-run.md) | **分项有实测**。本机 Claude 自有登录仍待真人验收，模型间的补充、审批和恢复能力有差异。[通道说明](../features/agent-system.md)               |
| 项目记忆与项目日志          | [首页显示进展、依据和下一步](../features/workspace-memory.md)，[按日期记录进度与计划](../features/project-journal.md)                                                                                           | **可辅助回顾**。自动维护需启用，会消耗模型额度。记忆按本机路径保存，移动项目不随迁。日志与执行状态独立                                      |
| 写作                        | [改文档、拒绝范围外写入、确认后按路径提交、重启找回](../testing/work-task-w1/result.json)                                                                                                                       | **指定样本走通**。放弃工作保留文件修改。任务完成和 Git 提交可能分离，见下文                                                                 |
| 硬件生产与板图              | [定位 U5 缺坐标、核对 R36、只提交报告与任务文件](../testing/work-task-w2/result.json)。另有 [KiCad 编辑、布线与 DRC 记录](../features/kicad-board-editor.md)                                                    | **专业核验最扎实的样本**。生产包检查与 KiCad 设计规则检查是两件事。不能据此保证整板可制造或全部组件可下载                                   |
| 零件修改                    | [真实 Agent 修改底座并核验尺寸](../features/work-modes-development-plan.md#L350)，[镜框 STEP 截面修改与几何复核](../features/eyewear-step-ai-editing.md#L222)                                                   | **限定形状有实测**。工作区新增的镜腿、喇叭定位与开槽还需真实资料和实物试装                                                                  |
| 视频                        | [修改指定分镜、对照变化、缺 FFmpeg 时只提交分镜](../features/work-modes-development-plan.md#L437)                                                                                                               | **部分走通**。这次历史记录未证明该短工作能完成渲染、播放及成片提交                                                                          |
| 文章发布                    | 可创建绑定网页事务的工作，查看步骤和等待原因。[历史直接发布记录](../../README.md)与[短工作验收范围](../features/work-modes-development-plan.md#L285)不同                                                        | **有已复现缺陷**。当前短工作真实账号草稿流程仍待验。分步执行可见性、获授权后实际提交和平台结果核验分别验收                                  |
| 长期任务                    | [创建、登记定时、试运行、追加结果](../testing/work-task-l1/result.json)                                                                                                                                         | **定时路径有实测**。换机用新配置模拟。资源提交触发、从结果发起短工作仍有缺口，见[实施记录](../features/work-modes-development-plan.md#L191) |
| Bot 与交办                  | [项目 Bot、方案、记忆、待决和调研](../features/ai-employees.md)已有实现，调研有[单独验收路径](../testing/owner-slice-1.md)                                                                                      | **限定调研**。通用模板、跨专业验收未完成，不能把 Agent 能操作的工具都算成 Bot 能独立交付的事项                                              |
| 我的空间与我的公司          | [固定入口与旧资料接回](../testing/personal-company-spaces.md)、[业务关联和原流水下钻](../testing/company-workspace-first-loop.md)                                                                               | **资料组织有实测**。真实经营决策、AI 持续经营及新个人应用分开验收                                                                           |
| 远程与设备                  | [CodexHost 在单机真实环境完成对话、文件预览和恢复](../design/codexhost-conversation-2026-12-06/p4-implementation.md#L57)。[CCLink 有独立验收记录](../ops/cclink-remote-stage-1-acceptance.md)                   | **部分走通**。CodexHost 文件只读，无远程终端，跨机断网待验。CCLink 需在线配对设备复验写入、会话和 PTY。Android 真机、真实数据源本轮未复验   |

### 为什么用户会觉得工作分散

[首页记忆](../../src/main/runtime/core-services.ts#L426)选取至多 12 条短工作、6 条长期任务、8 条本地交办作为补充材料，长期任务只取标题。它适合解释项目背景。[进度页](../../src/renderer/src/features/workspace-open/ProjectProgressView.tsx#L299)只读项目日志。[底栏](../../src/renderer/src/features/running-work/background-work.ts#L26)聚合会话、调度、网页和部分 Bot 提醒，未直接纳入普通短工作文件。[工作模式徽标](../../src/renderer/src/components/activity-bar/ActivityBar.tsx#L202)另查短工作。四处都能显示进展，四处回答的问题不同。

建议保留各入口及日志独立性。首页把“等我处理、进行中、最近交付”放在 AI 摘要旁，明确标出实时状态、摘要时间和读取失败。每条只显示工作名、负责人、下一步和原始证据链接。发布工作按已绑定的事务去重，长期任务按关联的调度记录去重。点击回原工作，Bot 决策仍在右栏。关闭 AI 自动维护后也能找回未完事项。首页只读汇总，不引入第二份可写进度。

## 二、目录架构与代码架构

**保留现有 Electron 四层和按能力分目录的主体结构。** 进程间的边界比同一进程内部的职责划分清楚。最有收益的改动是收紧工作状态写入、把装配和资源释放配对、减少工作空间基础代码对特定界面的依赖。暂不建议整仓重排、另建调度器或统一事务数据库。

### 目录是否支撑核心设计

| 位置                                                 | 判断                                               | 具体取舍                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/main` · 548 个非测试 TS 文件，63 个一级子目录   | 能力拆分合理，装配层过重                           | 保留 `workspace`、`agent` / `agent-core`、`owner`、`work-task`、`scheduled-task`、`web-affairs` 的独立职责。沿用 [ServiceRegistry](../../src/main/runtime/service-registry.ts)，分批提取带启停的装配函数                                                                                                         |
| `src/shared` · 255 个                                | 类型与运行时校验集中，少量业务策略也在此处         | 保留跨端契约、解析器和纯状态推导。[research-work-core](../../src/shared/owner/research-work-core.ts#L268)还承担回执等待、并发队列和派工。生产页面[通过 IPC 转发命令](../../src/renderer/src/features/owner/research-work.ts)，直接创建本地执行循环的渲染端适配器只有测试引用。建议将展示函数与主进程执行逻辑分开 |
| `src/preload` · 30 个                                | 类型化 API 与事件边界可保留                        | 扩展已有领域 API 和[契约检查](../../src/main/ipc/ipc-contract.test.ts)，继续由主进程校验来源、参数与资源，避免在 preload 加业务状态                                                                                                                                                                              |
| `src/renderer` · 671 个，`features` 下 40 个领域目录 | 三栏与专业工具能共存，部分基础代码反向依赖业务界面 | `features/workspace-open` 的 47 个非测试 TS 文件还包含日记、饮食、账本、首页与项目进度。建议在触碰相应功能时逐步分出个人空间页面，保留工作空间激活、切换守卫和现有导航                                                                                                                                           |
| 项目目录与本机数据                                   | 可携带性不一致，直接影响换机和接续                 | 任务定义、报告、交办目录留在项目。会话绑定、调度启用、授权和部分记忆只在本机。换机后提示缺少的关联和重建动作，不能从共享文件推定已获本机授权                                                                                                                                                                     |

### 应保持的权责

| 用户看到的对象       | 谁决定事实                                                                                                                                                                                                                           | 应保持的边界                                                                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 工作空间、标签与资源 | [工作空间切换](../../src/renderer/src/utils/workspace-transition.ts)、[WorkspaceStateService](../../src/main/workspace/workspace-state-service.ts)、BrowserManager 和终端注册表                                                      | 切换可见内容时保留草稿，按工作空间和代次拒绝迟到事件，不从 UI 快照反写后台运行                                                                                              |
| 一次 AI 操作         | [AgentBridge](../../src/main/agent/agent-bridge.ts)、Agent Runtime                                                                                                                                                                   | 运行结束只说明本轮结束。写作需对照改动，零件需几何核验，发布需平台证据                                                                                                      |
| 短工作与长期任务     | [WorkTaskService](../../src/main/work-task/work-task-service.ts)、[长期任务文件服务](../../src/main/work-task/longterm-task-service.ts)和[调度服务](../../src/main/scheduled-task/scheduled-task-service.ts)各管定义、记录和实际排期 | 不能把“没有本地短工作运行”推广为一切工作都中断。定时启用、回执和文件定义分开                                                                                                |
| Bot 的交办           | [OwnerRuntime](../../src/main/owner/owner-runtime.ts)、[交办目录服务](../../src/main/owner/affair-directory.ts#L534)                                                                                                                 | 主进程推进，项目存档。现有读写仍依赖 `.owner.json`，把它视作可删缓存会丢失关键事实。[ADR 0056](../decisions/0056-affairs-as-markdown-engineering.md) 的目标格式尚未全部落地 |
| 发布进度             | [WebAffairService](../../src/main/web-affairs/web-affair-service.ts)                                                                                                                                                                 | 只有事务执行和核验事件能说明发布到了哪一步。短工作只跟随。平台回执不明时保留待核验，不自动重提                                                                              |

### 依赖与规模

按本次工作区 `src` 下的 TS/TSX 扫描，排除声明和 `.test.ts(x)`，合计 **1,504 个非测试文件**，另有 759 个测试文件。用 TypeScript AST 提取顶层静态 import 和再导出，排除显式仅类型引用，解析相对路径、`@shared/` 和 `@/`，按文件对去重后得到 4,794 条内部依赖。该口径不含动态加载、运行时回调或打包器优化。未发现四层之间逆向静态引用。三个共享 IPC 模块引用 `node:path`，本次从 renderer 出发未发现静态可达路径。

**发现一组 10 文件的循环依赖。** 最短的一对是 [fs-store](../../src/renderer/src/stores/fs-store.ts#L49) 调用文件移动事务，[文件移动事务](../../src/renderer/src/features/file-relocation/file-relocation-transition.ts#L3)又读取该 store。另一条路径从 [workspace-runtime](../../src/renderer/src/utils/workspace-runtime.ts#L2) 到 [owner-workbench](../../src/renderer/src/features/owner/owner-workbench.ts#L17)，经过会话侧栏、store 汇总导出、文件树和切换流程回到运行时。同组还有固定空间、项目打开控制器和 Bot 档案 store。循环增加初始化顺序和独立测试的负担，尚未证明导致启动故障。先把会话分组计算移出侧栏组件、向移动事务传入读取当前项目及更新文件树的函数，再检查依赖图和重命名恢复。

有 49 个非测试文件超过 1,000 行。按变更风险优先看三处，文件长度只用于定位。

- [core-services.ts](../../src/main/runtime/core-services.ts#L395) 1,800 行，直接依赖 153 个内部文件。既装配服务，又决定首页如何取证、Bot 如何授权和调度。先把取证策略和 Bot 启停移回对应模块，保留统一注册。
- [workspace-state-service.ts](../../src/main/workspace/workspace-state-service.ts#L1164) 4,321 行，同时处理个人资料导入、公司关联、会话分片、迁移和快照。先提取领域读写与转换函数，保留同一写队列、身份校验和恢复提交点。
- [web-affair-service.ts](../../src/main/web-affairs/web-affair-service.ts#L4009) 7,595 行，同时处理通用事务、图片调研、发布与中断恢复。优先提取纯校验和状态推导，所有提交仍走原事务队列。不能靠拆文件给发布增加第二个写入者。

## 三、影响交付的具体问题

优先级是本次评估建议。P1 表示会直接误导用户或使工作难以找回，应在扩展相关能力前处理。P2 表示长期运行或后续修改风险。下列复现使用临时夹具，未对真实平台操作，也未改产品代码。

### P1 · 查看列表能把执行中的发布工作写成中断〔服务层复现〕

[新建发布工作](../../src/renderer/src/features/work-task/NewWorkTaskForm.tsx#L109)绑定 WebAffair，启动发布后直接返回，不走普通短工作会话。[发布跟随器](../../src/main/work-task/publishing-task-follower.ts#L83)按真实事务状态写入短工作。`list/read` [通用对账](../../src/main/work-task/work-task-ipc.ts#L98)却调用 [reconcile](../../src/main/work-task/work-task-agent-binding.ts#L194)，只检查普通短工作运行表。左栏收到变更会自动刷新，用户无须重启就可能触发。

复现方法是在[跟随器测试](../../src/main/work-task/publishing-task-follower.test.ts)首次断言 running 后，模拟列表读取执行 `binding.reconcile(await tasks.read(task.path, root), root)`。输入保持在保存草稿，真实任务文件却变为 waiting 并追加“上一轮运行已中断”。重放相同事务事件后仍为 waiting，跟随器缓存认为已应用。影响是短工作状态和待确认提示失真，未发现该实验改变平台状态或触发重复发布。

**建议与验收**　已绑定发布事务的工作按 WebAffair 对账，未知时明确显示待核验。通用列表读取不得替它宣告中断。重放相同事件应能修正漂移。覆盖准备、身份与原稿核对、图文、平台字段、保存、等待、真实中断、恢复及结果未知。反复打开列表、切项目和重启后逐项对照原事务，再回归普通写作中断。公开提交只在具体账号和文章获授权后单独验收。

### P1 · 可以创建的任务不一定能再次列出〔服务层复现〕

[短工作](../../src/main/work-task/work-task-service.ts#L112)与[长期任务](../../src/main/work-task/longterm-task-service.ts#L170)各自扫描整个项目，深度超过 8 层或累计访问超过 5,000 个条目即停止。目录读取失败也会当作空目录。结果没有“不完整”标志，创建表单允许自选更深的目录。

在[短工作服务测试](../../src/main/work-task/work-task-service.test.ts)中创建默认任务和位于 `1/2/3/4/5/6/7/8/9` 的任务，两份文件均能直接读取，列表只有默认任务。再让排在前面的 `000-bulk` 目录模拟返回 5,000 个普通文件，列表变为空。**磁盘文件仍在。** 长期任务[回填记录](../../src/main/work-task/longterm-task-service.ts#L431)复用相同限制，存在遗漏风险，尚未复现调度漏跑。

**建议与验收**　保留扫描预算和路径保护。优先覆盖默认目录及用户明确保存的工作，支持分页或继续扫描，截断和读取失败需提示。对照浅层、深层、超预算、无权限子目录，检查重启后的列表、徽标、首页和运行记录。任何未扫完的页面都不能宣称没有工作。

### P1 · Git 提交失败后进度仍可打勾〔代码确认，未做 UI 故障注入〕

[完成处理](../../src/main/work-task/work-task-ipc.ts#L199)先写 done 再按路径提交，以便提交包含完成记录。Git 服务不可用时返回空提交。提交返回失败时追加失败记录，但任务仍为 done。[工作页](../../src/renderer/src/features/work-task/WorkTaskView.tsx#L52)把 done 直接映射成“提交到 Git”完成，[进度列表](../../src/renderer/src/features/work-task/WorkTaskView.tsx#L684)据此打勾。[零件](../../src/renderer/src/features/work-task/PartEdit.tsx#L576)和[视频](../../src/renderer/src/features/work-task/AiVideo.tsx#L410)的步骤也按同一规则显示。临时提示能说明未提交，但重新打开时仍可能看到相反结论。类似地，Agent 未改文件或失败也可进入 waiting，不能由此证明“修改可写资源”已成功。

**建议与验收**　保留非 Git 项目正常完成。分开展示“已验收”和“已提交／无须提交／提交失败／待核对”，只有真实提交回执或匹配历史才勾选提交。按任务 ID、仓库和文件范围复核，失败后只重试提交，不重跑 Agent。验证正常、非仓库、Git 不可用、提交失败和中途退出五条路径。[ADR 0035](../decisions/0035-work-modes-and-task-files.md#L45)要求写回编号，[实际选择](../features/work-modes-development-plan.md#L34)用提交消息避免再次改脏文件。建议另行澄清决策，本文不改已接受条款。

### P2 · Bot 已消费回执仍保留，部分订阅缺少成对释放〔实验与静态审查〕

沿用 [OwnerRuntime 测试](../../src/main/owner/owner-runtime.test.ts)的模拟 AgentBridge，连续完成并读取 100 个不同运行的回复。[运行时](../../src/main/owner/owner-runtime.ts#L218)内 watched 和 replies 均保留 100 条。发送抛错时有删除，正常读取后未见淘汰。实验说明容器随已完成运行增长，未测真实常驻内存增幅。

另见[装配](../../src/main/runtime/core-services.ts#L1302)调用长期任务 start，[注册通知](../../src/main/work-task/work-task-ipc.ts#L61)未保存两个解除函数。[关停](../../src/main/runtime/core-services.ts#L1714)未显式调用长期任务 stop、OwnerRuntime.dispose。AgentBridge 销毁会[清空监听](../../src/main/agent/agent-bridge.ts#L1457)，旧调度服务也会被替换，不能直接推断存在重复派工。

**建议与验收**　回执匹配或终止后释放，需重读的设置容量与时限。让既有注册表在回滚、重建和退出时统一解除订阅并收尾在途对账。连续执行、失败、取消、超时并重建两轮，检查回执无错配、每次只有一条通知和一条运行记录。

## 四、建议执行顺序

| 顺序                     | 用户应当能做到                                                      | 改动边界和退出条件                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 1　让现有工作可信        | 刷新列表不改变发布事实，深层任务能找回，提交失败看得见              | 先将上面三个 P1 变成持续回归测试，再修复。现有授权、中断恢复和工作范围保护均保留                                                   |
| 2　让用户次日能接着做    | 关闭 AI 摘要也能从首页找到待处理工作，点回原任务和证据              | 用同一个真实项目跑开头的板子检查，切换、退出、重启后核对任务、文件和版本。只增加只读汇总，保留原入口                               |
| 3　验证 Bot 能跨专业交付 | 指定 Bot 负责一次限定范围的板子检查，补资料后继续，用户核对后收报告 | 先用一个非调研场景验证授权、暂停、恢复、验收及失败说明。复用现有检查服务和运行时，保留手动检查。同步治理回执与订阅，不新建执行平台 |
| 4　按验证结果扩展        | 在另一个专业场景复用同一套交办体验                                  | 逐项验证具体产物。视频看成片，零件看几何和试装，发布看平台结果。远程按真实跨机能力另列验收                                         |

## 五、工程准备度与证据范围

- 本轮 `pnpm typecheck` 的 Web 和 Node 两项通过。`pnpm verify:oss-boundary`、`verify:credential-boundary`、`verify:context-actions`、`verify:claude-scheduling-boundary` 通过。
- 现有定向 Vitest 共 80 个文件，按用例去重计 **988 通过、1 跳过**。第一组 565 通过、1 跳过。第二组 410 通过，另 13 项首次因沙箱禁止在主目录建测试临时目录失败，单独重跑该文件 13 项全部通过。跳过的是当时工作区的真实 STEP 样本用例（`step-design.test.ts`），未设置 `CCLINK_CAD_REAL_STEP`。
- 额外临时验证独立于上述统计。发布状态、深层目录、扫描预算的期望断言均失败。Bot 读取后缓存留存通过计数观察。临时测试副本已清理，复现步骤见第三节，当前仓库尚无这些新增回归用例。
- 本轮未跑完整 `pnpm verify`、真实 Electron 端到端或线上账号操作。功能判断综合本次源码、服务层实验和仓库历史验收资料。未进行市场需求、活跃度或留存分析。审查结论不等于当前版本产品验收通过。

<details>
<summary>本次定向测试范围</summary>

```sh
pnpm exec vitest run \
  src/main/runtime/ \
  src/main/ipc/ipc-contract.test.ts \
  src/preload/ \
  src/main/workspace/ \
  src/main/work-task/ \
  src/main/owner/owner-runtime.test.ts \
  src/main/owner/affair-directory.test.ts \
  src/main/owner/owner-memory.test.ts \
  src/main/web-affairs/article-publishing-state.test.ts \
  src/main/codexhost/codexhost-session-service.test.ts \
  src/renderer/src/features/running-work/ \
  src/renderer/src/features/work-task/ \
  src/renderer/src/features/workspace-open/WorkspaceBriefHome.test.tsx \
  src/renderer/src/stores/workspace-store.test.ts \
  src/renderer/src/components/agent-panel/unified-agent-panel-architecture.test.ts --maxWorkers=4

pnpm exec vitest run \
  src/main/agent/agent-bridge-run-lifecycle.test.ts \
  src/main/agent-core/backends/local-codex-lifecycle.test.ts \
  src/main/browser/ \
  src/main/eda/kicad-document-service.test.ts \
  src/main/fs/file-relocation-journal.test.ts \
  src/shared/owner/ \
  src/renderer/src/utils/workspace-runtime.test.ts \
  src/renderer/src/utils/workspace-transition.test.ts \
  src/renderer/src/stores/agent-store.test.ts \
  src/renderer/src/features/workspace-open/workspace-open-controller.test.ts --maxWorkers=4 --silent
pnpm exec vitest run src/main/browser/download-location.test.ts --silent
```

</details>

## P1 修复与复测记录

2026-12-16 · 在 main 的 `3cd83bce` 及本地未提交改动上复测。以下记录对应源码构建的 Electron 窗口。

### 用户可复验的结果

1. **刷新文章发布工作**。打开执行中的发布工作，反复查看列表和详情。未找到本机关联时，详情提示发布状态待核对，文件保留原状。隔离窗口已验证这一点。绑定 WebAffair 的服务测试另行验证了同一事件重放可纠正旧版误报，真实中断转为等待，恢复执行后回到进行中。未连接发布平台或公开投稿。
2. **找回深层工作**。在含 5,001 个普通文件的测试项目中，进入「写作」打开超过 8 层的任务，再在「周期值守」查看同一深层目录的周期任务。两项均可见，重启后仍能读取。扫描优先进入根目录下的「任务」，每轮最多访问 5,000 个目录、收集 5,000 个匹配任务。达到上限或遇到不可读子目录时保留已发现的工作并提示列表不完整，徽标不显示不完整的计数。上限和读取失败由服务测试覆盖。
3. **区分成果验收和 Git 提交**。在临时仓库的分离头指针状态下点击「确认并提交」，界面显示提交失败和原因，历史没有新增提交。切回分支确认另一件工作，界面显示勾选和提交号，历史只包含该任务文件。重启后两项结果保留。只有完成记录、没有提交证据的样本显示待核对。非仓库、提交范围、方括号文件名、零件和视频进度另有自动测试。核验依据为当前分支、任务标识、任务文件内容和变更路径，文件后续被编辑时会保守显示待核对。

### 工程验证

[隔离 Electron 脚本](../../scripts/work-task-status-smoke.mjs)通过，临时项目、用户目录和构建已清理。工作任务与 Git 测试 70 项通过，1 项可选的本地眼镜 STEP 样本测试跳过。类型检查、涉及文件的 ESLint 和 Prettier、`git diff --check` 通过。

```sh
node scripts/work-task-status-smoke.mjs
pnpm exec vitest run src/main/work-task/ src/renderer/src/features/work-task/ src/main/git/git-workspace-service.test.ts src/shared/work-task/ --silent --maxWorkers=4
pnpm typecheck
```

**工作区 IPC 复测已通过（2026-12-16）**。当时工作区另有 `workspaceState.get` 支持第三个可选参数 `known` 的改动，旧断言只期望两个参数。该接口改动和配套测试独立于本次 P1、P2 提交。更新后的契约测试覆盖省略参数、合法会话指纹、错误格式和长度、数量上限，22 项全部通过。运行时接口保持原样。

**全量验证通过**。本机使用 Xcode 自带的 Apple Git 2.50.1，限制 Vitest 为单个工作进程，保留原有超时和跳过条件。`pnpm verify` 一次完整运行退出码为 0。边界和发布脚本测试 89 项通过，Vitest 6,539 项通过、47 项跳过、0 项失败。上游空间源码哈希、格式、ESLint、类型检查和构建均通过。测试中分开了主目录与文稿目录，并改为异步清理会话恢复样本，避免与后台诊断文件写入冲突。

## P2 修复与复测记录

2026-12-16 · 在 main 的 `3cd83bce` 及本地工作区验证。

### Bot 回执

[主进程运行时](../../src/main/owner/owner-runtime.ts)按会话和运行编号接收第一条最终回复。[调研循环](../../src/shared/owner/research-work-core.ts)继续核对票据。普通回复读完即释放，失败、取消、未匹配、停止等路径也清理对应记录。执行会话超时后可能迟到，或已匹配但选出的文件尚未保存，这两种情况允许重新核对原回执。暂存策略选用最多 16 条、每条最长 3 分钟，时间从首次暂存算起，不挤占仍在处理的运行。文件选择保存成功、用户确认重新取证、运行时销毁都会清理相关暂存。过期后沿用原有的未匹配处理，不自动重派。

[回归测试](../../src/main/owner/owner-runtime.test.ts)用模拟 AgentBridge 连续消费 100 个运行的回复后，待核对记录为 0。覆盖跨会话事件、迟到和重复回复、发送异常、取消、中断、超时、票据不符、容量淘汰、到期和销毁。该结果衡量记录留存，未测真实模型连续运行时的进程内存。

### 订阅、运行记录与退出

[主进程服务](../../src/main/runtime/core-services.ts)沿用现有注册表的启动、回滚和关停路径，解除 Bot、短工作、周期调度及进程内 IPC 的关联。停止接收新对账后，等待已入队的周期运行记录与文章发布状态写回。周期任务的创建、修改由 IPC 统一通知，后台运行记录由周期服务通知。

- [生命周期测试](../../src/main/work-task/work-task-lifecycle.test.ts)模拟注册后启动失败、两轮重建和重复停止，检查每次只保留一组监听，停止后旧路由与监听均已释放。
- [周期任务测试](../../src/main/work-task/longterm-task-service.test.ts)在写回尚未完成时重复发送事件并请求停止。两轮中每个完成运行只产生一条记录和一次通知，旧回调不会再次触发对账。[发布跟随器测试](../../src/main/work-task/publishing-task-follower.test.ts)验证停止会等待已接收的更新并忽略新事件。
- 运行 `node scripts/work-task-status-smoke.mjs`，在隔离 Electron 中创建未启用的周期任务，打开「周期值守」，重启两次并分别再创建一件。修复前一次创建收到两条通知，修复后三次计数分别为 1、1、1。重启后可读取原任务，Bot 状态接口可用。未调用真实模型、启动周期执行或公开投稿，临时目录已回收。

### 工程验证

本机沿用单个 Vitest 工作进程和 Xcode 自带 Git，完整运行 `pnpm verify`，退出码为 0。边界和发布脚本测试 89 项通过。Vitest 共 6,593 项通过、48 项按现有条件跳过、0 项失败。上游源码校验、格式、ESLint、主进程和渲染进程类型检查、Electron 构建与 `git diff --check` 均通过。验证过程中仅调整了两个标签页测试文件的方法调用换行，未修改其断言。
