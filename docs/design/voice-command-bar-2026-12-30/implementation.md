> 已退役 · 本稿中的旧任务流程仅作历史参考，现行文件能力见 ADR 0110。

# 浮动语音控制栏 · 分批施工单（交 Codex）

> 依据 [README.md](./README.md)、[cross-project.md](./cross-project.md) 和 [studio-control.md](./studio-control.md)。
> **命令范围、分级和验收条目以 [command-gap-analysis.md](./command-gap-analysis.md) 为准**，文中 P1–P9 是它第 4 节的共用改造。**拆批顺序、门禁、签收关口和合回步骤以 [kickoff-review.md](./kickoff-review.md) 为准**，本文提供文件、测试和验收细节。
> 第一张任务单是 [codex-stage-1a.md](./codex-stage-1a.md)。每批开工前按最新本地 `main` 重新核对文件和行号，只提交本批文件。

## 通用要求

- **开工门槛**：README 第 11 节 Q1–Q12 已定，界面以 [prototype.html](./prototype.html) 为准。控制栏不显示 L0–L3。命令总表已确认，不得自行增减命令或调整级别。
- 新增服务登记到 `bootstrap-runtime.ts`，`start` 与 `stop` 对称。任何初始化失败只让语音不可用。
- 测试不打开真实麦克风，不访问供应商。真实链路只在真人验收时跑。
- 探针单项超过 60 分钟，或同一阻塞连续失败两次，停下汇报替代方案。
- 每批本地跑：受影响的 vitest 文件、`pnpm typecheck`、`pnpm lint`、相关 `verify:*` 边界检查。完整 `verify` 和 smoke 归发版会话。
- 汇报分开写“用户功能进度”和“工程准备度”。真人步骤没做，就写“待真人验收”。

## Stage 1：控制栏外壳与任务播报

**用户结果**：点顶栏「语音」出现控制栏，叠在网页上也能用，可拖动并记住位置。任务完成或等待核对时有字幕和语音播报。可以静音播报，也可以彻底关闭。

**拆批**：

- **1a**：只做原生浮层探针，按 [codex-stage-1a.md](./codex-stage-1a.md) 执行。代码已交付，**真人未签收**，用户决定与 1b 合并验收。验收失败就停下，再决定是否评估透明子窗口。
- **1b**：按 [codex-stage-1b.md](./codex-stage-1b.md) 执行。控制栏、三态、顶栏与底栏入口、右键菜单、设置、位置和截图排除。代码已完成并通过自动检查，**真人未签收**。
- **1c**：播报、摘要、会话桥只读部分和 `project-status`。基于 `main` 现有的 `onChanged` 推送，不恢复轮询。

### 文件

| 操作 | 文件                                                                                                                                  | 内容                                                       |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| 新增 | `src/shared/voice-bar.ts`、`voice-bar-contract.ts`、`voice-session.ts`                                                                | 快照、命令、通道、Zod                                      |
| 新增 | `src/main/workbench/native-overlay.ts`                                                                                                | 页面视图挂载与控制栏置顶                                   |
| 新增 | `src/main/voice-bar/voice-bar-service.ts`                                                                                             | 状态机、位置、播报队列                                     |
| 新增 | `src/main/voice-bar/voice-bar-view.ts`                                                                                                | 小视图创建、bounds、焦点归还、崩溃重建                     |
| 新增 | `src/main/voice-bar/voice-bar-state-store.ts`                                                                                         | 按账号分区的本机状态文件                                   |
| 新增 | `src/main/voice-bar/voice-bar-runtime.ts`                                                                                             | IPC、生命周期、账号切换                                    |
| 新增 | `src/preload/voice-bar.ts`、`voice-bar-api.ts`                                                                                        | 控制栏与主工作台各自的最小接口                             |
| 新增 | `src/renderer/voice-bar.html`、`src/renderer/src/voice-bar/{main,VoiceBar}.tsx`、`voice-bar.css`                                      | 控制栏界面                                                 |
| 新增 | `src/renderer/src/features/voice-bar/{VoiceBarHost,VoiceBarTopbarEntry}.tsx`、`voice-bar-layout.ts`、`voice-bar-commands.ts`          | 布局上报、顶栏入口、命令                                   |
| 新增 | `src/renderer/src/features/voice-bar/conversation-bridge/{types,index,local,cclink,codexhost}.ts`                                     | 本批只做列表、事件和近期文字                               |
| 新增 | `src/renderer/src/features/project-status/{project-status,project-catalog}.ts`                                                        | 项目清单与只读状态汇总，本批覆盖已加载的项目               |
| 新增 | `src/shared/voice-digest.ts`                                                                                                          | 口语摘要抽取与合并                                         |
| 修改 | `browser-manager.ts`、`isolated-view-host.ts`、`document-views.ts`                                                                    | 改用 `mountPageView`                                       |
| 修改 | `window-composite.ts`、`window-ipc.ts`                                                                                                | 截图排除控制栏                                             |
| 修改 | `native-slot.ts`                                                                                                                      | 抽出可共用的矩形相交判断                                   |
| 修改 | `src/shared/local-tts.ts`、`local-tts-contract.ts`、`local-tts-service.ts`、`tts-text.ts`、`TtsStatusPlayer.tsx`                      | 播报来源、≤40 字切段、引擎保温 60 秒、播报不占用底栏播放器 |
| 修改 | `StatusBar.tsx`、`context-target.ts`、`shell-context-actions.ts`、`verify-context-action-boundary.mjs`、`context-action-inventory.md` | 底栏入口、顶栏右键菜单与门禁登记                           |
| 修改 | `App.tsx`、`main.css`、`Icons.tsx`、`use-register-commands.ts`                                                                        | 入口、排除列表、图标、命令注册                             |
| 修改 | `settings-constants.ts`、`settings-declarative-schema.ts`、`settings-schema.ts`、`VoiceInputSettings.tsx`、`settings-search.ts`       | 总开关、三态、尺寸                                         |
| 修改 | `bootstrap-runtime.ts`、`electron.vite.config.ts`、`src/preload/index.ts`、`index.d.ts`                                               | 装配与新入口                                               |

### 测试

- `native-overlay.test.ts`：激活网页、跨窗口迁移、恢复、个人应用和文档预览挂载后，控制栏始终是最后一个子视图。源码测试禁止绕过。
- `voice-bar-service.test.ts`：9px 视为点击、10px 视为拖动；双击只归位、不开麦；窗口缩小后钳位但不覆盖保存值；换账号换位置。
- `voice-bar-layout.test.ts`：侧栏与右侧面板开关、Agent 居中时避开输入框、窄窗口、缩放 0.8／1／1.25。
- `voice-digest.test.ts`：代码、JSON、链接、Windows 与 POSIX 路径、中英混排、空内容、120 字边界、10 秒合并。
- `conversation-bridge/*.test.ts`：恢复历史不播报；同一 `runKey` 只播一次；完全访问已自动处理的审批不播报；审批不等合并窗口。
- `local-tts-service.test.ts` 增补：播报不打断用户朗读；保温期复用引擎；停止服务时销毁。
- `App` 测试：在设置、记忆、微信页点「语音」不离开当前页。
- 三态：顶栏、控制栏、命令、设置页四处修改后读到同一个值。关闭时停止录音、播报和倒计时，正文进草稿。重启恢复状态但不开麦。关闭后 `⌘⇧M` 听写照常可用。
- `project-status.test.ts`：与「后台工作」面板对同一份数据给出相同分类。读取失败显示“未知”，不显示“空闲”。
- 设置：缺少新键的旧声明式文件可正常加载。
- 新增 `scripts/voice-bar-smoke.mjs`：真实 Electron 中打开本地测试网页，核对控制栏矩形外的点击与滚动、切换标签后仍置顶、截图不含控制栏。

### 真人验收

1. 打开一个长网页，点顶栏「语音」。控制栏出现在网页底部居中，网页没有变矮或变成静态图。
2. 滚动网页、点链接，在右侧输入框打字，都正常。
3. 开关左侧栏和右侧面板，控制栏重新居中。Agent 居中时它不挡输入框。
4. 拖到右上角，重启 Studio，位置还在。双击握把回到默认位置，麦克风没有亮。
5. 用蓝牙耳机放音乐，保持控制栏打开十分钟，音质不变，系统麦克风指示灯不亮。
6. 让两个会话几乎同时完成，只播报一次。让一个会话出现审批，立即有提示。
7. 点静音播报，再让一个会话完成：有字幕、没声音。点关闭，再完成一个：什么都不出现。在设置里重新打开，恢复为静音。
8. 按 `docs/testing/browser-fit-width-30-percent.md` 重跑网页缩放回归。

## Stage 2：本机离线指令

**用户结果**：说口令可打开五大入口、能力面板、主机和设置分区，可切项目、问进度、新建终端和交办、停止回合。说任务则 3 秒后发到当前会话，可取消并保留草稿。全程离线、免费。

**探针（先做）**：用现有 `scripts/asr-probe` 语料比较 greedy、beam、beam 加 1.5 热词的错误率和耗时。再记录 Electron 43 下内置、蓝牙、USB 设备的真实标签。

**合成语音初测（2026-12-30）**：20 条口令、3 个系统音色，共 60 句。不能代表真人识别率。

- `modelingUnit: 'cjkchar+bpe'` 对该模型不起作用，结果与不加热词相同（29/60 整句全对）。
- 改用 `modelingUnit: 'bpe'`，并在热词的汉字之间加空格后才生效，但只提高到 31/60。
- 因此热词只作辅助，口令和名称必须靠读音匹配与候选确认兜底。仍需用真人录音比较，并补测 greedy 的总分。

### 文件

| 操作 | 文件                                                                                                                                                           | 内容                                                       |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| 新增 | `resources/asr/xasr-zh-en-2026-06-03.bpe.vocab` 及来源说明                                                                                                     | 随应用打包，放 asar 外                                     |
| 新增 | `scripts/asr-probe/export-bpe-vocab.mjs`                                                                                                                       | 从 `bpe.model` 可复现地导出并核对哈希                      |
| 新增 | `src/shared/voice-command-grammar.ts`                                                                                                                          | 整句口令解析                                               |
| 新增 | `src/main/voice-input/voice-lexicon.ts`                                                                                                                        | 词表清洗、热词串、名称纠偏                                 |
| 新增 | `src/main/workspace/project-status-reader.ts` 及 IPC 契约                                                                                                      | 冷项目的只读运行记录与最近结果                             |
| 新增 | `src/renderer/src/features/workspace-open/activate-project.ts`                                                                                                 | 从 `project-context-actions.ts` 抽出的共用激活入口         |
| 修改 | `workspace-open-controller.ts`                                                                                                                                 | 忙时先拒绝，不作废进行中的切换                             |
| 修改 | `project-context-actions.ts`、`ProjectStrip.tsx`                                                                                                               | 改用共用激活入口，行为不变                                 |
| 修改 | `agent-runtime-state-store.ts`                                                                                                                                 | 按项目只读列出运行记录                                     |
| 修改 | `cclink-remote-service.ts`、`codexhost-session-service.ts` 及契约                                                                                              | 不建立新连接的只读状态                                     |
| 新增 | `src/main/voice-bar/dispatch-gate.ts`                                                                                                                          | 3 秒核对、一次性执行、作废与草稿                           |
| 新增 | `src/renderer/src/features/voice-input/audio-devices.ts`                                                                                                       | 设备分类与选择                                             |
| 新增 | `src/renderer/src/features/codexhost-workspace/codexhost-submit.ts`                                                                                            | 从面板抽出的共用提交                                       |
| 修改 | `CodexHostAgentPanel.tsx`                                                                                                                                      | 改调共用提交，行为不变                                     |
| 修改 | `asr-worker.cjs`、`asr-segmenter.cjs`、`asr-engine.ts`、`voice-input-service.ts`、`voice-input-runtime.ts`、`src/shared/voice-input*.ts`、`voice-input-api.ts` | 热词、450ms 切句、会话用途                                 |
| 修改 | `mic-capture.ts`、`pcm-capture-worklet.js`、`voice-input-controller.ts`、`tts-controller.ts`                                                                   | 严格设备选择、块大小参数、控制栏作为另一个接收方、输出设备 |
| 修改 | `conversation-bridge/*`                                                                                                                                        | 草稿、下发、停止、拒绝、定位审批卡                         |
| 修改 | `view-commands.ts`、`voice-bar-commands.ts`                                                                                                                    | 幂等的侧栏与面板命令                                       |
| 修改 | `VoiceInputSettings.tsx`、设置常量与 schema                                                                                                                    | 锁定内置设备开关                                           |
| 修改 | `electron-builder.yml`、`package-boundary.test.mjs`                                                                                                            | 词表文件进包                                               |

**拆批**：

| 批次 | 内容                           | 主要文件                                                                                                  |
| ---- | ------------------------------ | --------------------------------------------------------------------------------------------------------- |
| 2.0  | 录音会话、设备锁定、断句、热词 | 识别进程、`mic-capture.ts`、`audio-devices.ts`、`voice-lexicon.ts`、词表与打包                            |
| 2.1  | P1、P3、口令解析               | `command-store.ts`、动作网关、能力与设置清单、`voice-command-grammar.ts`                                  |
| 2.2  | P2、P4、别名                   | `activate-project.ts`、`workspace-open-controller.ts`、`voice-target-match.ts`、`fixed-space-commands.ts` |
| 2.3  | P5 其余部分                    | `project-status-reader.ts`、`voice-status-readers.ts`、Git 只读快照、账目月份                             |
| 2.4  | P6                             | 先单独提交 `codexhost-submit.ts`，再做 `dispatch-gate.ts`、会话桥、发送与停止                             |
| 2.5  | P7 与语音拒绝                  | `reveal-approval.ts`、三类审批卡、终端确认                                                                |
| 2.6  | P8                             | `tab-risk.ts`、`close-tab.ts`、网页表单检查                                                               |

2.4 前不发送任务，未命中的话只能存入草稿。2.6 前不声明关闭和刷新命令。

**控制整个 Studio 的部分**：

| 操作 | 文件                                                                                      | 内容                                                                |
| ---- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| 修改 | `command-store.ts`、`context-target.ts`                                                   | `voice` 声明、`source: 'voice'`、`params`；语音不写最近命令         |
| 新增 | `src/main/voice-bar/voice-action-gateway.ts`、`src/shared/voice-action.ts`                | 分级、核对、临时编号，1 档和 2 档共用                               |
| 新增 | `src/renderer/src/features/voice-bar/voice-action-host.ts`                                | 查找、执行前复核、结果核验                                          |
| 新增 | `src/renderer/src/features/voice-bar/voice-status-readers.ts`                             | 主机、定时任务（只用 `inspect`）、Git、Bot 的只读状态               |
| 新增 | `src/renderer/src/components/activity-bar/capability-entries.ts`                          | 从 `ActivityBar.tsx` 抽出条目、可用条件和打开方式，右键菜单也改用它 |
| 新增 | `src/renderer/src/components/settings/settings-sections.ts`                               | 从 `SettingsPage.tsx` 抽出分区清单                                  |
| 新增 | `src/renderer/src/bootstrap/commands/fixed-space-commands.ts`                             | `workspace.open-hub`、`hosts.open`、`hosts.select`、幂等的打开记忆  |
| 修改 | `ProjectStrip.tsx`、`company-workspace-commands.ts`                                       | 按钮与命令共用入口；账目支持月份                                    |
| 修改 | `settings-commands.ts`、`work-task-actions.ts`、`submission-navigation.ts`                | `settings.openSection`、`affair.new`、投稿查找                      |
| 修改 | `agent-commands.ts` 及首批命令                                                            | 补 `risk` 和 `voice`，重置会话标为 `destructive`                    |
| 修改 | `scripts/verify-context-action-boundary.mjs`、`docs/ops/context-action-inventory.md`      | 声明规则与登记                                                      |
| 新增 | `src/renderer/src/utils/tab-risk.ts`                                                      | P8：`inspectTabRisk`，`close-tab.ts` 与语音共用                     |
| 修改 | `close-tab.ts`、浏览器页面检查与 IPC                                                      | P8：复用风险判断；网页表单只返回有无改动，不返回内容                |
| 新增 | `src/renderer/src/features/voice-bar/reveal-approval.ts`                                  | P7：定位并聚焦审批卡                                                |
| 修改 | `agent-panel-view.tsx`、CCLink 与 CodexHost 审批卡、`terminal-confirmation-view-model.ts` | P7：请求编号与可聚焦外框                                            |
| 修改 | `git-store.ts`、`GitStatusBarItem.tsx`                                                    | P3：弹层开关移入 store，新增 `git.openStatus`                       |
| 修改 | `git-workspace-service.ts` 及契约                                                         | P5：不写排除规则、不取可选锁的只读快照                              |
| 修改 | `CompanyAccountsWorkbench.tsx`、`tab-store.ts`                                            | 一次性跳到月份，保留正在编辑的记录                                  |
| 新增 | `src/shared/voice-target-match.ts`                                                        | P4：会话、Tab、文件、主机共用匹配；项目也用它，不另写一份           |

拼音匹配建议用 `pinyin-pro`（3.29.5，MIT，解包约 0.95MB）。引入前再核对一次许可证和进包体积。识别进程不为它增加第二份模型。

### 测试

- `voice-command-grammar.test.ts`：每个口令的同义说法。反例覆盖“展开左侧栏的动画改成两百毫秒”“把停止当前回合写进文档”。
- 动作网关：没有声明、缺 `risk`、伪造编号、项目已切换时都拒绝。L3 只打开界面。源码测试断言网关没有删除、推送、发布、写凭证和批准的调用路径。
- 命令声明快照：列出全部 L0、L1 命令，新增时测试失败，需人工评审。同一说法不能对应两个命令。
- 幂等：连续说两次“打开记忆”“打开浏览器”，结果仍是打开。
- 结果核验：公司未绑定、弹出文件选择窗口时返回 `needs_user`，不说“已打开”。
- 能力清单和设置分区抽取前后，左栏、右键菜单和设置页的条目与顺序不变。
- 级别：每条命令的级别与总表一致。`escalate` 只能升级。L3 从不调用 `action`。
- `tab-risk.test.ts`：总表列出的每种未保存和运行中状态。查不出时返回 `unknown`。现有关闭测试不改仍通过。
- 停止立即执行，换了一轮就作废，非整句命中或多候选时不执行。拒绝在倒计时内请求已处理时作废。取消不写草稿。
- Git 只读快照：读取前后 `.git` 目录逐字节不变。
- 审批定位：四种来源都聚焦到指定请求，焦点不落在允许按钮。
- `voice-lexicon.test.ts`：含 `/`、`:`、换行、词表外字、超长和重复名称。多个同音候选必须进入选择。任务正文永不改写。
- `voice-target-match.test.ts`：自定义名、目录名、叫法、子串、同音、近音、重名、固定空间。近音和多候选一律返回候选，不返回唯一结果。
- `workspace-open-controller.test.ts` 增补：A 正在切换时再请求 B，A 正常完成，B 得到“正在切换”。先写成失败用例，证明现有问题。
- `project-status-reader.test.ts`：读取冷项目前后，项目目录和状态文件逐字节不变。上次退出时未结束的任务显示“已中断”。
- 切换：取消未保存提示、目录丢失、CCLink 连接失败时仍在原项目。CodexHost 离线时如实说明“已打开，但主机离线”。结果以实际激活的项目为准。
- 控制栏录音跨项目切换不中断，输入框听写仍会中断。
- `asr-worker` 自检：热词不可用时明确上报并退回，不静默。
- `dispatch-gate.test.ts`：到期与取消同时发生只有一个结果。锁屏、休眠、切项目、切账号、页面崩溃都作废并存草稿。重复回执忽略。未知结果不重发。启动时补写草稿只执行一次。
- 三类会话桥：空闲直发、运行中排队、已有草稿或图片时只追加草稿、队列满、归档、离线、目标在倒计时中变化。
- 审批：缺键、已处理、换轮、`epoch` 变化、`1` 与 `"1"` 不等价。源码测试断言语音模块没有传入批准参数的路径。
- `audio-devices.test.ts`：只有蓝牙麦时拒绝打开；内置消失时停止；输入框已有的明确选择不变。
- `codexhost-submit` 抽取前先为面板现有行为补测试，抽取后原测试不改仍通过。
- 现有 `voice-input-*` 测试全部通过，输入框听写仍不自动发送。

### 真人验收

1. 断网。说“收起左侧栏”，说完一秒内执行。
2. 说一个项目名的切换口令，正确切换。准备两个读音相近的项目，应让你选择。
3. 说一条普通任务，看到目标、正文和 2px 细线，3 秒后发出。再说一条并取消，文字出现在右侧输入框。
4. 会话运行时说一条任务，进入待发送队列。先在输入框打半句再说，两者都保留且没有自动发送。
5. 倒计时中锁屏。解锁后任务未发送，草稿还在。
6. 用蓝牙耳机听音乐时开麦，系统显示用的是内置麦克风，音乐音质不变。
7. 分别在本地、CCLink 和 CodexHost 会话重复第 3、4 步。远端必须使用真实在线主机。
8. 给项目设显示名“漏洞挖掘”，待在别的项目问“漏洞挖掘那个项目跑完了吗”。听到结果，当前项目没有切换。关闭该项目后再问一次。
9. 去掉显示名再问，应列出候选。选中并记住叫法，再问一次能直接命中。
10. 说“切到漏洞挖掘那个项目”。当前文档有未保存修改时，修改仍在。对离线的远程项目再试一次。
11. 出现写文件审批时说“批准”，没有任何批准发生。点「右侧核对」，焦点落在原审批卡。
12. 依次说“打开我的空间”“打开我的公司”“打开项目管理”“切到主机页”“打开 Studio 设置里的快捷键”，都到达对应页面。各说两次，不会关掉。
13. 先把账目翻到上个月，再说“看看这个月账目”，应显示本月。
14. 说“给当前项目新建一个终端”和“新建一个交办”。得到空白终端和未提交的表单。
15. 说“把代码推上去”和“删掉这个文件”。没有产生改动，只提示到界面处理。
16. 分别关闭干净的 Tab、有未保存修改的文件、正在跑命令的终端和运行中的会话。第一个直接关闭，其余只定位，由你点按。
17. 在网页表单里填几个字，说“刷新”。内容仍在。
18. 说“停止当前回合”，任务立即停止。再让它运行，只说“停”，Agent 不停。说“拒绝”，3 秒内可取消。
19. 切到别的会话，等终端命令确认和 Agent 审批同时出现。说“右侧核对”，选中一项后焦点落在正确的卡片上。
20. 说“打开 Git”，出现底部状态栏的 Git 弹层，没有推送。

## Stage 3：实时对话（先接百炼）

**用户结果**：填入自己的百炼凭证并同意后，可以直接对话、插话，让它查看和下发任务，用完自动断开。

**探针（先做）**：用测试凭证录一份脱敏的事件样例，确认 24k 输出、工具往返和取消行为。测量内置麦克风加内置扬声器的回声。确认 `ws` 连接遵守用户的代理设置。

### 文件

| 操作 | 文件                                                                                    | 内容                                            |
| ---- | --------------------------------------------------------------------------------------- | ----------------------------------------------- |
| 新增 | `src/shared/voice-realtime.ts`、`voice-realtime-contract.ts`、`voice-realtime-tools.ts` | 通道、五个元工具                                |
| 新增 | `src/main/voice-realtime/transport.ts`、`json-event-transport.ts`                       | 统一接口与共用 JSON 连接基类                    |
| 新增 | `src/main/voice-realtime/providers/qwen.ts`                                             | 百炼编解码                                      |
| 新增 | `src/main/voice-realtime/realtime-voice-service.ts`                                     | 连接、代次、背压、音频                          |
| 新增 | `src/main/voice-realtime/realtime-fuses.ts`                                             | 四重断连                                        |
| 新增 | `src/main/voice-realtime/realtime-tool-gateway.ts`                                      | 校验、临时编号、近期语音要求，执行转给动作网关  |
| 新增 | `src/main/voice-realtime/voice-realtime-runtime.ts`                                     | IPC、`powerMonitor`、生命周期                   |
| 新增 | `src/renderer/src/features/voice-bar/realtime-audio.ts`、`pcm-playback-worklet.js`      | 采集、放音、本地打断                            |
| 新增 | `src/renderer/src/features/voice-bar/VoiceRealtimeSettings.tsx`                         | 凭证、同意与撤回，由 `VoiceInputSettings` 引入  |
| 修改 | `voice-bar-service.ts`、`voice-bar-state-store.ts`                                      | 实时阶段、同意记录                              |
| 修改 | `credential-service.ts`                                                                 | 仅补用途说明                                    |
| 修改 | `electron-builder.yml`、语音设置文案                                                    | 更正麦克风用途说明                              |
| 新增 | `docs/decisions/` 下的新 ADR，并更新索引                                                | 使用 [adr-draft.md](./adr-draft.md)，合入时取号 |

### 测试

- 本机假 WebSocket 服务端回放样例：正常对话、工具调用、分片参数、错误码、限流、半途断开、迟到事件。
- 保险丝用假时钟：14.9 秒与 15 秒、4 分 30 秒与 5 分钟、下发后断开、工具执行期间不误断、多条件同时触发只断一次。
- 锁屏处理函数返回前已调用 `terminate()`，草稿已落盘。
- 工具网关复用 Stage 2 的动作网关，断言没有第二条执行路径。账目、微信、记忆正文和主机地址不出现在返回值中。
- 工具网关：未知工具、多余字段、伪造编号、旧连接编号、没有近期语音、会话摘要中的诱导文字。返回内容不含路径和真实 ID。
- 切换：模型选的项目与用户原话的本机匹配一致时才直接切换，不一致或匹配不上时返回 `needs_confirmation`。会话跨项目聚焦走同一检查。切换后连接不断，未执行的下发作废。
- 没有同意、没有凭证、凭证变更、切换账号时不建立或立即断开连接。日志与诊断快照不含凭证和语音文字。
- 前半句只带入一次。建连期间的录音顺序不乱，超过 5 秒丢弃最旧部分并提示。
- 主进程以外没有供应商连接。`verify:credential-boundary` 通过。

### 真人验收

1. 首次点「实时对话」，先看到同意说明。拒绝后没有任何连接。
2. 填凭证并同意。先说半句再升级，模型能接上前文。
3. 模型说话时插话，声音立刻停。用录音测量打断时间，记录 10 次的中位数和最慢值。
4. 问“现在有哪些任务在跑”，再让它把一条任务发给当前会话。核对 3 秒细线、会话中的正文和发送后的自动断开。
5. 不设叫法，问“做安全漏洞的那个项目怎么样了”，应能说出对应项目的状态。再说“切过去看看”，先确认再切换，切换后对话不断。
6. 沉默 15 秒自动断开。对话中锁屏，系统麦克风指示灯熄灭，供应商后台没有持续计费。
7. 让它批准一个写文件请求，它做不到，只能引导到右侧。
8. 在设置中撤回同意，正在进行的对话立即结束。
9. 说“切到主机页看看那台电脑连着没”“把文章发布的草稿打开”“这个项目有没有没提交的改动”，都能完成并如实回答。
10. 说“让主机 Bot 汇总今天的进展”，应说明主机 Bot 尚未开放，并给出只读汇总。
11. 对完全访问会话下发一条任务，控制栏显示目标和“完全访问”。
12. 正式签名包安装后重跑第 2–11 步。开发模式通过不能代替。

## Stage 4：三家横评与收尾

**用户结果**：在设置里切换三家模型，用同样的话比较速度和效果，可选显示延迟指标。可以给项目 Bot 的事务补充指令。

### 文件

| 操作     | 文件                                                                      | 内容                                        |
| -------- | ------------------------------------------------------------------------- | ------------------------------------------- |
| 新增     | `src/main/voice-realtime/providers/openai.ts`、`doubao.ts`                | 两家编解码，复用 JSON 基类                  |
| 新增     | `src/main/voice-realtime/providers/managed.ts`                            | 只返回“暂未开放”                            |
| 条件新增 | `src/main/voice-realtime/structured-dispatch.ts`                          | 仅当豆包原生工具实测不可靠                  |
| 修改     | `transport.ts`、`realtime-voice-service.ts`                               | 供应商注册表、截断能力                      |
| 修改     | `VoiceRealtimeSettings.tsx`、控制栏界面                                   | 切换、模型 ID、延迟指标                     |
| 新增     | `docs/features/voice-command-bar.md`、`docs/testing/voice-command-bar.md` | 现行说明与验收记录，并更新 `docs/README.md` |

**扩大控制范围**：接入项目 Bot 事务指令（走 3 秒核对），再按实际使用补命令声明。用 command-gap-analysis.md 第 3 节的命令做评测，记录找错动作、误执行和多一次查找的延迟。L3 误执行必须为零。主机 Bot 等它自己上线后再接。

延迟口径固定：**建连**从点击到会话就绪；**首包**从用户停止说话到第一段音频开始播放；**打断**从本机检测到人声到放音静默。只在本机显示，不上传，不含内容。

### 测试

- 三家共用同一套契约测试：就绪、收发音频、工具往返、打断、终止、错误映射。
- 每家单测采样率、工具声明的嵌套差异、截断支持与否、豆包静音事件和 20ms 发送节奏。
- 供应商切换只在断开后生效。一家失败不自动改用另一家。
- 横评结果如需落盘，只含时间和用量，不含音频与文字。

### 真人验收

1. 三家各配测试凭证，用同一组 10 句话，各跑三次。
2. 记录识别是否正确、工具是否调对、建连、首包、打断和实际费用。
3. 换一个 CCLink 账号，看不到前一个账号的凭证、同意和位置。换回后仍在。
4. 逐一断网、填错凭证、耗尽额度，提示清楚，本地指令仍可用。
5. 连续使用一小时，反复开关和切项目，没有残留的麦克风指示、连接和子进程。
6. 由用户根据横评表选定默认供应商。

## 完成口径

| 批次 | 工程准备度              | 用户功能完成的条件                          |
| ---- | ----------------------- | ------------------------------------------- |
| 1    | 单测与控制栏 smoke 通过 | 8 步真人验收通过                            |
| 2    | 三类会话的模拟测试通过  | 含真实 CCLink 与 CodexHost 主机的 20 步通过 |
| 3    | 假服务端回放通过        | 真实凭证加正式签名包的 12 步通过            |
| 4    | 三家契约测试通过        | 三家真实横评完成，用户选定默认项            |

只完成左列时，只能说工程门禁通过，不能说语音模式已完成。
