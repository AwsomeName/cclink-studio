# 浮动语音控制栏（免手语音模式）技术与架构实施方案

> 状态：proposed，只是设计，没有改动应用源码。日期：2026-12-30。
> 执行：Codex 按 [implementation.md](./implementation.md) 分四批实施。
> 配套：[cross-project.md](./cross-project.md)（跨项目查询与切换、实例矩阵、开关三态）、[studio-control.md](./studio-control.md)（控制整个 Studio 的架构）、[command-gap-analysis.md](./command-gap-analysis.md)（**已确认的 7 类 × 4 级命令总表与逐条代码差距**）、[adr-draft.md](./adr-draft.md)。
> 代码依据：本地提交 `688536b35` 和当时的工作区。`main` 已有变化，差异与开工基线见 [kickoff-review.md](./kickoff-review.md)。文中行号只用于定位，动手前请重新核对。

**用户现在能做什么**：可以在输入框里用 `⌘⇧M` 离线听写，也可以朗读文档、网页和消息。
**还不能做什么**：没有浮动控制栏、口令控制、任务播报和实时对话。本方案不改变这个事实。

## 1. 结论

1. **控制栏用独立的小 `WebContentsView`，叠在内嵌网页之上。** 网页是原生层，任何 DOM 元素都会被它盖住。小视图只占控制栏自己的矩形，网页不隐藏、不缩小，其余区域照常点击和滚动。
2. **主进程 `VoiceBarService` 是控制栏唯一的状态所有者。** 小视图只显示状态、回传点击。录音、放音和会话操作仍由主工作台页面执行，会话事实仍归现有三个 store。
3. **1 档沿用 `VoiceInputService`，2 档新增 `RealtimeVoiceService`。** 两档共用一个下发闸门、一个会话桥和一个麦克风入口。
4. **热词可行，但不能照官方默认配置做。** 本次实测 `cjkchar` 会静默失效，正确做法是 `bpe` 加自带词表（见 4.3）。
5. **需要新增 ADR。** 语音模型不是 Agent，而是一种输入通道。草案见 [adr-draft.md](./adr-draft.md)。
6. **跨项目切换已有底座，但还不能直接交给语音用。** `openWorkspaceRef` 能切换并保护草稿，缺的是名称匹配、忙时保护和结果核验。跨项目问进度则缺一个统一的只读汇总。见 [cross-project.md](./cross-project.md)。
7. **控制整个 Studio 靠复用命令系统，不靠堆工具。** 现有 257 条命令是唯一定义源，补语音声明后才能调用。2 档只保留五个元工具，高危动作只打开界面。命令以[已确认的总表](./command-gap-analysis.md)为准。

### 与任务书不一致、需要先知道的事实

| 任务书的写法                              | 核实结果                                                                                                                                                                                          | 本方案的处理                                                               |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 豆包 3.0 用 `volc.speech.dialog` 二进制帧 | 二进制帧和这个 Resource ID 属于旧的 O2.0／SC2.0 接口，其文档未提工具调用。3.0 全双工（Seeduplex）改用 **JSON 事件**，地址是 `/api/v3/duplex/realtime/dialogue`，用 `X-Api-Key` 鉴权，支持 `tools` | 按 3.0 的 JSON 协议实现，不写二进制编解码                                  |
| OpenAI `gpt-realtime-mini`                | 官方模型页已标 **Deprecated**，页面没有写继任型号                                                                                                                                                 | 模型 ID 可配置。横评默认用官方示例里的 `gpt-realtime-2.1`，mini 只作可选项 |
| Qwen 默认 `semantic_vad`                  | 服务端默认是 `server_vad`。Qwen3.8 与 Qwen3.5 系列支持 `semantic_vad`                                                                                                                             | 适配器显式设置 `semantic_vad`                                              |
| Qwen 与 OpenAI 同构                       | 事件名相近，但工具声明多嵌套一层 `function`，文档没有 `conversation.item.truncate`，Qwen3.8 还必须填工作空间专属域名                                                                              | 共用 JSON 基类，差异放进各自的编解码                                       |
| 「毛玻璃」                                | 小视图的 `backdrop-filter` 只能模糊自己的内容，模糊不了下面的原生网页                                                                                                                             | 用约 94% 不透明的面板色加 1px 描边，所有页面观感一致                       |
| 口令「毫秒级」执行                        | 执行确实是毫秒级。但现有切句要等 700ms 静音，识别还要约 0.1 秒                                                                                                                                    | 控制栏会话把静音缩到 450ms，目标是说完到执行 ≤ 800ms                       |
| 四元组校验审批                            | 只有 CCLink 同时有 `requestId` 和 `toolUseId`。本地请求没有 `tool_use_id`，CodexHost 用 `epoch + requestId`                                                                                       | 按来源定义必填键，缺键就拒绝操作，不伪造（见 6.4）                         |
| 每条播报 ≤120 字                          | 按现有实测，M1 上合成约需音频时长的 0.5–0.7 倍，现有切段上限是 220 字。整段合成要等十几秒才出声                                                                                                   | 播报按 ≤40 字切段，首段先放                                                |

托管流式网关的契约和 iPad 端对应报告在协作仓的当前工作区与全部历史中**都不存在**，因此网关部分一律是占位（见 7.5）。

## 2. 范围与不变式

- 不建全屏页面，不加蒙版。控制栏**不调用** `registerFloatingSurface`：它会让网页换成静态快照，还会拦住快捷键（`Workbench.tsx:765`、`use-shortcut-router.ts:152`）。
- 控制栏和顶栏都没有设置按钮。所有设置在「Studio 设置 → 语音输入」。
- 控制栏、口令和云端模型都**没有批准能力**。代码里不存在这条路径，不靠开关关闭。
- 语音失败、未登录、断网、没有凭证时，工作台其余能力不受影响。0 档和 1 档免登录、免费、可离线。
- 0 档不打开麦克风。音频不落盘，日志不记录识别文字、播报文字、凭证和路径。
- 界面用词限定为：语音、本机识别中、实时对话、下发、取消、结束、右侧核对。

## 3. 总体结构

```text
控制栏小视图（纯显示）      主进程                              主工作台页面
┌──────────────┐ 命令  ┌──────────────────────┐ 执行请求 ┌──────────────────────┐
│ voice-bar.html├──────►│ VoiceBarService       ├────────►│ VoiceBarHost（无界面） │
│              │◄──────┤  状态·位置·倒计时·字幕 │◄────────┤  麦克风采集／放音       │
└──────────────┘ 快照  │  DispatchGate         │ 回执    │  ConversationBridge    │
                       ├──────────────────────┤         │   本地／CCLink／CodexHost│
   三方实时语音 ◄──────►│ RealtimeVoiceService  │◄─音频──►│  口令 → command-store   │
                 WSS   │  连接·保险丝·工具网关  │         └──────────────────────┘
                       ├──────────────────────┤
                       │ VoiceInputService（现有）│
                       │ LocalTtsService（现有）  │
                       └──────────────────────┘
```

### 3.1 状态所有者

| 状态                                 | 唯一所有者                                                                     | 说明                                                           |
| ------------------------------------ | ------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| 档位、阶段、字幕、位置、3 秒倒计时   | 新增 `VoiceBarService`（主进程）                                               | 倒计时放主进程，页面卡住或锁屏时仍能立即中止                   |
| 开关三态（关闭／静音待命／自动播报） | 现有 `SettingsService`                                                         | 顶栏、控制栏、命令和设置页都写同一个值                         |
| 跨项目状态                           | 各自原所有者                                                                   | 新增的 `project-status` 只做一次性只读汇总，不缓存成第二份事实 |
| 离线识别会话、识别进程               | 现有 `VoiceInputService`                                                       | 控制栏只是它的另一个调用方                                     |
| 朗读与播报                           | 现有 `LocalTtsService`                                                         | 新增播报来源，不另建播放器                                     |
| 实时连接、供应商、用量、保险丝       | 新增 `RealtimeVoiceService`（主进程）                                          | 任一时刻最多一条连接                                           |
| 会话、草稿、队列、运行、审批         | 现有 `agent-store`／`cclink-store`／`codexhost-session-store` 与各自主进程服务 | 语音侧只持有引用，不缓存会话正文                               |
| 凭证                                 | 现有 `CredentialService`                                                       | 明文保险箱，不碰系统钥匙串                                     |
| 设置                                 | 现有 `SettingsService`                                                         | 声明式文件双向同步                                             |
| 控制栏位置、知情同意、项目叫法       | `VoiceBarService` 写 `{userData}/voice-bar-state.json`                         | 本机状态，不进声明式设置，按账号分区                           |

### 3.2 账号隔离

本地能力免登录，所以“账号”需要有未登录时的取值。主进程统一计算：

- `accountScope = 'local'`（未登录），或 `'u-' + sha256(用户 ID) 的前 16 位`（已登录）。
- 位置、同意记录、项目叫法、BYOK 凭证都按它分区。页面不能传入或指定 `accountScope`。
- 登录、退出或切换账号时，立即断开实时连接，再换到新分区。不回退读取别的分区，也不自动迁移。

## 4. 关键架构决策

### 4.1 与内嵌浏览器的层叠

**现状**：`BrowserManager.setActiveForWindow` 激活网页时调用 `win.contentView.addChildView(entry.view)`，把网页放到最上层（`browser-manager.ts:2637`）。`document-views.ts:252` 和 `isolated-view-host.ts:149` 也这样做，后者是个人应用与自定义能力的共用基类。

| 方案                         | 结论                                                             |
| ---------------------------- | ---------------------------------------------------------------- |
| DOM 浮层                     | 不可行，必被网页盖住                                             |
| 打开时隐藏网页或换成快照     | 违反“网页可点可滚”                                               |
| 从网页区域裁出一条           | 网页变矮，拖动时反复改尺寸，还会触发适宽重测（30% 缩放事故链路） |
| 透明子窗口 `BrowserWindow`   | 能用系统模糊，但要处理全屏、多桌面、焦点和跟随移动，仅作备选     |
| **独立小 `WebContentsView`** | **采用**。同窗口、随窗口移动，命中范围就是自己的矩形             |

**实现要点**

1. 新增 `src/main/workbench/native-overlay.ts`，提供 `mountPageView(win, view, index?)` 和 `setOverlay(win, view | null)`。挂载页面视图后，再次 `addChildView(overlay)` 把控制栏提到最上层（Electron 对已有子视图重复添加即为置顶）。
2. `BrowserManager` 的激活、跨窗口迁移、迁移回滚和恢复四处，以及 `document-views.ts`、`isolated-view-host.ts`，都改用 `mountPageView`。加一条源码测试，禁止主窗口在此之外直接置顶视图。`index = 0` 的后台初始化路径不变。
3. 视图设透明底色、12px 圆角，`sandbox`、`contextIsolation` 开启。使用独立内存 partition，CSP 沿用 `buildMainRendererCsp`，拒绝全部权限请求、跳转和新窗口。
4. **不改动**网页的 bounds、缩放和可见性，因此不进入 30% 缩放链路。验收仍要重跑该回归清单，因为动了激活函数。
5. **截图与录屏**：`captureWindowPixels` 会合成所有子视图（`window-composite.ts:35`）。给它增加 `exclude`，「截取当前标签」时排除控制栏，否则控制栏会混入截图。窗口录屏保留。
6. **与菜单、弹窗重叠**：原生视图也会盖住 DOM 菜单。`VoiceBarHost` 只在 `.floating-surface`、`.unified-context-menu`、`[role=dialog]` 与控制栏矩形相交时临时隐藏控制栏，规则抽自 `native-slot.ts` 的相交判断并共用。隐藏期间录音状态由顶栏按钮显示，不能出现“在录音但看不见”。
7. **焦点**：点击原生视图会抢走输入框焦点。点击处理完后，主进程把焦点还给先前的 `webContents`。小视图里的 `Esc` 转成取消命令。
8. **界面缩放**：CSS 像素换算为窗口坐标时乘主页面 `getZoomFactor()`。小视图用同一缩放级别，并同步放大自身矩形。

### 4.2 位置与拖拽

- **默认锚点**由 `VoiceBarHost` 测量后上报：中间可见区域是工作台、居中的 Agent、设置页还是记忆页，就取哪个元素的矩形。水平居中，底边距 16px。
- 若中间区域底部有输入框（`agentPanelMode === 'center'` 时如此），锚点抬到输入框上方 12px。侧栏、面板、窗口、缩放变化时，用 `ResizeObserver` 重算，复用 `createBoundsStabilizer`。
- 宽度：内容自适应，不超过 `min(640, 中间区域宽 − 24)`。不足 360px 时收成只有麦克风、状态和结束的紧凑版。
- **拖拽**：小视图在握把按下时发 `drag-start`，之后只发移动通知。主进程读 `screen.getCursorScreenPoint()` 计算位移，避免视图跟着动时坐标抖动。位移 ≥10px 进入拖拽，结束后钳在窗口内容区内，上边界在顶栏之下，四周留 8px。
- **单击与双击冲突**：规格要求单击握把开麦、双击归位。只有握把上的单击延迟 250ms 判定，否则每次归位都会先闪开一次麦克风。麦克风按钮本身立即响应。
- 自由位置按窗口内容区的比例保存，窗口变小时先钳位显示，不覆盖原保存值。

### 4.3 动态词表与纠偏

**本次实测**（现行 X-ASR 模型，`sherpa-onnx-node 2.0.1`，`say` 合成语音，8–10 句）：

| 配置                                                                      | 结果                                                                     |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 现状 `greedy_search`                                                      | 不支持热词                                                               |
| `modified_beam_search` + 默认 `cjkchar`                                   | **静默失效**。词元带 `▁` 前缀，编码报错后整组热词被跳过，JS 侧收不到异常 |
| `modelingUnit: 'bpe'` + 由 `bpe.model` 导出的 `bpe.vocab`，中文逐字加空格 | **有效**，纠正了一个项目名的同音错字，也把“绘画里停止”改回“会话里停止”   |
| 加权 1.5                                                                  | 有效，未见误触发                                                         |
| 加权 3                                                                    | 把真正的“绘画”误改成“会话”，**不可用**                                   |
| 100 条词                                                                  | 与 0 条相比未见可辨的变慢，但测试机负载波动大                            |
| 英文专名、模型词表外的字                                                  | 热词没有改善，必须靠第二层纠偏                                           |

样本很少且是合成音，只能证明接入路径，不能证明准确率。

**实现**

1. 随应用打包 `bpe.vocab`（由同一归档的 `bpe.model` 生成，附 Apache-2.0 来源说明）。**不改资源清单的 `files`**，否则已安装的用户会被判为损坏并重新下载 136MB。它需要真实文件路径，要放在 asar 之外。
2. `asr-worker.cjs` 改为 `modified_beam_search`、`modelingUnit: 'bpe'`、`maxActivePaths: 4`。每句用 `createStream(hotwords)` 传入，切项目不必重载模型。
3. 词表在主进程规范化：来源依次为当前项目会话标题、已打开项目名、主机名、固定口令词。去重，长度 2–12 字，最多 100 条，统一加权 1.5。滤掉 `/`、`:`、换行和词表外的字，避免破坏热词语法。原生 stderr 仍不记录，因此由 worker 启动时用一个固定词自检，失败上报 `hotwords: 'unavailable'` 并退回无热词识别。
4. **第二层纠偏只作用于口令里的名称槽位**，例如“切换到＿＿项目”。按拼音和编辑距离匹配候选，唯一且达到阈值才采用，多个候选时在控制栏列出供选择。**绝不改写任务正文**。
5. 输入框听写共用同一个识别进程。无热词的 beam 在实测中比 greedy 多错一字，所以上线前要用现有 `scripts/asr-probe` 语料对比。beam 若更差，则改成只有控制栏会话用 beam，由 worker 按会话重建识别器，不同时常驻两份（单份峰值约 590MB）。

### 4.4 锁定内置音频设备

**原理**：蓝牙耳机降质是因为打开了**它的麦克风**，系统随之切到通话模式。只用蓝牙播放不会降质。所以关键是“绝不打开蓝牙麦克风”，输出锁定是次要偏好。

现有 `openMicStream` 找不到指定设备时会退回系统默认（`mic-capture.ts:75`），而系统默认可能正是蓝牙耳机。控制栏不能沿用这个退路。

**实现**：新增 `src/renderer/src/features/voice-input/audio-devices.ts`，输入框听写和控制栏共用。

1. `enumerateDevices()` 后按标签分类为 `built-in`、`bluetooth`、`other`、`unknown`。Chromium 在 macOS 上通常会给标签附加 `(Built-in)`、`(Bluetooth)`。这是未文档化行为，Stage 2 须先在 Electron 43 实测并固化样例。不可用时改为主进程用 CoreAudio 读取设备传输类型。
2. 锁定开启时，控制栏按“内置 → 用户明确选择的非蓝牙设备 → 停止并说明”选择，用 `deviceId: { exact }` 打开。拿到音轨后再核对一次实际设备。
3. 没有内置麦克风（Mac mini、合盖外接显示器）时，提示去设置选择设备，**不自动改用蓝牙**。
4. 输入框听写里用户已明确选过的设备继续有效，升级不改变老用户的行为。
5. 输出：朗读用 `HTMLAudioElement.setSinkId`，实时语音用 `AudioContext` 的 `sinkId`。
6. 监听 `devicechange`。正在使用的设备消失时停止采集，已识别文字转存草稿。

**边界**：首次授权麦克风前，系统不给设备名，0 档播报只能走系统默认输出，这不会造成降质。Studio 不能阻止别的应用打开蓝牙麦克风，也不修改系统默认设备。

### 4.5 音频与打断

- 采集沿用现有 worklet，块大小改为参数：1 档 100ms，2 档 20ms。采样率按供应商取 16k 或 24k。麦克风始终由主工作台页面打开，`media-permission-policy.ts` 不放宽。
- 下行 24kHz PCM16 经主进程发到页面，由新的放音 worklet 播放，并记录实际播放毫秒数。
- **本地先停、云端后取消**：回声消除后的输入连续约 60ms 有人声，就清空放音缓冲，同时通知供应商取消。不等服务端 VAD 往返，才有可能 <200ms。
- **待验证**：Chromium 的回声消除是否以 `setSinkId` 指定的设备作参考。Stage 3 开头先测内置麦＋内置扬声器。若自己打断自己，先提高播放期间的人声阈值，仍不行则改为点按打断，并如实写进设置说明。

## 5. 三档行为

### 5.1 0 档：待命与播报

- 触发：回合完成、失败，或出现**需要人处理**的审批和提问。已由自动或完全访问处理的不播报。
- 完成类消息在 10 秒窗口内合并，如“三个会话已完成：甲、乙、丙”。**审批类不等合并窗口**，因为本地审批 60 秒无回应会自动拒绝（`permission.ts:75`）。
- 摘要是本机规则抽取，不调用模型：去掉代码块、表格、JSON、链接、长路径、哈希，优先取结论句，总长 ≤120 字。没有可读内容时说“某会话已完成，请在右侧查看”。规则做不到真正的语义概括，这一点要在验收时接受。
- 用户正在用朗读功能时，播报**只出字幕不出声**，不打断朗读。开麦或实时对话中也只出字幕。
- `LocalTtsService` 要改两处：播报结束后语音引擎保温 60 秒（现状每次结束都销毁，下一句要重新加载）；播报来源不受切换项目暂停的影响。
- 语音模型未安装时只出字幕，不弹下载。

### 5.2 1 档：本机指令

```text
待命 → 本机识别中 ─┬─ 整句命中口令    → 按 L0–L3 处理 → 待命
                  ├─ 名称有歧义       → 选择候选 → 执行
                  └─ 其他文字         → 核对下发（3 秒细线）─┬ 到期 → 空闲直发／运行中排队
                                                          └ 取消／锁屏／休眠 → 写入草稿
```

- 口令必须**整句匹配**。例如“展开左侧栏的动画改成两百毫秒”是任务，不是口令。非口令文字再等 1.2 秒，合并后续句子才进入核对。
- 口令一律执行 `command-store` 里的稳定命令，不直接改 store。下表是控制栏自身的口令，打开各功能的说法来自命令上的语音声明（见 [studio-control.md](./studio-control.md) 第 3 节）：

| 口令                         | 命令                                                                                                     |
| ---------------------------- | -------------------------------------------------------------------------------------------------------- |
| 切换到＿＿                   | 新增 `voiceBar.switchProject`，走共用的项目激活入口（见 [cross-project.md](./cross-project.md) 第 4 节） |
| ＿＿跑完了吗                 | 新增 `voiceBar.askProject`，只读，不切换                                                                 |
| 静音播报／恢复播报／关闭语音 | 新增 `voiceBar.setMode`                                                                                  |
| 展开／收起左侧栏             | 新增幂等的 `workbench.showSidebar`、`workbench.hideSidebar`（现有命令只有切换）                          |
| 面板放右侧／居中／隐藏       | 新增 `workbench.agentPanel.right`、`.center`、`.hidden`，内部走 `setAgentPanelMode`                      |
| 播报全局进度                 | 新增 `voiceBar.announceProgress`                                                                         |
| 停止当前回合                 | 新增 `voiceBar.stopTurn`，走会话桥。L1，整句命中且目标唯一时立即执行（Q11）                              |

- `voice-input-runtime.ts:112` 在切换工作空间时会中断识别。改为只中断输入框听写，控制栏会话继续。一句话的目标会话在开口时固定，不随切换改变。
- 疑问句提到项目却没匹配上时，**不当作任务下发**，改为列出候选。否则“漏洞挖掘跑完了吗”会在 3 秒后发给当前会话的 Agent。
- 单次识别 3 分钟上限不变。输入框听写仍然**永不自动发送**，自动下发只属于控制栏。

### 5.3 下发闸门

1 档和 2 档共用一个 `DispatchGate`，避免两套规则：

1. 创建时固定目标会话、工作空间、正文和来源，控制栏显示“下发到 ＿＿”和正文。
2. 主进程用单调时钟计 3 秒。到期后让会话桥**重新核对目标**，再执行一次。
3. 同一 `dispatchId` 只执行一次。结果未知时不重试，提示去右侧核对。
4. 取消、关闭语音、锁屏、休眠、切换账号、切换项目时同步作废，正文追加到原会话草稿。
5. 草稿保存在页面确认前，主进程先写入 `voice-bar-state.json` 的 `pendingDraft`，确认后删除。休眠或崩溃后下次启动补写。

2 档也走 3 秒核对，因为目标会话可能是完全访问档，云端听错会直接执行。这约束的是输入是否属实，不降低 Agent 权限。

### 5.4 2 档：实时对话

- 首次使用先取得同意，内容写明供应商、会发送什么（麦克风声音、项目显示名与目录名、主机名、会话标题、运行状态、裁剪后的摘要）、由用户自己的凭证计费。撤回后立即断开，下次重新询问。
- 从 1 档升级时，把已识别的前半句写进会话说明，把唤醒到连上之间的录音缓存（≤5 秒，只在内存）在连接就绪后补发。三家都支持会话说明，不依赖各家未写明的文字消息能力。
- **断连保险丝**由主进程执行，重复触发只处理一次：

| 条件                           | 动作                                                             |
| ------------------------------ | ---------------------------------------------------------------- |
| 下发成功并播完确认             | 断开。确认播放最多等 4 秒                                        |
| 双端静音 15 秒                 | 断开。用户说话、模型出声、工具执行、核对倒计时都重置计时         |
| 单次满 5 分钟                  | 断开，4 分 30 秒时字幕提示                                       |
| 锁屏、休眠、切走系统用户       | 在事件回调里**同步** `terminate()`，不等任何异步操作，再保存草稿 |
| 页面崩溃、重载、窗口关闭、退出 | 同上                                                             |

- **切换项目不断开。** `RealtimeVoiceService` 不监听工作空间变化，切换后只更新“当前项目”并作废未执行的下发。
- “0ms”的含义是回调内同步断开，不经过定时器或网络确认。麦克风由页面释放，会晚几十毫秒，以实测为准。

## 6. 会话桥

### 6.1 接口

```ts
// src/renderer/src/features/voice-bar/conversation-bridge/types.ts
export type VoiceSessionSource = 'local' | 'cclink' | 'codexhost'

export interface VoiceSessionRef {
  source: VoiceSessionSource
  workspaceKey: string | null
  sessionId: string
}

export interface VoiceSessionFact {
  ref: VoiceSessionRef
  title: string
  projectLabel: string
  hostLabel?: string
  state: 'idle' | 'running' | 'waiting' | 'failed' | 'offline'
  /** 本轮运行标识：本地 runId，CodexHost epoch + turnId，CCLink 用终态标识。用于去重。 */
  runKey: string | null
  focused: boolean
}

export type VoiceBridgeEvent =
  | { type: 'settled'; ref: VoiceSessionRef; runKey: string; ok: boolean; text: string }
  | { type: 'attention'; ref: VoiceSessionRef; approval: VoiceApprovalRef | null }
  | { type: 'attention-cleared'; ref: VoiceSessionRef }

export type VoiceDeliverResult =
  | { status: 'sent' | 'queued' }
  | { status: 'drafted'; reason: string }
  | { status: 'unknown'; reason: string }
  | { status: 'failed'; reason: string }

export interface VoiceConversationAdapter {
  readonly source: VoiceSessionSource
  list(): VoiceSessionFact[]
  subscribe(listener: (event: VoiceBridgeEvent) => void): () => void
  recentText(ref: VoiceSessionRef): string | null
  focus(ref: VoiceSessionRef): Promise<boolean>
  appendDraft(ref: VoiceSessionRef, text: string): boolean
  deliver(ref: VoiceSessionRef, text: string, dispatchId: string): Promise<VoiceDeliverResult>
  stop(ref: VoiceSessionRef, runKey: string): Promise<boolean>
  reject(approval: VoiceApprovalRef): Promise<boolean>
  revealApproval(approval: VoiceApprovalRef): Promise<boolean>
}
```

### 6.2 三类会话的映射

| 动作   | 本地                                                         | CCLink                                                    | CodexHost                              |
| ------ | ------------------------------------------------------------ | --------------------------------------------------------- | -------------------------------------- |
| 事件   | `agent-store` 的运行状态与 `pendingConfirmations`            | `sessions`、`messages` 的 `needsApproval`、`lastTerminal` | `activities` 与 `views[].interactions` |
| 写草稿 | `setInput`                                                   | `setRemoteAgentDraft`                                     | `updateDraft`                          |
| 下发   | `createConversationRunController().send`，内部决定直发或排队 | `submitRemoteAgentDraft(…, instruction)`                  | 抽出的共用提交函数                     |
| 停止   | `controller.abort()`                                         | `stopAgentRun`                                            | `stopCodexHost({ turnId, epoch })`     |
| 拒绝   | `resolveToolConfirmation(id, false)`                         | `decideToolApproval(…, false)`                            | `codexHostWorkspace.respond` 的拒绝项  |

- **CodexHost 必须先抽函数**。提交逻辑现在写在 `CodexHostAgentPanel.tsx:505` 起的组件闭包里，含授权、忙时改排队和回执处理。抽成 `codexhost-submit.ts`，面板和语音都调用它，禁止另写一份。
- 桥接器只在应用级安装一次，关闭面板后仍能工作。初始快照作为基线，**恢复历史不触发播报**。

### 6.3 下发规则

- **输入框里有未发内容时不直发**。本地 `send` 会带走输入框里的图片、资源和技能，队列入口还会清空草稿。因此目标会话有文字、图片或挂载时，语音正文追加到草稿末尾，并提示“已并入草稿”。
- **只向当前项目的会话下发**。CCLink 与 CodexHost 都要求当前工作空间匹配，本地队列也只在当前项目派发。点名其他项目的会话时，先切换过去再进入 3 秒核对。
- 已归档、离线、队列满 20 条、CCLink 超过 8 KiB，都沿用原有错误并保留草稿。

### 6.4 审批

```ts
export type VoiceApprovalRef =
  | {
      source: 'local'
      workspaceKey: string | null
      sessionId: string
      requestId: string
      runId: string
    }
  | {
      source: 'cclink'
      workspaceKey: string
      sessionId: string
      requestId: string
      toolUseId: string
    }
  | {
      source: 'codexhost'
      workspaceKey: string
      sessionId: string
      requestId: string | number
      epoch: string
      turnId: string
    }
  | {
      /** 终端命令确认，保存在 terminal-store，与 Agent 审批分开。 */
      source: 'terminal'
      workspaceKey: string
      terminalSessionId: string
      requestId: string
    }
```

- 控制栏显示“＿＿ 等待核对”和「右侧核对 →」。点击后切到该会话、展开右侧面板、滚动并聚焦原审批卡。面板原本居中时保持居中，不强行改到右侧。
- 语音**只能拒绝**，按 L2 先核对 3 秒。执行时重新读取当前请求，所有键完全一致且仍待处理才提交，否则提示“请求已变化”。
- CodexHost 的拒绝项若 `stopsTurn` 为真，会停止整轮，文案须写明“拒绝并停止本轮”。找不到明确的拒绝项就只引导到右侧。
- 低风险只读放行**本期不做**。以后要做，除四元组外还需要来源侧给出可信的风险级别，并另改 ADR。CodexHost 的 `requestId` 数字与字符串不等价，不能转换后比较。

## 7. 实时语音传输层

### 7.1 统一接口

```ts
// src/main/voice-realtime/transport.ts
export interface RealtimeCapabilities {
  inputRate: 16_000 | 24_000
  outputRate: 24_000
  truncate: boolean
  /** 要求按实时节奏发送；补发缓存时不能一次灌入。 */
  pacedInput: boolean
}

export interface RealtimeSessionOptions {
  instructions: string
  tools: readonly RealtimeToolDefinition[]
  model: string
  credential: Readonly<Record<string, string>>
  signal: AbortSignal
}

export type RealtimeEvent =
  | { type: 'ready' }
  | { type: 'speech-started' }
  | { type: 'speech-stopped' }
  | { type: 'user-text'; text: string; final: boolean }
  | { type: 'assistant-text'; text: string; final: boolean }
  | { type: 'audio'; itemId: string; pcm: Uint8Array }
  | { type: 'tool-call'; callId: string; name: string; argumentsJson: string }
  | { type: 'response-done'; cancelled: boolean; usage?: RealtimeUsage }
  | { type: 'closed'; code: RealtimeCloseCode; retryable: boolean }

export interface RealtimeConnection {
  sendAudio(pcm: Uint8Array): void
  sendToolResult(callId: string, output: string): void
  interrupt(played?: { itemId: string; audioMs: number }): void
  /** 同步断开，不等待关闭握手。 */
  terminate(): void
}

export interface RealtimeTransport {
  readonly id: VoiceRealtimeProvider
  readonly capabilities: RealtimeCapabilities
  connect(
    options: RealtimeSessionOptions,
    onEvent: (event: RealtimeEvent) => void,
  ): RealtimeConnection
}
```

`RealtimeVoiceService` 只认统一事件。每次连接有代次号，旧连接的迟到事件一律丢弃。发送缓冲超过 1 秒音频就断开并报“网络过慢”，不无限堆积。下行缓冲上限 10 秒。

### 7.2 三家参数（2026-12-30 查阅官方文档）

|                | 阿里百炼 Qwen                                                                | OpenAI Realtime                                            | 豆包 3.0（Seeduplex）                                            |
| -------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------- |
| 地址           | `wss://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime?model=` | `wss://api.openai.com/v1/realtime?model=`                  | `wss://openspeech.bytedance.com/api/v3/duplex/realtime/dialogue` |
| 鉴权           | `Authorization: Bearer`                                                      | `Authorization: Bearer`                                    | `X-Api-Key`                                                      |
| 凭证字段       | `apiKey`、`workspaceId`                                                      | `apiKey`                                                   | `apiKey`                                                         |
| 默认模型       | `qwen3.8-omni-flash-realtime`                                                | `gpt-realtime-2.1`（可改 mini）                            | `1.2.6.1`（文档写明固定值）                                      |
| 帧格式         | JSON + base64                                                                | JSON + base64                                              | JSON 事件。音频 base64 待抓包确认                                |
| 上行／下行     | 16k／24k PCM16                                                               | 24k／24k PCM16                                             | 16k／24k，下行须选 `pcm_s16le`（`pcm` 是 32 位）                 |
| 断句           | 显式设 `semantic_vad`                                                        | `semantic_vad`，默认 `server_vad`                          | 全双工内建，配置项未见说明                                       |
| 工具           | `tools[].function` 嵌套，结果后发 `response.create`                          | `tools[]` 扁平，结果后发 `response.create`                 | `tools` JSON Schema，回传事件待确认                              |
| 打断后截断     | 未见说明，只取消                                                             | `conversation.item.truncate`                               | 未见说明，只取消                                                 |
| 服务端时长上限 | 120 分钟                                                                     | 60 分钟                                                    | 未见说明                                                         |
| 特别注意       | Qwen3.8 输出采样率以示例为准                                                 | 可发 `OpenAI-Safety-Identifier`，值用随机本机 ID，不用账号 | 20ms 一包按实时节奏发。静音要发 `input_audio_mute.commit`        |

标“待确认”的项目，Codex 须先用真实凭证抓一次脱敏事件样例，再写编解码。文档没写的能力不能猜。

来源：[百炼实时](https://help.aliyun.com/zh/model-studio/realtime)、[百炼客户端事件](https://help.aliyun.com/zh/model-studio/client-events)、[OpenAI 模型页](https://developers.openai.com/api/docs/models/gpt-realtime-mini)、[OpenAI 对话指南](https://developers.openai.com/api/docs/guides/realtime-conversations)、[豆包 3.0 全双工](https://docs.volcengine.com/docs/DoubaoVoice/endtoend-realtime-voice-full-duplex-version?lang=zh)、[豆包旧版端到端](https://docs.volcengine.com/docs/doubao-voice/end-to-endreal-time-speech-large-model-api-access-document?lang=zh)。

### 7.3 工具网关

固定五个元工具，定义在 `src/shared/voice-realtime-tools.ts`，用 Zod 校验，未知工具和多余字段一律拒绝：

| 工具                  | 用途                                                  |
| --------------------- | ----------------------------------------------------- |
| `find_in_studio`      | 查找可用的动作、项目、会话、Bot、主机等，返回临时编号 |
| `run_action`          | 执行一个查到的动作，包括切换项目和打开会话            |
| `read_status`         | 只读查询项目、会话、Bot、主机、定时任务和 Git 状态    |
| `deliver_instruction` | 把任务交给指定会话或 Bot，≤4000 字                    |
| `stop_or_reject`      | 停止回合或拒绝审批                                    |

参数和返回值见 [studio-control.md](./studio-control.md)，分级和各功能的现有入口见 [command-gap-analysis.md](./command-gap-analysis.md)。动作只来自带语音声明的命令，新增功能不加工具。

- 模型只看到本次连接内有效的临时编号（如 `a1`、`w1`、`s1`、`r1`），看不到路径、真实 ID 和凭证。
- 会话摘要是不可信内容，可能含诱导指令。因此 `run_action`、`deliver_instruction` 和 `stop_or_reject` 要求本次连接中最近 30 秒内有用户语音，且下发仍经过 3 秒核对。
- **豆包结构化下发块**：3.0 已有原生工具，默认只用原生。若实测漏调率不可接受，才启用文本块解析。它须带本次连接的随机标记，进入同一网关，并与原生调用去重。

### 7.4 凭证与网络

- 凭证 ID：`extension:voice-realtime:<provider>:<accountScope>`，符合现有 ID 规则，只需在 `consumersFor` 补用途说明。
- 页面通过语音专用 IPC 提交凭证，ID 由主进程拼接。页面只能得到“是否已配置”。连接时在主进程解析，不进日志和诊断。
- 凭证变更用 `getMutationState` 检测，变更即断开当前连接。
- 地址按供应商写死，工作空间 ID 只允许字母、数字和连字符，防止把凭证发到别处。
- 现有 `ws` 用法没有显式代理处理。实现前要确认它是否经过 `networkProxyController`，不能绕过用户的代理设置。

### 7.5 托管流式网关（占位）

```ts
export type VoiceRealtimeProvider = 'qwen' | 'openai' | 'doubao' | 'managed'
```

`managed` 只保留枚举值和“暂未开放”的不可选状态，**不写假地址、假协议和假计费**。待契约补齐以下内容后再实现：地址与版本协商、短期令牌签发、音频格式、工具事件、额度与超限错误、断线语义、数据留存说明。服务端负责授权与收费，客户端只显示结果。

## 8. 契约与数据结构

### 8.1 控制栏

```ts
// src/shared/voice-bar.ts
export type VoiceBarMode = 'off' | 'quiet' | 'announce'
export type VoiceBarTier = 'standby' | 'local' | 'realtime'
export type VoiceBarPhase =
  | 'idle'
  | 'announcing'
  | 'listening'
  | 'recognizing'
  | 'choosing'
  | 'confirming'
  | 'delivering'
  | 'connecting'
  | 'conversing'
  | 'error'

export interface VoiceBarSnapshot {
  revision: number
  /** 设置中的开关投影，不在这里另存。 */
  mode: VoiceBarMode
  /** 被菜单或弹窗遮挡时暂时收起，不等于关闭。 */
  suppressed: boolean
  tier: VoiceBarTier
  phase: VoiceBarPhase
  line: string
  target: { sessionLabel: string; projectLabel: string } | null
  startedAt: number | null
  confirm: { dispatchId: string; durationMs: 3000; startedAt: number } | null
  choices: { id: string; label: string; detail?: string }[]
  /** 选候选是为了什么，决定按钮文字。 */
  choiceIntent: 'ask' | 'switch' | null
  approval: { id: string; label: string; canReject: boolean } | null
  metrics: { connectMs?: number; firstAudioMs?: number; interruptMs?: number } | null
  size: 'compact' | 'relaxed'
  error: { code: VoiceBarErrorCode; message: string } | null
}

export type VoiceBarCommand =
  | { type: 'set-mode'; mode: VoiceBarMode }
  /** talk：需要时先打开控制栏，再开麦。 */
  | { type: 'talk' | 'toggle-mic' | 'start-realtime' | 'end' | 'reset-position' }
  | { type: 'cancel-dispatch'; dispatchId: string }
  | { type: 'choose'; choiceId: string }
  | { type: 'reveal-approval' | 'reject-approval'; approvalId: string }
  | { type: 'drag'; stage: 'start' | 'move' | 'end' }

export interface VoiceBarLayoutReport {
  center: { x: number; y: number; width: number; height: number }
  composerTop: number | null
  occluders: { x: number; y: number; width: number; height: number }[]
}

/** 主进程交给主工作台执行的动作。每个动作有唯一 ID，回执只接受一次。 */
export type VoiceHostRequest =
  | {
      id: string
      type: 'capture-start'
      mode: 'local' | 'realtime'
      sampleRate: 16000 | 24000
      frameMs: 20 | 100
    }
  | { id: string; type: 'capture-stop' }
  | { id: string; type: 'deliver'; dispatchId: string; target: VoiceSessionRef; text: string }
  | { id: string; type: 'save-draft'; dispatchId: string; target: VoiceSessionRef; text: string }
  | { id: string; type: 'project-status'; targets: ProjectRef[] }
  | { id: string; type: 'switch-project'; target: ProjectRef }
  /** actionId 是命令 ID，由主进程从临时编号还原。 */
  | {
      id: string
      type: 'run-action'
      actionId: string
      target?: VoiceActionTarget
      params?: unknown
    }
  | { id: string; type: 'find'; query: string; kind?: VoiceFindKind }
  | { id: string; type: 'read-status'; subject: VoiceStatusSubject; target?: VoiceActionTarget }
  | { id: string; type: 'reveal-approval' | 'reject-approval'; approval: VoiceApprovalRef }
```

`VoiceSessionRef`、`VoiceApprovalRef` 等跨进程类型放在 `src/shared/voice-session.ts`，桥接文件从这里引用。

| 通道                                                                                          | 方向              | 允许的调用方         |
| --------------------------------------------------------------------------------------------- | ----------------- | -------------------- |
| `voice-bar:snapshot`、`voice-bar:command`                                                     | 页面 → 主进程     | 控制栏视图、主工作台 |
| `voice-bar:layout`、`voice-bar:facts`、`voice-bar:host-result`                                | 页面 → 主进程     | 仅主工作台           |
| `voice-bar:changed`                                                                           | 主进程 → 两个页面 | —                    |
| `voice-bar:host-request`                                                                      | 主进程 → 主工作台 | —                    |
| `voice-realtime:push-audio`、`voice-realtime:playback`                                        | 页面 → 主进程     | 仅主工作台           |
| `voice-realtime:audio`、`voice-realtime:flush`                                                | 主进程 → 主工作台 | —                    |
| `voice-realtime:credential-set`／`-remove`、`voice-realtime:status`、`voice-realtime:consent` | 页面 → 主进程     | 仅主工作台           |

- 全部用 `defineIpcCall` 加 Zod，主进程按 `sender.id` 校验。音频块上限：上行 100ms，下行 200ms。
- 控制栏视图有独立的 `src/preload/voice-bar.ts`，只有取快照、发命令和订阅三个函数。
- 事件登记到 `docs/architecture/ipc-contract-convergence.md` 对应的库存门禁。

### 8.2 识别与朗读的扩展

```ts
// src/shared/voice-input.ts：start 增加可选参数，旧调用不变
export interface VoiceStartOptions {
  purpose?: 'composer' | 'voice-bar'
  /** 名称候选，由主进程清洗；最多 100 条。 */
  lexicon?: string[]
}

// src/shared/local-tts.ts：TtsSource.kind 增加 'announcement'
```

`AsrEngine.reset` 增加 `{ hotwords?: string; endSilenceMs?: 450 | 700 }`。

### 8.3 设置与本机状态

`AppSettings` 和声明式文件的 `voiceInput` 段新增：

| 键                      | 默认         | 界面名称                           |
| ----------------------- | ------------ | ---------------------------------- |
| `voiceBarSize`          | `'compact'`  | 控制栏尺寸（紧凑 44px／宽松 52px） |
| `voiceBarMode`          | `'off'`      | 语音（总开关）与自动播报           |
| `voiceBarLastOnMode`    | `'announce'` | 不显示，重新打开时恢复上次状态     |
| `voiceLockBuiltinAudio` | `true`       | 优先使用本机麦克风与扬声器         |
| `voiceRealtimeProvider` | `'qwen'`     | 实时对话模型                       |
| `voiceRealtimeModels`   | 各家默认     | 模型 ID（高级）                    |
| `voiceRealtimeMetrics`  | `false`      | 显示延迟指标                       |

声明式 schema 是 `.strict()`。旧文件缺少新键时必须仍能加载，要有旧文件样例测试。凭证、同意、叫法和坐标不进声明式文件。

```ts
// {userData}/voice-bar-state.json，原子写入，权限 0600
interface VoiceBarStateFile {
  schemaVersion: 1
  accounts: Record<
    string,
    {
      position: { mode: 'anchored' } | { mode: 'free'; xRatio: number; yRatio: number }
      /** 用户确认过的项目叫法，最多 100 条。 */
      aliases: { alias: string; target: ProjectRef; createdAt: string }[]
      consents: Partial<Record<VoiceRealtimeProvider, { version: number; grantedAt: string }>>
    }
  >
  pendingDraft: { target: VoiceSessionRef; text: string; createdAt: string } | null
}
```

### 8.4 顶栏入口与控制栏样式

实际顺序是 `WechatEntry → 记忆｜设置｜账号 → ProjectBotTopbarEntry → .app-topbar-agent-actions`（以 `main` 的 `App.tsx` 为准）。

**落位**：放在 `ProjectBotTopbarEntry` 与 `.app-topbar-agent-actions` 之间。它属于操作类入口，靠近会话操作，不塞进“记忆、设置与账号”分组。

- 组件 `VoiceBarTopbarEntry`，类名 `app-topbar-icon app-topbar-panel app-topbar-voice`。与相邻 Bot 按钮同规格：高 24px、圆角 6px、图标 14px、文字「语音」12px／500，左外边距 4px。
- 点击在“关闭”和“上次的打开状态”之间切换。用 `aria-pressed` 表示已打开，静音待命时图标加一道斜线，沿用现有选中样式。录音或实时对话中，图标旁显示 4px 单色圆点，`aria-label` 同步说明。
- ≤1100px 时隐藏文字，加入现有媒体查询（`main.css:1346`）。
- **必须把 `.app-topbar-voice` 加入 `App.tsx:634` 的排除列表**。否则在设置、记忆或微信页点它，会先被顶栏的捕获处理带回工作台。
- 底栏同步增加「语音」入口，放在朗读旁，显示当前状态，与顶栏写同一个值。顶栏右键菜单接入统一上下文菜单，提供静音、唤出并开麦、归位和关闭。
- 命令 `voiceBar.toggle` 默认 `⌘⌥V`，`voiceBar.talk`（唤出并开麦）默认 `⌘⌥⇧V`，都只在 macOS 预置。Studio 不在前台时不响应，本期不注册系统级快捷键。不用 `⌘⇧M`（已是输入框听写）和 `⌘⇧V`（常用作无格式粘贴）。Windows 的 `Ctrl+Alt` 与 AltGr 冲突，留空让用户自配。

控制栏从左到右：六点握把、麦克风、状态与单行字幕、目标或选项、计时（`tabular-nums`）、「实时对话」、「结束」、静音播报图标、关闭图标。「结束」只结束本次说话，关闭图标才关掉语音。44px 档圆角 8px，52px 档圆角 12px。3 秒核对用底部 2px 细线，`prefers-reduced-motion` 时改为秒数。图标进入现有 `Icons.tsx`，用 `currentColor`。

## 9. ADR

**需要新增，用户已确认。** 全文见 [adr-draft.md](./adr-draft.md)。原因有两个：ADR 0062 禁止用“独立白名单”给 Agent 降权，语音模型只有五个工具，必须写明它不是 Agent；第三方实时音频是新的数据出口。

编号在合入 `main` 时再取。`main` 已用到 0107，现在写死会撞号。Stage 3 接入第三方音频前必须合入。

## 10. 风险与降级

| 风险                   | 降级                                                           |
| ---------------------- | -------------------------------------------------------------- |
| 小视图创建失败或崩溃   | 重建一次。仍失败则结束录音和连接，顶栏提示，工作台不受影响     |
| 热词或 beam 退化       | 关闭热词，保留名称纠偏                                         |
| 回声导致自己打断自己   | 提高阈值，再退为点按打断                                       |
| 供应商协议变化         | 该家标为不可用，其余两家和 1 档不受影响                        |
| 连接失败               | 不自动切换供应商，不静默重连计费。已说内容存草稿               |
| 内存紧张               | 识别约 590MB、朗读约 600MB。开始识别时卸载保温中的朗读引擎     |
| 切换项目时页面短暂卡顿 | 音频在队列里等待，不丢弃。下行先缓冲 200ms，实测断音时长后再调 |

**隐私文案必须同步改**：`electron-builder.yml:118` 的麦克风说明写着“不保存、不上传”。2 档上线后这句话不再成立，须改为区分本机识别与经同意的实时对话。

## 11. 决定记录

| 编号 | 问题                                         | 结论                                                                                  |
| ---- | -------------------------------------------- | ------------------------------------------------------------------------------------- |
| Q1   | 豆包协议                                     | **已定**：按 3.0 的 JSON 协议做                                                       |
| Q2   | OpenAI 默认模型                              | **已定**：`gpt-realtime-2.1`，保留手填                                                |
| Q3   | 面板材质                                     | **已定**：近乎不透明，不做真实毛玻璃                                                  |
| Q4   | 2 档下发                                     | **已定**：同样保留 3 秒核对                                                           |
| Q5   | 新增 ADR                                     | **已定**：新增。全文已补齐，合入时取号                                                |
| Q6   | 界面原型由 agy 出，还是豁免                  | **已定**：用户已确认 agy 的 v2 原型，归档于 [prototype.html](./prototype.html)        |
| Q7   | 2 档改为五个元工具，取代原来的七个           | **已定**：采用，并遵守四条边界，见 [kickoff-review.md](./kickoff-review.md) 第 4.2 节 |
| Q8   | 语音让完全访问会话做推送、部署时是否额外拦截 | **已按总表定**：不额外拦截，走 L2 的 3 秒核对并醒目标注                               |
| Q9   | 账目金额、微信、记忆是否允许 2 档朗读        | **已定**：只打开页面，不传云端                                                        |
| Q10  | 命令分类与分级                               | **已定**：7 类 × L0–L3，见 [command-gap-analysis.md](./command-gap-analysis.md)       |
| Q11  | 语音停止当前回合用 L1 还是 L2                | **已定**：L1，仅在整句命中且目标唯一时立即执行。语音拒绝审批仍为 L2                   |
| Q12  | 控制栏是否显示 L0–L3                         | **已定**：不显示。界面只用中文状态与提示，级别仅用于代码和文档                        |
