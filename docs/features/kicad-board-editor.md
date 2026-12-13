# KiCad 电路板编辑器（MVP-3 摆放与从原理图更新 + MVP-4 布线与铺铜）

> 决策：[ADR 0054](../decisions/0054-kicad-as-engine-studio-owns-windows.md)（proposed）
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
- **旧格式电路板（P1）**：KiCad 9 及更早格式（编号网络表）的板，从原理图更新、布线、铺铜、填充都按文件原有写法写网络（新网络追加编号声明），不改变文件格式。工具栏“升级到 KiCad 10 格式”由 KiCad 在临时副本上整体改写，作为一步可撤销的修改，⌘S 才写盘；不会自动升级。
- Agent：`board_read`（封装、焊盘网络与坐标、板框、飞线）、`board_edit`（移动、旋转、换面、改位号/值、删除、加板框）、`board_update_from_schematic`、`board_create`、`board_fill_zones`；`board_edit` 还能布线（route：按层给点和过孔）和铺铜（add_zone）。改动标在图上等你审阅，不写盘。

## 还不能做

布线时实时避让和间距约束（推挤布线）——间距由保存后 KiCad 的 DRC 检查（P2/P4）；拖动封装时连着的走线跟随（P2）；差分对、长度匹配（P5）；自动布线（P6）；覆铜挖空（覆铜内部开孔，目前用禁布区代替）；对照 KiCad 出图（KiCad 的电路板 SVG 只裁出板子区域，坐标无法与 Studio 画布对齐）。分期见 [kicad-pro-editing-2026-12-13](../design/kicad-pro-editing-2026-12-13/product-logic.md)。

## 实现

| 层           | 位置                                                                         | 职责                                                                                                                                                                                                                                        |
| ------------ | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 模型         | `src/shared/eda/kicad-pcb.ts`                                                | 封装（局部坐标、绝对角度的焊盘和文字）、走线、过孔、覆铜、板图形；两种网络写法（KiCad 10 的 `(net "GND")` 与旧版网络表）                                                                                                                    |
| 几何 / 连通  | `kicad-pcb-geometry.ts`、`kicad-pcb-connectivity.ts`                         | 封装放置变换；同网铜皮按锚点（走线端带半宽、过孔、焊盘）和覆铜岛（热焊盘连接筋）连通，飞线为各簇最近焊盘的最小生成树；覆铜点判定按横带建边索引                                                                                              |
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

- **增量解析**（`IncrementalBoardParser`，`kicad-pcb.ts`）：新旧文本从两头比出改动范围，只重新解析范围内的顶层对象（封装、走线、覆铜……），之前的对象原样保留，之后的对象只平移字节偏移；未改动对象的模型也保留。根的头部或结尾括号被改、或范围内解析失败时退回整板解析。改动范围单独复制成小字符串再解析，否则保留下来的节点会一直引用每一版 85 MB 全文。与整板解析逐字节一致由 `kicad-pcb-incremental.test.ts` 保证（各类编辑、400 次随机改字符、KiCad 全部 18 块示例板）。
- **主进程**：每块打开的电路板在第一次编辑时建一棵树，之后编辑和 Agent 的读板/改板都走增量；所以首次编辑多出约 1 秒。
- **传输**：视图声明自己持有的版本（编辑带 `patch: true`、轮询、撤销/重做带版本号）时，主进程只发改动片段（`kicad-snapshot-patch.ts`），审阅基线没变也不再重发；视图拼不上就退回取整份。文件大小和修改时间没变时轮询不读盘、不传输。
- **绘制与连通**：绘制结果、画布图元准备、连通导体和“导体落在哪些覆铜里”都按对象缓存；编辑后画布只重画改动对象所在区域（其余像素不动，边缘抗锯齿的邻近对象一并重画）。整板改用 Canvas；拖动封装松手后立即画在新位置。

已知限制：

- 85 MB 的板解析后的树在主进程和界面各约 1.8 GB 内存（主进程的树在首次编辑时才建，关闭文档时释放）；这是整板解析就有的占用，没有压缩节点结构。文件达到 20 MB 时，状态栏用黄字提示预计占用（按实测约为文件大小的 21 倍一份，悬停看说明和界面当前 JS 内存），见 `boardMemoryHint`。
- 打开大板仍是一次整板解析（约 4.5 秒），期间界面不响应；把解析移出界面线程需要另做。
- 改动范围很大的操作（从原理图更新、填充覆铜、一次改很多封装）仍接近整板解析的耗时。

## 真实应用验收：MVP-4（2026-12-13，KiCad 10.0.8，开发版 Electron）

`node scripts/kicad-board-routing-smoke.mjs [--agent]`：先通过 Studio 自己的 IPC 搭出 ring 小工程（原理图：+3V3 → 1 kΩ R1 → LED D1 → GND，加 100 nF C1；新建电路板、板框、从原理图更新、摆放），然后全部用鼠标键盘在电路板编辑器里完成。7 项通过：

X 布线 R1.2 → D1.2（绕到器件上方，点到目标焊盘自动结束）→ GND 两个焊盘各拉一段线、V 打过孔换到底层 → “铺铜”选 GND / B.Cu，KiCad 填充后 GND 经覆铜连通 → 真实 Agent（本机 Codex）用 `board_read` + `board_edit`（route）在 F.Cu 上用 45° 走线连好 +3V3，再用 `board_fill_zones` 重填覆铜，画布“Agent 改了 2 处 · 未保存”，全部保留 → Studio 飞线 0 → ⌘S“KiCad 10.0.8 校验通过”，DRC“0 错误 · 0 未连接 · 0 与原理图不一致”，KiCad 在副本上独立复核结果相同。

不带 `--agent` 时 +3V3 由鼠标布线，6 项通过。MVP-1（17）、MVP-2（8）、MVP-3（6）回归通过。Agent 运行中有一次 `editor_read`（Markdown 编辑器工具）空参数超时，是 Agent 试错，与电路板工具无关。
