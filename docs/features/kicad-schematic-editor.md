# KiCad 原理图编辑器（MVP-1：审阅与微调）

> 决策：[ADR 0054](../decisions/0054-kicad-as-engine-studio-owns-windows.md)（proposed）
> 产品逻辑与分期：[kicad-native-design-2026-12-12](../design/kicad-native-design-2026-12-12/product-logic.md)

## 用户现在能做什么

- 文件树点 `.kicad_sch`：Studio 自己画出原理图（不经过 KiCad 窗口）；“对照 KiCad 出图”叠加 KiCad 对已保存文件的出图，核对画法。
- 点器件：右侧属性栏显示并可修改位号、值、封装、数据手册、自定义字段、DNP / 进 BOM / 进电路板，列出引脚 → 网络；点导线高亮整个网络；⌘F 搜位号、值、网络。
- 拖动移动（按 1.27 mm 格点）、R 旋转、Y 镜像、Delete 删除、⌘Z / ⌘⇧Z 撤销重做。
- ⌘S 保存：KiCad 先在后台读取修改后的文本，能读才写盘；保存后自动跑 ERC，点一条问题跳到图上。
- Agent 用 `schematic_edit` 改图：改动进入同一份打开的原理图，画布标出新增 / 修改 / 删除，自动跳到第一处，“全部保留 / 全部撤销”；不写盘，由用户保存。
- 其他程序（包括 Agent 直接写文件）改了文件：没有未保存修改时自动载入并标为待审阅；有未保存修改时只提示，由用户选择载入或覆盖，不静默覆盖。
- `.kicad_pro` 工程页：原理图“打开”进编辑器，电路板“查看”（查看与导出生产文件）；KiCad 只作为“后台引擎”显示。界面上不再有“用 KiCad 打开”“去 KiCad 里核对”。

## 还不能做

放置器件、连线、标签（MVP-2）；电路板编辑（MVP-3/4）；DNP 器件的灰显打叉画法；层级子图跨页网络（子图在各自文件中打开，双击子图框打开对应文件）。

## 实现

| 层 | 位置 | 职责 |
| --- | --- | --- |
| 共享（纯 TS） | `src/shared/eda/` | 无损 S 表达式读写（`sexpr.ts`）、原理图模型、KiCad 坐标变换、连通性、编辑操作、绘制图元、改动对比、点选 |
| 主进程 | `src/main/eda/schematic-document-service.ts` | 打开文档的唯一所有者：当前文本、已保存基线、撤销历史、待审阅改动、外部改动检测；保存前调 KiCad 校验 |
| 主进程 | `src/main/kicad/kicad-cli.ts` | `checkSchematic`（导出网表即校验）、`ercSchematic`；都在临时副本上运行，副本含工程内的符号库和封装库 |
| Agent 工具 | `src/main/mcp/modules/eda/` | `schematic_read`、`schematic_edit`、`workbench_open_file` |
| IPC | `src/shared/ipc/eda*.ts`、`src/preload/eda-api.ts`、`src/main/eda/eda-ipc.ts` | Zod 校验的文档操作；`eda:schematicChanged`、`eda:openFileRequest` 两个推送 |
| 界面 | `src/renderer/src/features/eda/` | 画布、属性栏、检查栏、审阅条；⌘S / ⌘F 走 `workbench.save` / `workbench.find` |

规则来源与核对：

- 符号变换（先旋转后镜像）、全局电源规则（`power_in` 且隐藏或在电源符号上）、标签与连接点可连到导线中段而引脚和导线端点只在端点相连——都用 `kicad-cli sch export netlist` 在 KiCad 10.0.8 自带的 16 个示例工程上逐网比对确定（`src/shared/eda/kicad-netlist-parity.test.ts`，设置 `KICAD_DEMOS`、`KICAD_CLI` 运行）。
- 写回只替换改动的原子：改值只动值字符串；四次旋转回到原字节；镜像增删独立一行；KiCad 能读回编辑后的文件且网络归属与 Studio 一致（`kicad-schematic-edit.test.ts`）。
- 文字用无衬线字体近似 KiCad 笔画字体，字宽有差异，几何位置一致；用“对照 KiCad 出图”核对。

失败降级：没装 KiCad 时查看、编辑、保存可用，保存标“未经 KiCad 校验”，检查栏给出与组件管理相同的安装卡片；Studio 读不了的文件回退到 KiCad 出图的只读预览并说明原因。

## 验证

- 单元测试：`src/shared/eda/*.test.ts`、`src/main/eda/schematic-document-service.test.ts`、`src/main/mcp/modules/eda/index.test.ts`、`src/main/kicad/kicad-cli.test.ts`。
- 真实应用验收：`node scripts/kicad-schematic-editor-smoke.mjs <KiCad DMG 里的 demos 目录> [--agent]`，隔离用户配置的真实 Electron，示例工程复制到 `.cache/` 下的临时工作区，结束即删除。

## 真实应用验收（2026-12-12，KiCad 10.0.8，开发版 Electron，样本 `pic_programmer`）

18 项通过：工程页（无外跳入口、引擎就绪）→ 打开进编辑器 → 对照 KiCad 出图 → 滚轮缩放与适应 → 点选 R1 显示字段与引脚网络 → 点导线显示网络 → ⌘F 定位 R12 → 改 R1 值为 4.7k → 拖动 R2 → 旋转 C1 后撤销 → ⌘S 保存且“KiCad 10.0.8 校验通过” → 保存后 ERC → KiCad 读回文件、R1 值为 4.7k、整份文件只变 7 行 → 点 ERC 条目定位 → 外部改文件被载入并标为待审阅 → 有未保存修改时外部改文件只提示、磁盘内容不被覆盖 → 真实 Agent（本机 Codex）用 `schematic_edit` 把 C3 改为 100nF、R3 标 DNP，画布显示“Agent 改了 2 处 · 未保存”并跳到改动处，磁盘未写，“全部撤销”后恢复 → 其他设计文件哈希不变。

未覆盖：用户自己的真实 KiCad 工程（ring 工程不在本机）；没装 KiCad 时的界面只有单元测试，未在真实应用中卸载 KiCad 验证；大图（数千器件）的拖动流畅度未测。
