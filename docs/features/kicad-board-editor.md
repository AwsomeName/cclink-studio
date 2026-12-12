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
- Agent：`board_read`（封装、焊盘网络与坐标、板框、飞线）、`board_edit`（移动、旋转、换面、改位号/值、删除、加板框）、`board_update_from_schematic`、`board_create`、`board_fill_zones`；`board_edit` 还能布线（route：按层给点和过孔）和铺铜（add_zone）。改动标在图上等你审阅，不写盘。

## 还不能做

布线时实时避让和间距约束（推挤布线）——间距由保存后 KiCad 的 DRC 检查；拖动封装时导线跟随；自定义形状的覆铜区域（只能按板框铺）；差分对、长度匹配；自动布线；自定义板框形状；对照 KiCad 出图（KiCad 的电路板 SVG 只裁出板子区域，坐标无法与 Studio 画布对齐）；KiCad 9 及更早格式的电路板做“从原理图更新”（需先在 KiCad 10 中打开保存一次，查看和摆放不受影响）。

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
- 大板性能：`node scripts/kicad-board-perf-smoke.mjs <demos 目录>`，在真实 Electron 里打开 jetson（85 MB）和 video（6 MB）示例板，断言打开到出图、一次编辑到重画、滚轮缩放每帧耗时的预算，并断言空闲 9 秒内不重读、不重画、不卡帧。

## 真实应用验收（2026-12-13，KiCad 10.0.8，开发版 Electron）

样本：KiCad 自带 `pic_programmer` 去掉原电路板（含工程自带的符号库与封装库）。7 项通过：

工程页“新建电路板”默认名 pic_programmer 并打开 → 画 160 × 100 mm 板框 → 从原理图更新新增 63 个封装（含子图 pic_sockets 的器件，及工程库 `pic_programmer_fp` 里的封装），排在板框下方 → 拖 R1 进板框、R 旋转、选中 C1 按 F 换到底面 → ⌘S“KiCad 10.0.8 校验通过”，DRC“0 与原理图不一致”→ 独立用 kicad-cli 在副本上检查：一致性 0、新封装之间无占位框重叠、KiCad 未连接 125 = Studio 飞线 125 → 真实 Agent（本机 Codex）用 `board_read` + `board_edit` 把 U1/U2/U3 摆进板框左上区域，画布“Agent 改了 3 处 · 未保存”，磁盘未写。

剩下 1 个 DRC 错误是工程自带 JP1 封装内两个焊盘的间距（0.2496 mm < 0.28 mm），与摆放无关。

MVP-1（17 项）、MVP-2（8 项）真实应用验收回归通过。

大板性能（2026-12-13，开发版 Electron，`kicad-board-perf-smoke.mjs`）：

| 板                          | 打开到出图                                     | 一次编辑到重画 | 滚轮缩放每帧 | 空闲                           |
| --------------------------- | ---------------------------------------------- | -------------- | ------------ | ------------------------------ |
| jetson（85 MB，2.7 万图元） | 约 6 秒（原 14 秒，之后每 4 秒重读整板而卡死） | 6–9 秒         | 17 ms        | 不重读、不重画，最长帧约 20 ms |
| video（6 MB）               | 约 0.8 秒                                      | 约 0.6 秒      | 17 ms        | 同上                           |

做法：文档服务记文件的大小和修改时间，视图只在版本号变化时才收到整份文本（`pollDocument`），磁盘没变就不传；整板改用 Canvas；字符串解析走无转义快速路径。拖动封装松手后，封装立即画在新位置，等文档服务的结果回来再换成正式图。

已知限制：大板每次编辑仍要在主进程和界面各整板解析一次（界面约 1 秒解析 + 0.8 秒连通 + 0.3 秒重画，期间界面不响应），所以 jetson 这类板编辑仍需数秒；要再快需要增量解析（只重解析改动的顶层对象）或把解析移出界面线程。

## 真实应用验收：MVP-4（2026-12-13，KiCad 10.0.8，开发版 Electron）

`node scripts/kicad-board-routing-smoke.mjs [--agent]`：先通过 Studio 自己的 IPC 搭出 ring 小工程（原理图：+3V3 → 1 kΩ R1 → LED D1 → GND，加 100 nF C1；新建电路板、板框、从原理图更新、摆放），然后全部用鼠标键盘在电路板编辑器里完成。7 项通过：

X 布线 R1.2 → D1.2（绕到器件上方，点到目标焊盘自动结束）→ GND 两个焊盘各拉一段线、V 打过孔换到底层 → “铺铜”选 GND / B.Cu，KiCad 填充后 GND 经覆铜连通 → 真实 Agent（本机 Codex）用 `board_read` + `board_edit`（route）在 F.Cu 上用 45° 走线连好 +3V3，再用 `board_fill_zones` 重填覆铜，画布“Agent 改了 2 处 · 未保存”，全部保留 → Studio 飞线 0 → ⌘S“KiCad 10.0.8 校验通过”，DRC“0 错误 · 0 未连接 · 0 与原理图不一致”，KiCad 在副本上独立复核结果相同。

不带 `--agent` 时 +3V3 由鼠标布线，6 项通过。MVP-1（17）、MVP-2（8）、MVP-3（6）回归通过。Agent 运行中有一次 `editor_read`（Markdown 编辑器工具）空参数超时，是 Agent 试错，与电路板工具无关。
