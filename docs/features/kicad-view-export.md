# KiCad 查看与生产文件导出

## 用户验收动作

1. （2026-12-13 起 `.kicad_pcb` 在 Studio 电路板编辑器中打开，见 [kicad-board-editor.md](kicad-board-editor.md)；本页的出图作为 Studio 读不了时的回退。）在 Studio 打开含 KiCad 工程的本地工作区，在文件树点 `.kicad_pcb`：看到整块板子（板框、铜层、丝印），
   工具栏写明“由 KiCad x.y.z 出图”。
2. 在“显示”里选单层（列表用设计者自己的层名，如 `top_layer（F.Cu）`），只看这一层；选回“板子总览”。
   滚轮/触控板缩放、拖动平移、`+` `-` `0` 和方向键可用。
3. 点“导出生产文件”：板子旁出现新文件夹 `<板名>-生产文件-<年月日-时分>`，摘要列出：
   - `<板名>-gerber.zip`：铜层、阻焊、丝印、钢网、板框的 Gerber 加钻孔（PTH/NPTH 分开），可直接上传板厂；
     散文件同时留在 `gerber/`，便于用“硬件生产”检查；
   - `<板名>-BOM.csv`（板子旁有同名 `.kicad_sch` 时）；
   - `<板名>-坐标.csv`（毫米，两面，不含 DNP 器件）；
   - `<板名>-DRC.json`，摘要显示错误/警告/未连接数；有错误或未连接时提示下单前先处理。
     “在访达中打开”打开该文件夹；文件树出现新文件夹。再次导出生成新文件夹，不覆盖旧的。
4. 点 `.kicad_sch`：在 Studio 原理图编辑器中打开（见 [kicad-schematic-editor.md](kicad-schematic-editor.md)）；Studio 读不了的文件回退为本页的只读出图。
5. 点 `.kicad_pro`：列出同目录的电路板（查看与导出）和原理图（打开进编辑器），并显示 KiCad 后台引擎状态。界面不提供“用 KiCad 打开”（ADR 0054）。
6. 原工程文件的 SHA-256 不变，目录里只多出导出文件夹（不会多出 `.kicad_prl`）。
7. 没装 KiCad，或装了但跑不起来：预览页说明原因，并直接给出与 设置 › 组件管理 相同的 KiCad 卡片
   （一键安装约 1.3 GB / 重新检测）；装好后自动出图，不用重开标签。

## 能力边界与实现

- 本地免登录、离线可用；出图、导出都由用户本机的官方 `kicad-cli` 完成，Studio 不自己解析或生成 Gerber。
  找 `kicad-cli` 与设置页卡片共用 `resolveKicadCli()`（`/Applications`、`~/Applications`、Homebrew），
  按顺序实跑 `version`，用第一份能运行的；装坏的副本不会挡住后面能用的那份，两边结论一致。
- 一键安装的目标位置（`~/Applications/KiCad`）已有副本时：只有它很快就跑失败、且不是其他发布者或
  本地签名的（装了一半、缺库），才视为损坏；新副本校验通过后、移走前再复查一次，再把旧的移到废纸篓换上。
  能运行的、检查超过 40 秒的、指向别处的链接一律不动。规则详见 `external-tools-inventory.md`。
- `kicad-cli` 每次运行都会在工程旁写 `.kicad_prl`。所以主进程先把工程目录里的 KiCad 设计文件
  （`.kicad_pcb/.kicad_sch/.kicad_pro/.kicad_dru/.kicad_wks`、库表和工程内的 `.kicad_sym/.kicad_mod` 库，最多 3 层子目录、400 个文件、512 MB；
  跳过隐藏目录、符号链接、`node_modules` 和以往导出）复制到临时目录再运行，结束即删除。
  用户目录只会收到导出文件夹。
- `FileService` 继续唯一负责授权：预览要求文件和所在目录都可读；导出要求板子可读、所在目录可写。
  渲染进程只拿到 SVG（base64，以 `img` 显示，不注入 DOM）和导出摘要，不接触文件句柄。
- Gerber 用固定层集合（全部铜层 + 双面阻焊、丝印、钢网 + 板框），并 `--check-zones` 在内存中重新灌铜；
  不读取板子里保存的绘图设置。没有铜层或没有 `Edge.Cuts` 时拒绝导出并说明原因。
- 单条命令 180 秒超时；单张 SVG 上限 48 MB，最多 256 页原理图。
- 不包含：编辑、交互式选中器件、跨图网络高亮、3D、板厂专用字段（如 LCSC 料号列）、
  位于工程目录之外的层级子图、Altium→KiCad 转换。

## 验证

- `src/main/kicad/kicad-cli.test.ts`：层表解析、DRC 统计、临时副本只拷设计文件且跳过链接、
  没装或跑不起来时的降级；本机有 KiCad 时用 KiCad 自带示例 `pic_programmer` 真实出图、切层、两页原理图、
  导出并核对 zip 内容、BOM、坐标、重复导出拒绝、原文件哈希不变。
- `src/main/fs/kicad-file-preview.test.ts`：工作区外文件拒绝预览和导出，只有 `.kicad_pcb` 能导出。

## 真实应用验收（2026-12-06，KiCad 10.0.8，开发版 Electron）

在隔离用户配置的真实 Studio 中，把 KiCad 自带示例 `pic_programmer` 复制进工作区，通过文件树操作：

- 电路板总览出图；层列表 21 项；切到 `F.Silkscreen` 再切回；放大、滚轮、拖动后 253%。通过。
- 导出：`pic_programmer-gerber.zip` 含 12 个 Gerber/钻孔文件，BOM、坐标、DRC（0 错误、46 警告、0 未连接）齐全，
  文件树出现新文件夹。通过。
- 原理图两页（主图 / pic_sockets）切换；`.kicad_pro` 列出 1 块板、2 张原理图。通过。
- 原工程文件哈希不变，只多出导出文件夹。通过。
- 用沙箱挡住 KiCad 的动态库模拟“装坏了”：首轮发现预览页说跑不起来、卡片却显示“就绪”。
  已改为卡片同样实跑 `kicad-cli version`，失败即“不可用”；复测两边一致，卡片给出一键安装。通过。

- 装坏副本挡路（2026-12-07，按 agy 评审返工后）：
  - 真实 Studio：沙箱让 `/Applications/KiCad` 缺库跑不起来，临时主目录 `~/Applications` 放一份 APFS 克隆
    （第二轮用刚克隆、从未启动过的副本，首次运行约 14.6 秒，40 秒上限内通过）。
    KiCad 卡片“就绪”且路径指向后者，`pic_programmer.kicad_pcb` 正常出图（由 KiCad 10.0.8 出图）；
    只放一份缺库 Blender 时 Blender 卡片“不可用”并提示一键安装。通过。
  - 真实安装器（真实 hdiutil/ditto/codesign/spctl，用本机 Blender 5.3.0 打的本地 DMG 代替下载）：
    缺 `libtbb` 跑不起来的副本、只拷了一半的副本都被替换，新副本 `--version` 为 Blender 5.3.0；
    能运行但被加了文件的副本（codesign 报 sealed resource 缺失）和其他发布者的 App 均原样保留。通过。
  - 真实 codesign：本地（ad-hoc）签名且跑不起来的副本、指向不存在磁盘的链接，都在下载前被拒绝。
  - 单测覆盖：下载期间目标被修好则停止且不动它；安装阶段取消不移走旧副本；检查超时不替换；检测可中断、
    同一文件只跑一次、结果只缓存 30 秒且安装/卸载后作废；FreeCAD 已知位置坏时按顺序试遍 PATH 里的所有副本，
    只有 PATH 里有坏副本时报“不可用”而非“未找到”。

未覆盖：用户自己的真实 KiCad 板子（目前样本是 Altium）；在真实界面里点一键安装并联网下载完成替换
（安装器本身已用真实命令验证，`shell.trashItem` 由卸载验收覆盖）；真实 FreeCAD 二进制（本机未安装，
FreeCAD 只有代码和单测，未经真实程序验收）。
