# ADR 0054：KiCad 只作后台引擎，电路设计的所有窗口都在 Studio 里

- 状态：accepted（2026-12-14，用户确认）。原理图与电路板编辑已随 v0.2.77 发布，自动布线的 Studio 端随 v0.2.78 发布，正式应用所需的签名引擎尚未公开。
- 日期：2026-12-12
- 负责人：用户
- 修订：
  - [docs/design/schematic-viewer-2026-12-07/product-logic.md](../design/schematic-viewer-2026-12-07/product-logic.md) §1.3 中“编辑应交专业 EDA”的理由，仅就 KiCad 文件而言不再成立（`.SchDoc` 写回仍不做）。
  - [docs/features/kicad-view-export.md](../features/kicad-view-export.md) 中把用户引向外部 KiCad 的入口与提示（“用 KiCad 打开”“下单前请在 KiCad 里核对”）。

## 问题

Studio 已能用 `kicad-cli` 在后台出图和导出生产文件，但界面上仍有“用 KiCad 打开”按钮、“去 KiCad 里核对”提示，Studio 内的 Agent 也会让用户“用 KiCad 打开工程”。用户由此被送出 Studio，看到的是另一个软件；Agent 与人的改动也无法在同一处汇合。

## 决策

1. **窗口归 Studio。** 查看、编辑、设计、交互、审阅、检查结果的呈现，都在 Studio 自己的工作台标签里完成。Studio 不嵌入、不驱动、不弹出 KiCad 界面，不用键鼠模拟操作 KiCad。
2. **KiCad 只作后台引擎**，只用于必须由它权威完成的能力：ERC、DRC、生产文件导出、网表、保存后的格式校验、对照出图。调用方式限于 `kicad-cli` 与读取其库文件，沿用现有临时副本运行、不在工程留 `.kicad_prl` 的规则。
3. **遵守 KiCad 的格式、算法和规则。** Studio 自建 KiCad 文件的无损读写与绘制，遵循 KiCad 的文件格式、绘制规则与连接规则。KiCad 本体为 GPL-3.0-or-later，可参照或移植其算法到本仓库（GPL-3.0-only），保留原版权声明并在第三方声明中登记。KiCad 官方库（CC-BY-SA 4.0 附例外）只读取用户本机安装的副本，不打包。
4. **一个文档只有一个状态所有者。** 打开的原理图 / 电路板由主进程文档服务持有（模型、脏状态、撤销历史、文件基线），人工编辑与 Agent 编辑走同一套编辑指令和撤销历史。
5. **KiCad 不是基础能力的前提。** 没装 KiCad 时，查看、编辑、保存仍可用（保存标“未经 KiCad 校验”）；检查、导出、校验显示现有组件安装卡片。
6. **不再新增外跳入口。** 现有“用 KiCad 打开”与“去 KiCad 里核对”在原生编辑器上线时移除；Agent 引导用户在 Studio 工作台中查看。

## 后果

- 需要自建原理图与电路板编辑器，工作量显著大于查看；按 [产品逻辑](../design/kicad-native-design-2026-12-12/product-logic.md) 分期交付，每期须有真人可验收闭环。
- 绘制与 KiCad 不一致、写回损坏工程是主要风险；以“无改动保存逐字节一致”“保存后 KiCad 真实加载校验，失败回滚”“与 KiCad 出图几何回归”三条门禁控制。
- Altium 文件不在本决策内，仍为只读。

## 备选（未采纳）

- 嵌入或自动化 KiCad 界面：违反第 1 条，且脆弱、抢焦点、不可跨平台。
- 用 KiCad 9+ 的进程间接口做编辑：需要 KiCad 界面在运行，违反第 1 条。
- 把 KiCad C++ 核心编译进 Studio：依赖 wxWidgets 等重型组件，不现实。
