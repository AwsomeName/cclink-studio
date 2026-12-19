# KiCad 电路板编辑器（MVP-3 摆放与从原理图更新 + MVP-4 布线与铺铜）

> 决策：[ADR 0054](../decisions/0054-kicad-as-engine-studio-owns-windows.md)（accepted）
> 产品逻辑与分期：[kicad-native-design-2026-12-12](../design/kicad-native-design-2026-12-12/product-logic.md)
> 原理图部分：[kicad-schematic-editor.md](kicad-schematic-editor.md)

## 用户现在能做什么

- `.kicad_pro` 工程页“新建电路板”（默认与工程同名），或在文件树点 `.kicad_pcb`：Studio 自己画出电路板（铜层、焊盘、过孔、覆铜、丝印、板框），右侧按组开关图层，白色细线是飞线。
- “板框”：输入宽 × 高（mm），在 Edge.Cuts 层画矩形板框。
- “从原理图更新”：按同名根原理图的**已保存版本**，从本工程封装库和本机 KiCad 封装库加上缺少的封装（按实际外形排在板框下方，不重叠），更新位号、值和原理图字段，给每个焊盘设网络。顶部摘要列出新增、更新和需要你决定的事（原理图里删掉的封装保留不删；封装名变了不自动更换；没填封装的器件跳过）。
- 摆放：点选封装看位号、值、封装名、面、坐标、焊盘 → 网络；拖动移动（0.1 mm 格点）、R 旋转 90°、F 换面、Delete 删除，⌘Z / ⌘⇧Z 撤销重做，⌘F 搜位号或值，位号和值可直接改。
- ⌘S 保存：KiCad 先在后台读取修改后的文本，能读才写盘；保存后自动跑 DRC，并与原理图做一致性检查，结果列在检查栏（规则、未连接、与原理图不一致），点一条定位到板上。
- “导出生产文件”：沿用已有导出（Gerber/钻孔 zip、BOM、坐标、DRC 报告），需先保存。
- **布线（MVP-4）**：X 进入布线，从焊盘、走线或过孔开始（沿用它的网络；单面焊盘决定起始层），点击拐点自动走 90°+45°，吸附焊盘中心和走线端点，点到同网络的焊盘或走线端点自动结束；V 在当前点打过孔并换层；Backspace 退回，Enter/双击/Esc 结束。工具栏选布线层和线宽（默认 0.25 mm），过孔 0.6/0.3 mm。走线、过孔、覆铜都可以点选后 Delete 删除。
- **铺铜（MVP-4）**：“铺铜”选网络和层，按板框（内缩 0.5 mm）建覆铜区域，随即由 KiCad 在后台计算填充（`kicad-cli pcb drc --refill-zones --save-board`，在临时副本上），只把填充后的覆铜节点写回 Studio 的文档；移动器件或改走线后点“填充覆铜”重算。
- **任意形状覆铜与禁布区（P1）**：“铺铜”里选“覆铜”或“禁布区”，“在板上画”：点顶点画多边形（默认 45° 约束，按住 ⇧ 自由角度），点回起点、双击或 Enter 闭合，Backspace 删上一个顶点。覆铜画完由 KiCad 填充；禁布区按 KiCad 的 rule area 写入（可勾选禁走线/禁过孔/禁铺铜/禁焊盘/禁封装），画成斜线填充。
- **任意形状板框（P1）**：“板框”里除按尺寸加矩形外，可在板上画矩形、圆、多边形、圆弧（Edge.Cuts 上的 `gr_rect`/`gr_circle`/`gr_poly`/`gr_arc`），可画多个轮廓做开孔。板框线头没接上时，断点画红圈，状态栏显示“板框未闭合：N 个断点”（与 KiCad DRC 的 invalid_outline 结论一致）。
- **改形状（P1）**：点选覆铜、禁布区或板上的图形（点在线上即选中，优先于外框覆盖该处的封装），出现顶点：拖动顶点改形状，拖动边中点加顶点，双击顶点删除；覆铜改完自动重新填充。
- **设计规则（P2）**：Studio 读 KiCad 自己的规则——工程文件里的板设置（最小间距、最小线宽、铜到板边、铜到孔）、网络类及其指派（按指派和通配符，按优先级）、`.kicad_dru` 自定义规则中能实时判断的部分（clearance、track_width，条件限 NetClass / NetName / Type / Layer 与 `&& || !`）。右侧“设计规则”面板列出这些值；读不懂的自定义规则（如 `intersectsArea`、长度、差分对）明确列为“保存后由 KiCad DRC 检查”。
- **布线冲突（P2，KiCad 的“高亮冲突”模式）**：线宽和过孔默认取所在网络的网络类（工具栏可改为固定宽度）；光标处的一段走线违反间距（与其他网络的走线、过孔、焊盘，焊盘自身间距，板边，孔，禁布区）时标红，提示条写明“与谁、实际多少、要求多少、规则来自哪里”，点击不会放下；过孔同样检查。勾选“允许违规”（KiCad 的允许违反 DRC）则只标红、允许放下。覆铜不算障碍：KiCad 会围着新铜重新填充。
- **拖动封装时走线跟随（P2）**：终点落在被拖封装焊盘上的走线跟着拉伸（两端都在则整体平移），焊盘内的过孔一起移动；拖动中预览跟随的走线；松手后检查跟随的走线，有冲突时提示并标出。按住 ⌘ 拖动只移封装。Agent 的移动同样默认带走线（`detach: true` 只移封装）。注意：移动后覆铜填充仍是旧的，需要点“填充覆铜”重算（KiCad 本身也是如此）。
- **旧格式电路板（P1）**：KiCad 9 及更早格式（编号网络表）的板，从原理图更新、布线、铺铜、填充都按文件原有写法写网络（新网络追加编号声明），不改变文件格式。工具栏“升级到 KiCad 10 格式”由 KiCad 在临时副本上整体改写，作为一步可撤销的修改，⌘S 才写盘；不会自动升级。
- Agent：`board_read`（封装、焊盘网络与坐标、板框、飞线）、`board_edit`（移动、旋转、换面、改位号/值、删除、加板框）、`board_update_from_schematic`、`board_create`、`board_fill_zones`；`board_edit` 还能布线（route：按层给点和过孔）和铺铜（add_zone）。改动标在图上等你审阅，不写盘。

## 手动绕行与推挤（P4）

按 X，从焊盘、过孔或线端起线。工具栏可选“高亮冲突 / 绕行 / 推挤”，默认推挤。高亮冲突保留 P2 的违规提示和显式“允许违规”选项。绕行沿障碍物的间距边界选路；推挤可改变其他网络的直线段、角点或过孔，金色预览显示移动的铜线和过孔。过孔移动时，所跨铜层上的相连线端一起移动。点入同网络的目标铜皮完成。Backspace 回到上一个点击时的布线和推挤状态，完成后按 ⌘Z 同时撤回新线和被推开的铜。

选中直线段，按 D，沿垂直于线段的方向移动鼠标，点击放置。两端和中途已有的 T 形接点保持连接，各接点之间用 45° 拐角移动。支路端点即使偏离主干中心线，只要线宽仍形成接触，拖动也会保留接点。拖动封装时，相连线段按当前模式避让，⌘ 拖动沿用只移封装的操作。推挤遇到焊盘、锁定或成组铜件会尝试绕行。当前实现将已有圆弧当作固定障碍，长度太短的线段、受限布局或在交互搜索预算内找不到解时会拒绝落位。填充覆铜的板在走线或移动过孔后，应先点“填充覆铜”，再保存、运行 DRC。

### 验收

运行 `node scripts/kicad-p4-smoke.mjs`。脚本复制仓库的 video 工程，去掉 20 条不同网络上的指定线段；KiCad 确认产生 20 个未连接。在 Studio 中用鼠标接回这 20 条网络，重填覆铜后保存，用独立的 KiCad 10.0.8 DRC 检查。验收同时在一块小板上用相同起终点分别绕行和推挤，检查障碍物位移并验证 D 拖动和逐字节撤销。旧格式验证在有焊盘、双层走线和通孔的板上比较落线前后的 KiCad 间距和短路报告。 2026-12-14 的整板验收中，12 条网络产生了实际推挤，KiCad 10.0.8 最终报告 0 违规、0 未连接。Jetson 85 MB 板的回归测得后续编辑到重画 531 ms。

推挤、D 拖动、T 调长和封装跟随会逐网检查原本相连的焊盘、走线和过孔是否仍在一起。推挤可能改走支路另一侧；找不到安全路径会拒绝改动。新接通一条网络不能抵消另一条网络断开。检查不依赖旧的覆铜填充结果，覆铜连接仍须重新填充后用 KiCad DRC 核对。显式删除和 ⌘ 拖动仍允许主动断开连接。

对象自身、所属组或任意上级组锁定时不能删除或改变其几何。组成员的 UUID 按数值识别，大小写不同也受保护。矩形焊盘与圆形线端按实际轮廓判断接触，靠近焊盘角点但仍有间隙的锁定线不会阻止拖动。若移动封装必须牵动锁定铜件，整次跟随会被拒绝，包括“高亮冲突”模式和 Agent 编辑。删除未锁定成员会同步清理组内引用和空组。

用 `node scripts/kicad-p5-smoke.mjs` 复验，样板位于 `scripts/fixtures/kicad-editing-regressions/`。2026-12-19 在真实 Studio 与 KiCad 10.0.8 中验证了以下操作。

- 打开 `tee.kicad_pcb`，选中主干按 D 移到支路上方，撤销、重做并保存。另在支路端点偏移 0.1 mm 的副本中按 D，原板按 T 向上调长，再分别用推挤和高亮冲突模式把 DDR1 向上拖 3 mm。每次操作后分别跑 DRC，均为 0 未连接、0 错误，撤销逐字节恢复。
- 打开 `shove-tee.kicad_pcb`，选推挤和 0.3 mm 线宽，按 X 连接 J4 两个焊盘。原来仅 S 未连接，落线后 S 与 DQ0 均布通，DRC 为 0 未连接、0 错误。
- 在锁定主干所在组的副本中，按 T、按 Delete、用高亮冲突模式拖动 DDR1 均出现锁定提示，内存和磁盘文件保持原样。

飞线、跟随和断线保护使用同一套铜箔几何，覆盖走线中段交叉和偏心接触。圆弧和圆角仍用折线近似，异形焊盘及覆铜需以重新填充后的 DRC 为准。

- 打开 `edge-pad.kicad_pcb`，分别用推挤和高亮冲突模式把 J3 向上拖 3 mm，检查 J4.1 仍与 DQ0 相连。
- 打开 `offset-via.kicad_pcb`，把 DDR1 向上拖 3 mm，检查过孔边缘与主干仍接触。若改为移动过孔使背面焊盘与主干分离，跟随编辑应被拒绝。
- 在 Jetson 示例中将 C276 向右移动 0.5 mm。两个 GND 过孔都应跟随，包括孔心在焊盘外、仅铜环接触焊盘的过孔。脚本中的 `via-rim` 样板还检查了背面走线跟随。

2026-12-20 在 Studio 中复验，以上小板的两种拖动模式均经 KiCad 10.0.8 DRC 核对，撤销逐字节恢复。Jetson 的 C276 通过增量解析与整板重读对照。

### 第三方声明与移植范围

路由几何及推挤搜索源于 KiCad 10.0.8 的 KiRouter。Copyright (C) 2013–2014 CERN，Copyright The KiCad Developers，原作者 Tomasz Wlostowski，原始许可 GPL-3.0-or-later。Studio 在 `kicad-pns-geometry.ts`、`kicad-pns.ts` 中将绕行凸包、两种绕行方向、线段推挤和过孔关节位移适配到 P2 的间距与网络类规则。上游 `pcbnew/router` 的 C++ 源文件及头文件合计 39,125 行，还包含差分对、蛇形线和 KiCad 工具界面等。Studio 使用自己的文档服务提交改动片段。[上游固定版本源代码](https://gitlab.com/kicad/code/kicad/-/tree/e432beac2668303194ba2040274f9e5efe773fc0/pcbnew/router)

## 差分对与长度匹配（P5）

按 X 后点差分焊盘，或直接按 6 选择差分对工具。在同一封装上按 KiCad 的 P/N、+/− 命名配对，网络名末尾可带数字和下划线。点击拐点，按 V 成对放置贯穿过孔，接到另一封装的同极性焊盘即完成。工具提示随鼠标显示耦合长度、未耦合长度和两线长度差。Backspace 退回上一段，Esc 取消当前差分对，⌘Z 可一次撤销整对。线宽、间距和过孔参数来自网络类，按层的差分调谐配置和自定义规则可以覆盖线宽、线间距。

打开“长度”查看网络组，点网络行定位到铜线。表内单位为 mm，越界值标红。悬停可看走线、过孔和焊盘封装内长度。选中未锁定的直线段按 T，移动鼠标拉出 45° 蛇形线，预览到目标即封顶，点击落位。可在表内给某个网络输入临时目标，清空即恢复工程约束。工程文件里的毫米范围取自匹配的 `.kicad_dru` 的 `length` 规则，可按网络类匹配。KiCad 10 的网络类引用 `tuning_profiles`，其中的阻抗值以欧姆计，逐层的线宽、差分间距和传播延时各有独立字段。[KiCad 调谐配置格式](https://gitlab.com/kicad/code/kicad/-/blob/10.0.8/common/project/tuning_profiles.cpp)

Agent 可用 `board_read(lengths: true)` 读取长度及线段 UUID，`board_edit` 的 `route_diff_pair` 和 `tune_length` 与鼠标使用相同几何、文档服务和撤销历史。调长度在原有接点之间分段生成蛇形线，保留两个端点和中途的 T 形接点，现有圆弧计入长度；直接拉蛇形线仅接受直线段。所属组或上级组锁定时会拒绝调长；可编辑组内调长时，新增线段仍属于原组。交互几何适配自 KiCad 10.0.8 的 KiRouter，Copyright (C) 2013–2014 CERN，Copyright The KiCad Developers，原始许可 GPL-3.0-or-later。[差分对](https://gitlab.com/kicad/code/kicad/-/blob/10.0.8/pcbnew/router/pns_diff_pair.cpp) · [蛇形线](https://gitlab.com/kicad/code/kicad/-/blob/10.0.8/pcbnew/router/pns_meander.cpp)

### 真人复验

1. 复制 `scripts/fixtures/kicad-tuning` 文件夹，在 Studio 打开副本的 `usb-ddr.kicad_pcb`。按 6，点左侧 USB1 的正端（10, 10），移到（32, 10.5）按 V，再点底层 USB2 的正端（55, 10）。两条 USB 线连通，⌘Z 一次撤销两条线和两个过孔，再重做。
2. 退出布线，选中 DQ0 的水平线段，按 T 后在走线旁向下移动鼠标。实时长度在 38.500 mm 停止增长；点击落位。在“长度”面板点 DQ0 可定位到铜线。按 ⌘S，查看 KiCad 的 DRC 结果。
3. 同样操作已由 `scripts/kicad-p5-smoke.mjs` 驱动真实 Electron 验收。KiCad 10.0.8 报告断线、短路、间距、差分对和长度违规均为 0。独立对照还将 USB 长度限制夹在 Studio 结果上下 0.002 mm，再分别偏移 −0.05 和 +0.05 mm，两次都由 KiCad 对两根 USB 线报错。关闭计算过孔高度，两端各 0.3 mm 的封装内长度仍保留，两根 USB 线各减少 1.580 mm。该自制示例另有 4 条未配置示例封装库的警告、1 条背面丝印未镜像的警告。

## 自动布线（P6）

打开电路板，点击“自动布线…”。对话框列出本机引擎状态、范围与可用铜层。可布全部未布网络、指定网络或选中的两个及以上器件之间的网络。“保留已有走线”默认开启。关闭后仅替换范围内允许移动的走线和过孔，锁定、成组、跨越所选器件范围的铜线继续保留。单层模式禁止新增过孔。点击“开始自动布线”后可查看引擎报告的轮次、剩余连接和布通率，也可取消。

Studio 从当前未保存版本导出 Specctra DSN，后台运行固定引擎，读取 SES 中的网络、线宽、坐标、铜层和过孔。带覆铜的板先在临时副本中用 KiCad 重填，再把走线、过孔及覆铜作为一项改动交给主进程文档服务审阅。运行中修改、重载或关闭文档会使在途结果失效。点击“全部撤销”恢复原文本，“全部保留”后可继续编辑，按 ⌘S 才写盘。布线完成后即使没有新增走线也会运行 KiCad DRC。面板显示错误、警告、未连接和间距违规数，展开详情可查看具体规则及 KiCad 原始描述。审阅栏列出新增线段、过孔和全板未布通网络数。“查看未布通”打开网络列表，点击网络可定位到一条尚未连接的飞线。面板分别显示 FreeRouting 的违规数和 KiCad 的结论，两者对违规和连接的计数单位不同。

2026-12-19 的真实应用回归在含 DQ0 线宽限制的板上自动布线。在审阅条出现后展开检查详情，可见 1 个错误、0 未连接、0 间距违规。独立检查待审阅副本得到相同的 `track_width` 错误，规则要求至少 0.25 mm，实测 0.20 mm。复验入口为 `node scripts/kicad-p6-smoke.mjs`。

### 固定版本、许可和分发

- 已批准的唯一制品是 **FreeRouting v2.6.0 macOS ARM64 原生 CLI**，官方压缩包 22,967,212 字节，SHA-256 为 `3ddca95100520dcb8390e88c6b35ea0609a33e58c4c1892cc78f37f7a645ff5e`。解包后的 Mach-O SHA-256 为 `d613acc18d9d3a2e1a0807362f24fb25eb4a6c334150f990038bb21450c5f4f0`。验收时已禁止布线进程访问网络，无需系统 Java。**升级版本需用户另行批准**，安装器只读取固定发行标签。[官方下载](https://github.com/freerouting/freerouting/releases/download/v2.6.0/freerouting-cli-2.6.0-macos-arm64.tar.gz) · [官方发行清单](https://github.com/freerouting/freerouting/releases/tag/v2.6.0)
- 上游许可为 **GPLv3**。独立组件保留许可、版权及来源说明。与组件在同一发行位置提供 `freerouting-2.6.0-corresponding-source.tar.gz`，供用户取得对应版本的完整源码、依赖许可与构建说明，包含生成该版本组件所用的包装脚本。安装器要求同一固定标签中存在对应源码资产。[许可证](https://github.com/freerouting/freerouting/blob/v2.6.0/LICENSE) · [固定版本源码](https://github.com/freerouting/freerouting/tree/v2.6.0)
- 官方 CLI 只有 ad-hoc 签名，没有发布者 Team ID。也检查了同版 [官方桌面 DMG](https://github.com/freerouting/freerouting/releases/download/v2.6.0/freerouting-2.6.0-macos-arm64.dmg)，实测 SHA-256 为 `59b70a88b5ef5ce692842292efad9620def72803137f170405ed95208ca395bb`，包含 JAR 和 Java 运行时，应用同样只有 ad-hoc 签名，Gatekeeper 返回 rejected。[上游 macOS 打包脚本](https://github.com/freerouting/freerouting/blob/v2.6.0/scripts/build/create-distribution-macos-arm64.sh)
- 产品采用 **CCLink 独立签名和公证**。受保护的临时 macOS runner 按官方哈希核验 CLI，使用 CCLink Developer ID（Team `H4NAWHF52C`）为后台应用签名，对应用及 DMG 分别公证并装订票据。组件标识、版本和上游哈希写入签名覆盖的 Info.plist。准备入口为 `scripts/kicad-prepare-freerouting-component.sh`。Studio 安装包不内置 FreeRouting。用户点击安装后，共用组件安装器按固定标签 `freerouting-v2.6.0-macos-arm64` 读取独立 DMG 的精确长度和 SHA-256，校验签名和公证后放到 `~/Applications/CCLink FreeRouting 2.6.0.app`。该标签须是不可变稳定发行，避免同版本被替换。布线子进程禁用网络并关闭遥测。
- **分发状态**：实际对外发布另行授权。本轮尚无公开的 CCLink 签名组件，正式应用的一键安装会提示组件尚未公开。真实应用的功能验收在隔离开发版使用逐字节核验过的官方 CLI；正式应用仅使用通过 CCLink 发布者校验的组件。

### 真人复验

1. 在 `pic_programmer` 工程副本中去除原有 370 段走线、6 个过孔。打开自动布线面板，选择全部网络、F.Cu 和 B.Cu。先启动并取消，检查文件没有改动。
2. 单选网络 `Net-(C5-Pad1)`，仅允许 F.Cu，完成后检查新增线段的网络和层。点“全部撤销”。再选择“选中的器件之间”，指定 R10 与 C5，重复检查。
3. 切回全板双层，开始布线，在审阅栏点“全部撤销”检查文件与起点逐字节一致。再次运行，检查布通率、KiCad DRC，点“全部保留”后保存。自动验收入口为 `node scripts/kicad-p6-smoke.mjs`，从官方 Release 获取测试引擎，也可通过 `FREEROUTING_TEST_ARCHIVE` 指定相同哈希的本地缓存。
4. 真实 Electron 验收中，FreeRouting 报告的待连项从 123 降至 0，布通率 100%，引擎另报 1 项违规。独立运行 KiCad 10.0.8 DRC，未连接从 86 项降至 0，保存后的间距违规与短路均为 0。验收副本布线前后各有 41 条相同类型的示例封装库警告。铜层文字按外包区域避让，复杂板上可能比逐笔画绕行占用更多空间。当前自定义焊盘支持填充多边形图元，其他未支持的自定义图元会中止导出并提示原因。

## 还不能做

覆铜挖空（覆铜内部开孔，目前用禁布区代替）；对照 KiCad 出图（KiCad 的电路板 SVG 只裁出板子区域，坐标无法与 Studio 画布对齐）。分期见 [kicad-pro-editing-2026-12-13](../design/kicad-pro-editing-2026-12-13/product-logic.md)。

## 实现

| 层           | 位置                                                                         | 职责                                                                                                                                                                                                                                        |
| ------------ | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 模型         | `src/shared/eda/kicad-pcb.ts`                                                | 封装（局部坐标、绝对角度的焊盘和文字）、走线、过孔、覆铜、板图形；两种网络写法（KiCad 10 的 `(net "GND")` 与旧版网络表）                                                                                                                    |
| 几何 / 连通  | `kicad-pcb-geometry.ts`、`kicad-pcb-connectivity.ts`                         | 封装放置变换；同层同网走线、过孔、焊盘按铜箔重叠判定，覆铜岛检查热焊盘连接筋，飞线为各簇最近焊盘的最小生成树；覆铜点判定按横带建边索引                                                                                                      |
| 绘制         | `kicad-pcb-render.ts`、`features/eda/BoardCanvas.tsx`、`BoardPrimitives.tsx` | 按层出图元，KiCad 默认配色，文字保持正向；整板画在 Canvas 上（按层排序、10 mm 网格裁剪、小于 0.5 像素的图元和小于 3 像素的文字不画），大板缩放/平移时先变换上一帧位图、停下 160 ms 后重画；选中、拖动、审阅、布线和 DRC 标记仍是 SVG 覆盖层 |
| 编辑         | `kicad-pcb-edit.ts`                                                          | 移动、旋转（同时转焊盘与文字的绝对角度）、换面（KiCad 的上下翻转：局部 Y 与绝对角度取反、F/B 层互换、文字镜像）、字段（缺的符号字段新增为隐藏 Fab 属性）、删除、板框、空白板                                                                |
| 从原理图更新 | `kicad-board-update.ts`、`main/eda/kicad-footprint-library.ts`               | 用 `kicad-cli sch export netlist` 的结果对比电路板，计划新增封装、字段和焊盘网络；封装库只读本工程目录内和本机 KiCad 自带的 `.pretty`                                                                                                       |
| 文档所有者   | `main/eda/kicad-document-service.ts`（`KicadDocumentService`）               | 原理图和电路板共用同一个文档服务（按扩展名区分，互不接受对方的操作）；保存前 `checkBoard`，`drcBoard` 带 `--schematic-parity`                                                                                                               |
| 界面         | `features/eda/KicadBoardEditor.tsx`、`use-kicad-document.ts`                 | 画布、图层、检查栏、审阅条；文档生命周期（打开/关闭、跟随外部改动、标签未保存标记、编辑/撤销/保存/审阅）由 `useKicadDocument` 统一，原理图和电路板编辑器共用                                                                                |

## 验证

- `src/main/eda/kicad-board-route.test.ts`（设 `KICAD_CLI`）：Studio 布的走线、过孔加 KiCad 填充的 GND 覆铜，KiCad DRC 0 错误、0 未连接、0 处与原理图不一致；填充前 Studio 正确认为 GND 还差一条连接，填充后飞线为 0。

- `src/main/eda/kicad-board-build.test.ts`（设 `KICAD_CLI`）：Studio 画的原理图 → 空白板 + 板框 → 从原理图更新 → KiCad `--schematic-parity` 0 处不一致；飞线数等于 KiCad 未连接数；移动、旋转、换面后仍一致；再次更新无改动；换面两次、旋转四次回到原样。
- `src/shared/eda/kicad-pcb-parity.test.ts`（设 `KICAD_DEMOS`、`KICAD_CLI`）：KiCad 自带 18 块示例板，11 块飞线数与 KiCad DRC 未连接数完全一致；7 块有登记的小偏差（自定义焊盘、覆铜岛的边缘情况，最多 24 条），偏差变大即失败。权威结果以检查栏里 KiCad 的 DRC 为准。
- 真实应用：`node scripts/kicad-board-editor-smoke.mjs <KiCad DMG 里的 demos 目录> [--agent]`。
- P1（设 `KICAD_CLI`，部分还需 `KICAD_DEMOS`）：`kicad-pcb-old-format.test.ts` 与 `src/main/eda/kicad-old-format.test.ts`（KiCad 9 的 ecc83 示例板：补回封装、新网络、覆铜与填充都按原格式写，KiCad 读取后与原理图的不一致不增加，升级后网络不丢）；`kicad-pcb-shapes.test.ts` 与 `src/main/eda/kicad-board-shapes.test.ts`（异形板框和开孔 KiCad 接受，填充避开禁布区和开孔，断点检测与 KiCad DRC 一致）。
- P1 真实应用：`KICAD_DEMOS=<KiCad 完整 demos 目录> node scripts/kicad-p1-smoke.mjs`，用鼠标键盘画多边形板框并拖顶点、画圆弧看断点提示、画禁布区和覆铜（KiCad 填充）、保存后 KiCad DRC 无 invalid_outline、旧格式板显式升级并可撤销、原理图拖动器件后 Studio 连通与 KiCad 网表都不变。
- P2（设 `KICAD_CLI`）：`kicad-rules.test.ts`、`kicad-clearance.test.ts`；`src/main/eda/kicad-clearance-parity.test.ts`（在 pic_programmer 和 video 示例板上放约 300 段探针走线，Studio 的实时判断与 KiCad DRC 逐条一致；与覆铜的冲突、以及与别的网络铜皮直接重叠的孤立探针不比较，原因写在测试里）；`src/main/eda/kicad-board-drag.test.ts`（拖动 6 个封装带走线后 KiCad 的未连接数不变，断开移动则增加）。
- P2 真实应用：`node scripts/kicad-p2-smoke.mjs`（规则面板、网络类线宽、冲突标红并拒绝、允许违规、拖动封装走线跟随、⌘ 拖动只移封装、保存校验）。
- 大板性能：`node scripts/kicad-board-perf-smoke.mjs <demos 目录>`，在真实 Electron 里打开 jetson（85 MB）和 video（6 MB）示例板，断言打开到出图、首次编辑和之后编辑到重画（必须只重画改动区域）、滚轮缩放每帧耗时的预算，并断言空闲 9 秒内不重读、不重画、不卡帧。

## 真实应用验收（2026-12-13，KiCad 10.0.8，开发版 Electron）

样本：KiCad 自带 `pic_programmer` 去掉原电路板（含工程自带的符号库与封装库）。7 项通过：

工程页“新建电路板”默认名 pic_programmer 并打开 → 画 160 × 100 mm 板框 → 从原理图更新新增 63 个封装（含子图 pic_sockets 的器件，及工程库 `pic_programmer_fp` 里的封装），排在板框下方 → 拖 R1 进板框、R 旋转、选中 C1 按 F 换到底面 → ⌘S“KiCad 10.0.8 校验通过”，DRC“0 与原理图不一致”→ 独立用 kicad-cli 在副本上检查：一致性 0、新封装之间无占位框重叠、KiCad 未连接 125 = Studio 飞线 125 → 真实 Agent（本机 Codex）用 `board_read` + `board_edit` 把 U1/U2/U3 摆进板框左上区域，画布“Agent 改了 3 处 · 未保存”，磁盘未写。

剩下 1 个 DRC 错误是工程自带 JP1 封装内两个焊盘的间距（0.2496 mm < 0.28 mm），与摆放无关。

MVP-1（17 项）、MVP-2（8 项）真实应用验收回归通过。

大板性能（2026-12-13，开发版 Electron，`kicad-board-perf-smoke.mjs`）：

| 板                          | 打开到出图                                       | 首次编辑  | 之后每次编辑到重画     | 滚轮缩放每帧 | 空闲                           |
| --------------------------- | ------------------------------------------------ | --------- | ---------------------- | ------------ | ------------------------------ |
| jetson（85 MB，2.7 万图元） | 约 4.5 秒（原 14 秒，之后每 4 秒重读整板而卡死） | 约 1.5 秒 | 约 0.4 秒（原 6–9 秒） | 17 ms        | 不重读、不重画，最长帧约 20 ms |
| video（6 MB）               | 约 0.6 秒                                        | 约 0.2 秒 | 约 0.1 秒              | 17 ms        | 同上                           |

做法：

- **增量解析**（`IncrementalBoardParser`，`kicad-pcb.ts`）：新旧文本从两头比出改动范围，范围内再按顶层对象逐个比对，只重新解析内容变了的对象（封装、走线、覆铜……），其余对象原样保留、只平移字节偏移（拖封装带走线时改动在文件两处，中间几十 MB 不必重读）；未改动对象的模型也保留。根的头部或结尾括号被改、或范围内解析失败时退回整板解析。改动范围单独复制成小字符串再解析，否则保留下来的节点会一直引用每一版 85 MB 全文。与整板解析逐字节一致由 `kicad-pcb-incremental.test.ts` 保证（各类编辑、400 次随机改字符、KiCad 全部 18 块示例板）。
- 拖动开始时按网络筛选接点，拖动预览复用同一版电路板和选择范围的跟随关系。增加走线段及撤销时，增量解析器会比对变动前后两个位置的原文。运行 `node scripts/kicad-board-perf-smoke.mjs`，Jetson 的三个原有样本之后还会移动 101 个焊盘的 U21，验证向右移动 0.1 mm、局部重绘和相同的后续编辑耗时上限。
- **主进程**：每块打开的电路板在第一次编辑时建一棵树，之后编辑和 Agent 的读板/改板都走增量；所以首次编辑多出约 1 秒。
- **改动片段**（`text-change.ts`）：每次编辑记录实际改动的若干小片段（编辑操作本身知道改了哪几处），撤销历史和发给视图的补丁都用它们；视图声明自己持有的版本（编辑带 `patch: true`、轮询、撤销/重做带版本号）时，主进程只发这些片段（`kicad-snapshot-patch.ts`；不知道精确片段时退回首尾比较的一段），审阅基线没变也不再重发；视图拼不上就退回取整份。文件大小和修改时间没变时轮询不读盘、不传输。
- **绘制与连通**：绘制结果、画布图元准备、连通导体和“导体落在哪些覆铜里”都按对象缓存；编辑后画布只重画改动对象所在区域（其余像素不动，边缘抗锯齿的邻近对象一并重画）。整板改用 Canvas；拖动封装松手后立即画在新位置。

已知限制：

- 85 MB 的板解析后的树在主进程和界面各约 1.8 GB 内存（主进程的树在首次编辑时才建，关闭文档时释放）；这是整板解析就有的占用，没有压缩节点结构。文件达到 20 MB 时，状态栏用黄字提示预计占用（按实测约为文件大小的 21 倍一份，悬停看说明和界面当前 JS 内存），见 `boardMemoryHint`。
- 打开大板仍是一次整板解析（约 4.5 秒），期间界面不响应；把解析移出界面线程需要另做。
- 改动范围很大的操作（从原理图更新、填充覆铜、一次改很多封装）仍接近整板解析的耗时。

## 真实应用验收：MVP-4（2026-12-13，KiCad 10.0.8，开发版 Electron）

`node scripts/kicad-board-routing-smoke.mjs [--agent]`：先通过 Studio 自己的 IPC 搭出 ring 小工程（原理图：+3V3 → 1 kΩ R1 → LED D1 → GND，加 100 nF C1；新建电路板、板框、从原理图更新、摆放），然后全部用鼠标键盘在电路板编辑器里完成。7 项通过：

X 布线 R1.2 → D1.2（绕到器件上方，点到目标焊盘自动结束）→ GND 两个焊盘各拉一段线、V 打过孔换到底层 → “铺铜”选 GND / B.Cu，KiCad 填充后 GND 经覆铜连通 → 真实 Agent（本机 Codex）用 `board_read` + `board_edit`（route）在 F.Cu 上用 45° 走线连好 +3V3，再用 `board_fill_zones` 重填覆铜，画布“Agent 改了 2 处 · 未保存”，全部保留 → Studio 飞线 0 → ⌘S“KiCad 10.0.8 校验通过”，DRC“0 错误 · 0 未连接 · 0 与原理图不一致”，KiCad 在副本上独立复核结果相同。

不带 `--agent` 时 +3V3 由鼠标布线，6 项通过。MVP-1（17）、MVP-2（8）、MVP-3（6）回归通过。Agent 运行中有一次 `editor_read`（Markdown 编辑器工具）空参数超时，是 Agent 试错，与电路板工具无关。

## P3 原理图层级回归

打开同一工程的原理图可查看跨页网络并按实例编号，操作及验收见[原理图编辑器](kicad-schematic-editor.md)。电路板继续通过 KiCad 工程网表执行“从原理图更新”。本轮回归在真实 Studio 中运行电路板编辑、手动布线、P1、P2 及大板性能脚本。85 MB Jetson 板两次后续编辑到重画实测 556 和 595 ms，video 板为 123 和 128 ms。
