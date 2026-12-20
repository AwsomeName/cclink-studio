# KiCad 原理图编辑器

> 决策：[ADR 0054](../decisions/0054-kicad-as-engine-studio-owns-windows.md)（accepted）
> 产品逻辑与分期：[kicad-native-design-2026-12-12](../design/kicad-native-design-2026-12-12/product-logic.md)

## 用户现在能做什么

- 文件树点 `.kicad_sch`：Studio 自己画出原理图（不经过 KiCad 窗口）；“对照 KiCad 出图”叠加 KiCad 对已保存文件的出图，核对画法。
- 点器件：右侧属性栏显示并可修改位号、值、封装、数据手册、自定义字段、DNP / 进 BOM / 进电路板，列出引脚 → 网络；点导线高亮整个网络，包括同页同一段总线上两套局部向量名的对应局部成员（如 `D[0..3]` 与 `X[0..3]` 的 D0 和 X0）；⌘F 搜位号、值、网络。
- 拖动（按 1.27 mm 格点）= KiCad 的“拖动”（G）：连在引脚上的导线跟着走，原来横平竖直的导线保持方向并补一段拐线；引脚直接贴在别的器件引脚上时补一段导线保持连接；落在移动点上的连接点、标签、不连接标记一起移动。按住 ⌘ 拖动 = KiCad 的“移动”（M），只动对象、导线不跟。R 旋转、Y 镜像、Delete 删除、⌘Z / ⌘⇧Z 撤销重做。Agent 的 `move` 同样默认导线跟随，`detach: true` 时只移动。
- ⌘S 保存：KiCad 先在后台读取修改后的文本，能读才写盘；保存后自动跑 ERC，点一条问题跳到图上。
- Agent 用 `schematic_edit` 改图：改动进入同一份打开的原理图，画布标出新增 / 修改 / 删除，自动跳到第一处，“全部保留 / 全部撤销”；不写盘，由用户保存。
- 其他程序（包括 Agent 直接写文件）改了文件：没有未保存修改或待处理冲突时，自动载入并标为待审阅。有未保存修改时只提示，由用户选择载入或覆盖。保存写入后若回读到其他内容，Studio 会提示冲突，保留本地修改与撤销记录。冲突期间按 ⌘Z 撤销到上次保存的内容，再切回窗口触发磁盘检查，仍可按 ⌘⇧Z 重做本地修改。重新加载后可按 ⌘Z 找回本地修改，按 ⌘⇧Z 回到磁盘版本。
- **MVP-2 设计**：按 A 打开元件库（本工程符号库 + 本机 KiCad 自带的 224 个库，Studio 绘制预览，常用 GND/+3V3/+5V/VCC/R/C 一键选），放置时虚影跟随、R 旋转、X/Y 镜像、可连续放置，位号自动编号；W 连线（吸附引脚端点、横平竖直走线，点在引脚/导线上或双击结束，T 形接点自动加连接点）；L 加网络标签（可选全局）；Q 加不连接标记。
- `.kicad_pro` 工程页：没有原理图时“新建原理图”（默认以工程名命名，作为根图）；原理图“打开”进编辑器，电路板“查看”（查看与导出生产文件）；KiCad 只作为“后台引擎”显示。界面上不再有“用 KiCad 打开”“去 KiCad 里核对”。

## 总线、子图和工程位号（P3）

- 按 B 连续画正交总线，Z 放总线入口，R 旋转入口。用 L 给总线标记 `D[0..7]` 或 `{SDA SCL}`，给支路标记对应成员，例如 `D0` 或 `SDA`。入口是图形标记，成员名称决定分组。
- 按 S 拖出子图框，输入子图名和相对文件名，选择新建或引用。新建会在磁盘创建空白文件，框和后续设计改动由用户保存。双击框进入指定实例，点面包屑或“上一层”返回；没有选中对象时也可以按 Backspace。
- 在子图中按 H 放层级标签，引用该页的框自动加入对应引脚。已有文件的标签及引脚差异显示在父图属性栏，可点“导入层级标签”补齐。选中导线可查跨页引脚。ERC 在工程副本上检查，并显示当前实例的问题。
- 放器件会检查整个工程。相同文件引用两次，使用 KiCad 原生实例路径分别存储位号。点“重新编号（全工程）”后，各页按同一步撤销或重做；保存时逐个保存标记为已修改的页。跨页操作之后若又在另一页编辑，先撤销该页较新的操作。
- Agent 的 `schematic_read` 返回实例路径，`schematic_edit` 可指定 `root`、`instance`。多实例编辑必须明确目标实例。

联动撤销后，若任一页另作编辑、载入磁盘的新内容或丢弃文档，其他页会同步移除依赖旧分支的重做项。此前仍可执行的本页重做项保留。撤销待审阅的 Agent 修改再重做时，父子页恢复同一组审阅，可在任一页点“全部撤销”。已明确保留的修改不会重新进入审阅。

### 可重复的验收动作

打开 `scripts/fixtures/kicad-editing-regressions/alias.kicad_sch`，分别点选 R1 两端的导线。2026-12-19 的真实应用回归中，局部 D0 和 X0 两侧均高亮 R1.1、R1.2，KiCad 10.0.8 网表名称为 `/D0`。向量同序号不能直接合并不同的全局网络。单页高亮和工程网络按同一套作用域规则处理。

打开同目录的 `scopes.kicad_sch`，依次点选 R1、R2 的四根导线。两只电阻的 1 脚应同属 D0，2 脚同属 X0。把 R1 的 X0 改为局部标签后，两只电阻的 2 脚应同属局部 `/D0`，与 1 脚的全局 `D0` 分开。向量同级名称排序区分大小写，不随系统语言变化。用 `node scripts/kicad-p3-smoke.mjs` 对照 KiCad 导出的网表。

| R1.1 标签 | R1.2 标签 | KiCad 网表中的两个引脚 | Studio 高亮 |
| --------- | --------- | ---------------------- | ----------- |
| 全局 D0   | 全局 X0   | `D0`、`X0`             | 分别高亮    |
| 全局 D0   | 局部 X0   | `D0`、`/D0`            | 分别高亮    |
| 局部 D0   | 全局 X0   | 均为 `X0`              | 一起高亮    |

单页属性栏省略本页路径前缀，区分同名网络时请看高亮和引脚列表。用 `node scripts/kicad-p3-smoke.mjs` 复验，双全局标签样例的 ERC 为 0 错误。

在空白根图放 R1，以 S 新建 `memory.kicad_sch`，再引用一次。双击进入，放一个电阻，分别在两个实例中查看 R2、R3。用 H 和 L 命名向量、组总线及成员，在父图接到两组子图引脚。改位号后执行全工程重新编号，再撤销、重做并保存各页。选中父图导线核对两实例的引脚，再运行 ERC。

`node scripts/kicad-p3-smoke.mjs` 在真实 Studio 里执行以上鼠标和键盘操作。KiCad 10.0.8 的两组网表引脚分别为 R1.1/R2.1/R3.1 和 R1.2/R2.2/R3.2，与 Studio 相同，整工程 ERC 为 0 错误。脚本另在磁盘副本中加入一个 READY 层级标签，父图显示“框上缺少引脚”，点击导入后得到对应的原生引脚。设置 `KICAD_CLI` 后运行 `src/main/eda/kicad-sheet-project.test.ts` 还会逐网比较仓库中的 pic_programmer 和 video 层级工程。上述样本未覆盖所有第三方工程。

## 还不能做

电路板的绕行、推挤和走线拖动见[电路板编辑器](kicad-board-editor.md)。P4 回归覆盖了原理图编辑、设计及 P3 层级与总线。差分对沿用原理图传入的网络名，在电路板中按 X 或 6 布线、按 T 调长度，详见同一电路板文档的 P5 真人复验。 原理图网络更新到电路板后，可按网或器件范围自动布线；固定引擎、审阅与 DRC 验收见同一文档的 P6 小节。

DNP 器件的灰显打叉画法尚未实现。层级工程需要能够读取其引用的子图。引用丢失、循环或超出工程目录时，工程连通和编号会报告具体错误。

## 实现

| 层            | 位置                                                                          | 职责                                                                                                                                                                 |
| ------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 共享（纯 TS） | `src/shared/eda/`                                                             | 无损 S 表达式读写（`sexpr.ts`）、原理图模型、KiCad 坐标变换、连通性、编辑操作、绘制图元、改动对比、点选                                                              |
| 主进程        | `src/main/eda/kicad-document-service.ts`                                      | 打开文档的唯一所有者：当前文本、已保存基线、撤销历史、待审阅改动、外部改动检测；保存前调 KiCad 校验                                                                  |
| 主进程        | `src/main/kicad/kicad-cli.ts`                                                 | `checkSchematic`（导出网表即校验）、`ercSchematic`；都在临时副本上运行，副本含工程内的符号库和封装库                                                                 |
| 元件库        | `src/main/eda/kicad-symbol-library.ts`                                        | 本工程 sym-lib-table（仅工程目录内的库）+ KiCad 自带库；文本扫描建索引，取用时完整解析并展开 `extends`                                                               |
| 新增对象      | `src/shared/eda/kicad-schematic-create.ts`                                    | 放置器件（库定义嵌入 `lib_symbols`、字段按符号变换落位、实例路径与工程名）、两点一段的导线与自动连接点、标签、不连接标记、空白原理图                                 |
| Agent 工具    | `src/main/mcp/modules/eda/`                                                   | `schematic_read`、`schematic_edit`（含 place_symbol / add_wire / add_label / add_no_connect）、`schematic_search_symbols`、`schematic_create`、`workbench_open_file` |
| IPC           | `src/shared/ipc/eda*.ts`、`src/preload/eda-api.ts`、`src/main/eda/eda-ipc.ts` | Zod 校验的文档操作；`eda:documentChanged`、`eda:openFileRequest` 两个推送                                                                                            |
| 界面          | `src/renderer/src/features/eda/`                                              | 画布、属性栏、检查栏、审阅条；⌘S / ⌘F 走 `workbench.save` / `workbench.find`                                                                                         |

规则来源与核对：

- 符号变换（先旋转后镜像）、全局电源规则（`power_in` 且隐藏或在电源符号上）、标签与连接点可连到导线中段而引脚和导线端点只在端点相连——都用 `kicad-cli sch export netlist` 在 KiCad 10.0.8 自带的 16 个示例工程上逐网比对确定（`src/shared/eda/kicad-netlist-parity.test.ts`，设置 `KICAD_DEMOS`、`KICAD_CLI` 运行）。
- 从空白原理图放入 KiCad 自带库的器件（含 `extends` 派生符号）、连线、带 `/` 的标签、电源符号和不连接标记后，KiCad 能读，网表分组与 Studio 一致，连好的器件 ERC 无未连接（`src/main/eda/kicad-schematic-build.test.ts`）。
- 放置器件的库定义只由主进程按 libId 从库里读取，界面和 Agent 传来的符号文本一律不用。
- KiCad 由 Studio 一键安装、从未打开过图形界面时没有全局库表，`kicad-cli` 会把每个库都报成缺失；此时 Studio 运行 `kicad-cli` 用自己维护的配置目录（系统临时目录下 `cclink-kicad-config`，内含 KiCad 模板里的 sym-lib-table / fp-lib-table），不动用户自己的 KiCad 配置。`pic_programmer` 的假警告由 44 条降为 0。
- 写回只替换改动的原子：改值只动值字符串；四次旋转回到原字节；镜像增删独立一行；KiCad 能读回编辑后的文件且网络归属与 Studio 一致（`kicad-schematic-edit.test.ts`）。
- 文字用无衬线字体近似 KiCad 笔画字体，字宽有差异，几何位置一致；用“对照 KiCad 出图”核对。

失败降级：没装 KiCad 时查看、编辑、保存可用，保存标“未经 KiCad 校验”，检查栏给出与组件管理相同的安装卡片；Studio 读不了的文件回退到 KiCad 出图的只读预览并说明原因。

## 验证

- 在子图添加 CLK 层级标签并同步父图引脚。从父图撤销，在子图另加普通标签，再撤销普通标签。子图仍可重做普通标签，父图不再提供旧 CLK 的重做。用磁盘替换子页复验同一分支失效行为。`kicad-document-service.test.ts` 还覆盖跨页审阅恢复，以及普通保存和强制覆盖在校验、写入、回读期间发生编辑、撤销或外部替换的 18 种时序。

- 单元测试：`src/shared/eda/*.test.ts`、`src/main/eda/kicad-document-service.test.ts`、`src/main/mcp/modules/eda/index.test.ts`、`src/main/kicad/kicad-cli.test.ts`。
- 真实应用验收：`node scripts/kicad-schematic-design-smoke.mjs [--agent]`（MVP-2，空工程起步）；`node scripts/kicad-schematic-editor-smoke.mjs <KiCad DMG 里的 demos 目录> [--agent]`（MVP-1），隔离用户配置的真实 Electron，示例工程复制到 `.cache/` 下的临时工作区，结束即删除。

## 真实应用验收（2026-12-12，KiCad 10.0.8，开发版 Electron，样本 `pic_programmer`）

18 项通过：工程页（无外跳入口、引擎就绪）→ 打开进编辑器 → 对照 KiCad 出图 → 滚轮缩放与适应 → 点选 R1 显示字段与引脚网络 → 点导线显示网络 → ⌘F 定位 R12 → 改 R1 值为 4.7k → 拖动 R2 → 旋转 C1 后撤销 → ⌘S 保存且“KiCad 10.0.8 校验通过” → 保存后 ERC → KiCad 读回文件、R1 值为 4.7k、整份文件只变 7 行 → 点 ERC 条目定位 → 外部改文件被载入并标为待审阅 → 有未保存修改时外部改文件只提示、磁盘内容不被覆盖 → 真实 Agent（本机 Codex）用 `schematic_edit` 把 C3 改为 100nF、R3 标 DNP，画布显示“Agent 改了 2 处 · 未保存”并跳到改动处，磁盘未写，“全部撤销”后恢复 → 其他设计文件哈希不变。

未覆盖：用户自己的真实 KiCad 工程（ring 工程不在本机）；没装 KiCad 时的界面只有单元测试，未在真实应用中卸载 KiCad 验证；大图（数千器件）的拖动流畅度未测。

## 真实应用验收：MVP-2（2026-12-12，KiCad 10.0.8，开发版 Electron）

样本：只有 `ring.kicad_pro`（KiCad 自带模板）的空工程，模拟 ring 的现状。9 项通过：

工程页“新建原理图”默认名 ring 并打开 → 元件库搜 resistor / capacitor / gnd / +3v3，预览后放置 R1、C1、#PWR1、#PWR2 → W 连线 +3V3→R1、R1→C1、C1→GND（点在目标引脚上自动结束）→ L 在 R1–C1 导线上加 VOUT → 再放 R2 并用 Q 给一端加不连接 → ⌘S“KiCad 10.0.8 校验通过”并跑 ERC → KiCad 网表：`/VOUT` 含 R1.2、C1.1，`+3V3` 含 R1.1，`GND` 含 C1.2，没有 `R?` → 真实 Agent（本机 Codex）用 `schematic_search_symbols`、`schematic_read`、`schematic_edit` 加出 +3V3 → 1 kΩ R3 → LED D1 → GND，画布显示“Agent 改了 7 处 · 未保存”，磁盘未写；全部保留并保存后 KiCad 网表确认 D1 两脚各接 2 个节点 → 工程目录里除 Studio 自身的隐藏元数据外只有 `ring.kicad_pro` / `ring.kicad_sch`。两次真实 Agent 运行都画出了正确的指示灯支路。

ERC 剩下的是真实设计问题（电源输入缺 PWR_FLAG 驱动、R2 一端未接），与 KiCad 自己的判断一致。
