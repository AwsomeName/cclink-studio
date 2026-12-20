# Markdown 稳定性回归矩阵

## 修复后验证

2026-12-20 · 基于本地 main `f38aecfb` 的应用修复 `c63b8a0a` · macOS 隔离环境

原矩阵 **1,197 / 1,197 通过**。按测试文件和完整用例名逐项核对原来的 1,148 条自动化记录，按场景编号核对 49 条 Electron 记录。原先的 35 项失败断言均已通过，包含两项保真观察的样本。第一次在新构建上启动的两个 Playwright 进程未连接到窗口，修订测试配置后重跑，不重复计数。

| 问题               | 当前行为                                                                                                       | 主要复查点                                                               |
| ------------------ | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| M01                | ZIP 在临时目录准备正文、图片与清单，结束时清理                                                                 | D01、D12、D21 检查源文件、旧资源布局和导出物                             |
| M02、M03           | 选择另存目标时绑定版本，不存在的目标排他创建。移动后仅以移动前的指纹提交引用改写                               | D06、D07、D16、D20 及选择器 IPC、同路径保存测试                          |
| M04                | 无效 UTF-8 拒绝有损读取或覆盖，提示先转换编码                                                                  | D02、S09。未新增 GBK 编辑能力                                            |
| M05、M10           | 过滤迟到的旧读取，文件失联保留内容并提示，同版恢复后清除失联状态。更新冲突不创建旧目录                         | S02、S04、S10、S11、D11、E04 及移动前检查                                |
| M06、M07           | 检查工作空间内其他文档和未保存的图片引用，移动有冲突就停止，旧目录有其他读者时保留。识别文件名分隔符和查询后缀 | D04、D05、D08、D13、D14、D19、D23、S12                                   |
| M08、M09           | 带空格的链接按完整目标序列化，内联实体按文本解码，保留结构检查                                                 | F01、F03、E05-link、E05-entity                                           |
| M11、M12           | 额外保留样本中相邻的引用定义、扩展块原有紧凑间距                                                               | F01、E05-ref、E05-raw。未承诺任意方言或多处共享定义逐字保真              |
| M13                | 复制失败只清理本次创建且身份与内容未发生变化的文件，仅移除空目录                                               | D17、D22 验证外部新增和同名改写                                          |
| 补充的草稿恢复路径 | 写盘失败后重试相同的草稿，等待实际持久化成功再返回                                                             | 工作区服务的本地与全局故障注入，以及自动保存脚本的切换、关闭、重试和重启 |

合计执行 1,225 条 Vitest 检查（含 182 条专项、IPC 和工作区相关用例），另有 49 条原 Electron 验收、额外自动保存与恢复 11 项，合计 1,285 项通过。自动保存脚本还独立观察到新建定时任务未提交的内容在切换标签后未保留，该项属于定时任务编辑表单，未计入 Markdown 验收，本次未修改。类型检查、受影响文件 ESLint 与构建通过。未执行全仓 `pnpm verify`，未使用真实远程设备或覆盖系统剪贴板。E06 在保存时保护外部新版，恢复首屏未显示冲突提示。遇到系统级并发写入，普通文件系统最后一次版本校验至原子替换之间仍有极短窗口，未验证断电耐久性。

### 人工复查路径

- 在临时项目打开两张上下排列的图片，把第二张拖到第一张右侧，调整一张的宽度。保存并重启，核对顺序、图注和各自宽度。
- 两篇 Markdown 引用同一个受管图片。重命名其中一篇，确认提示共享引用，另一篇仍能打开图片。换成独占图片后重试。
- 在未保存文档上用外部编辑器写入新版，回到 Studio 触发保存。核对磁盘和草稿各自保留，显式重载后撤销不会带回旧内容。再从外部移走文件，确认界面告知失联且仍能另存。
- 打开含空格链接或实体组合的文档，只改后一段再保存。重开核对相邻段落原文和本次修改。

以下保留最初的基线和复现记录，便于追踪验收标准。文中的失败描述和源码行号对应修复前版本。

## 修复前审查基线

2026-12-20 · 本地 main `8f0d8b5cdbc788cbba548970b617a908747df867` · macOS · Node 22.22.2 · 隔离源码副本、临时工作区与用户配置

**当时仍有 5 组可能直接损坏或丢失磁盘数据的问题。** 另有 5 组影响内容一致性、资源可用性或正常保存，1 组外部移走后的状态问题，2 组原文保真观察。分级按可造成的后果，未估计实际发生频率。初次审查只建立测试和记录证据，未修应用。

### 结果与判断依据

| 层次                                                                       | 通过 | 未达断言 | 证据边界                                                               |
| -------------------------------------------------------------------------- | ---: | -------: | ---------------------------------------------------------------------- |
| [已有 61 个测试文件](../../scripts/markdown-stability/baseline.txt)        |  982 |        0 | 包括关联的文件服务、编辑工具、远程草稿、工作区等测试                   |
| [D01–D19 文件操作](../../scripts/markdown-stability/disk.spec.ts)          |   20 |       18 | 真临时文件。模拟废纸篓，用受控写入和异常确定事件顺序                   |
| [S01–S09 编辑状态](../../scripts/markdown-stability/state.spec.ts)         |   58 |        4 | 编辑 Store 与真实文件服务，替代 IPC，精确控制返回顺序                  |
| [F01–F02 格式往返](../../scripts/markdown-stability/roundtrip.spec.ts)     |   58 |        8 | jsdom、Tiptap 及实际保存校验，检查未编辑区域和重解析                   |
| 已有 Electron 验收                                                         |   40 |        0 | 正文 1、A 组 9、图片 14、输入与导航 7、表格 9。A2 采用更新定位后的结果 |
| [E01–E06 新增 Electron 验收](../../scripts/markdown-stability/desktop.mjs) |    4 |        5 | 实际编辑、写盘、重启和故障，E05 含四个样本                             |
| 合计                                                                       | 1162 |       35 | 1197 项执行结果。多层重复验证按问题合并，不能用这组数字估计线上缺陷率  |

新增 166 项专项测试与 9 项桌面检查分别复跑，按用例核对结果。35 个未达断言中，6 个来自更严格的逐字保真要求，归入观察项。另有一个旧自动保存脚本在启动导航超时，未计入执行结果。构建成功。未执行全仓验证、真人验收或在线远程联调。

[产品约定](../features/markdown-wysiwyg.md)要求保存比较版本、失败保留草稿、移动不覆盖目标、另存保持图片指向。普通保存的冲突分支在 [file-service.ts](../../src/main/fs/file-service.ts#L1337) 检查版本。导出、另存和文件树移动三个入口却传入 `force: true`。另存的编辑器路径锁能排队应用内写入，无法约束外部程序。只测普通保存，哪怕遍历 48 组输入状态，也覆盖不到这些路径。

### 复现与修复验收

编号固定，P0 表示有原件损失证据，P1 表示主要操作受阻或结果错误，P2 表示可恢复的状态问题。D、S 的竞争条件通过测试钩子控制先后顺序，实际读写临时文件。M01–M04、M13 未以人工点击方式测量并发窗口。

### M01 · P0 · ZIP 导出覆盖源文件

读完 V1，外部写入 V2，再继续导出。磁盘回到 V1。缺图导致导出失败时，普通 UTF-8 源文件也被加上元数据。

验收时，导出仅使用一致快照。成功、拒绝、并发改写都不回写源文件，外部 V2 字节不变。

用例 D01、D12 · [src/main/fs/file-service.ts:1610](../../src/main/fs/file-service.ts#L1610)

### M02 · P0 · 另存为覆盖后来写入的目标

选定已有或空闲路径，最终写入前让另一程序改写或创建该目标。新内容被副本替换。

验收时，把覆盖授权绑定到选定版本。新建须排他写入，目标变化则保留两份并提示。

用例 D06、D16 · [src/main/fs/file-service.ts:1569](../../src/main/fs/file-service.ts#L1569)

### M03 · P0 · 移动后重写覆盖新版

文件树移动已完成磁盘改名，此时向新路径写入新版。随后资源引用重写把新版覆盖。

验收时，校验移动前后文件身份与版本。遇到并发写入时停止，回滚也要保住新版。

用例 D07 · [src/main/fs/markdown-document-service.ts:400](../../src/main/fs/markdown-document-service.ts#L400)

### M04 · P0 · 非法 UTF-8 字节被改写

用 D6 D0 CE C4 开头的文件，仅在末尾追加一个字母保存，或让缺图 ZIP 导出失败。原字节变成替换符。

验收时，读取时发现有损解码就保护原件。拒绝、取消、导出失败均逐字节不变。无需承诺支持所有编码。

用例 D02、S09 · [src/main/fs/file-service.ts:2029](../../src/main/fs/file-service.ts#L2029)

### M13 · P0 · 另存失败时删除他人新增文件

复制完成后，另一个写入者在新建的 copy.assets 中写入 other.png，随后注入正文写入失败。回滚递归删除整个目录，other.png 消失。

验收时，只撤销本操作创建且未被改写的条目。保留外部新增文件，同时验证无并发时可清理干净。

用例 D17 concurrent · [src/main/fs/markdown-document-service.ts:308](../../src/main/fs/markdown-document-service.ts#L308)

### M05 · P1 · 迟到的读取让编辑区倒退

卡住一次旧读取，完成保存或第二次监听刷新到 V2，再释放旧响应。磁盘仍为 V2，当前内容和已保存基线退回旧版，且显示无修改。

验收时，同一会话只采纳仍对应当前版本的响应。关闭后重开作为对照。

用例 S02 save / watch · [src/renderer/src/stores/editor-store.ts:781](../../src/renderer/src/stores/editor-store.ts#L781)

### M06 · P1 · 移动共享图片导致其他文章断图

两文引用同一图，重命名、移动、自动迁移旧目录或 Agent 批量移动其中一文。另一文的引用失效。同名 .md 与 .markdown 也会触发。

验收时，操作前核对共享引用。保留可解析副本或明确拒绝。两个文档重新打开都要读到原图。

用例 D04、D05、D13、D19 · [src/main/fs/markdown-document-service.ts:114](../../src/main/fs/markdown-document-service.ts#L114)

### M07 · P1 · 图片名中的 # 和 ? 被二次编码

跨目录另存或移动引用 a%23b.png、a%3Fb.png 的文件。磁盘实际文件名含 # 或 ?，新引用出现 %2523 或 %253F。

验收时，区分文件名和查询、锚点，重复移动三次仍指向相同文件且保留 ?v=1#t。

用例 D08 hash / question、D14 · [src/shared/markdown-document.ts:156](../../src/shared/markdown-document.ts#L156)

### M08 · P1 · 带空格的链接误触 HTML 拦截

保留首段 `[中文](<a b.md> "title")`，只改下一段。正文模式报不支持 HTML 标签 `<a>`，未写盘，草稿还在。

验收时，合法链接可正常保存并重开，真实不支持的 HTML 仍受保护。

用例 F01 link、E05-link.md · [src/renderer/src/features/markdown/markdown-codec.ts:232](../../src/renderer/src/features/markdown/markdown-codec.ts#L232)

### M09 · P1 · 实体组合阻止相邻段落保存

保留 `&copy; &amp; &#42; &lt;tag&gt;`，只改下一段。结构校验报正文不一致并保留草稿。

验收时，比对解析前后语义，保留未编辑原文，真实内容损失仍拦截。

用例 F01 entity、E05-entity.md · [src/renderer/src/features/markdown/markdown-save-guard.ts:35](../../src/renderer/src/features/markdown/markdown-save-guard.ts#L35)

### M10 · P2 · 外部移走文件后没有失联提示

移走无修改的当前文件，正文保留，仍见已保存，读取抛出未处理的 ENOENT。父目录移走后尝试保存，冲突被拦截，旧空目录却被重建。

验收时，提示失联并保留内容，允许重定位或另存。拒绝保存不得重建旧目录。

用例 S04、E04、D11 · [src/renderer/src/components/workbench/MarkdownEditor.tsx:881](../../src/renderer/src/components/workbench/MarkdownEditor.tsx#L881)

### M11 · 观察 · 引用式链接转为行内

只改下一段，`[名字][ref]` 与对应定义变为 `[名字](./ref.md)`，目标相同。

验收时，产品允许等价规范化。若采纳未编辑区域逐字保留规则，再按此验收。

用例 F01 reference、E05-ref.md · [src/renderer/src/features/markdown/markdown-editor-document.ts:15](../../src/renderer/src/features/markdown/markdown-editor-document.ts#L15)

### M12 · 观察 · 扩展块增加空行

仅编辑后文，三行 `::: info` 扩展块内部多出两行空行。未验证下游插件渲染是否改变。

验收时，明确扩展语法支持范围。保真方案应原样保留未知块，避免推断下游表现。

用例 F01 raw、E05-raw.md · [src/renderer/src/features/markdown/markdown-codec.ts:1089](../../src/renderer/src/features/markdown/markdown-codec.ts#L1089)

### 增删改查与操作组合

| 操作         | 已执行的路径                                                   | 必须核对                                                                               |
| ------------ | -------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 新建与另存   | A9、D06、D08、D10、D16、D17、save-editor-as                    | 同名拒绝，覆盖确认后再变更，资源复制失败，无关文件不丢                                 |
| 打开与查找   | A1、A2、A6、P2-1、P2-3、markdown-search、markdown-preview、S09 | 打开无脏标记，正文与源码定位，非 Markdown 分流，非法字节保护                           |
| 编辑与保存   | S01–S03、S05、S07、E01–E03、A3、A7                             | 比对当前内容、已保存版本、冲突、磁盘。连续保存 20 次与同内容替换 8 次分别作为对照      |
| 删除与恢复   | D03、D09、D11、D18、S04、E04、E06、close-tab、tab-recovery     | 删除前确认引用，正文或资源移入废纸篓失败可追踪，失联与未保存草稿可恢复                 |
| 资源和移动   | D04、D05、D07、D08、D13–D15、D19、relocation-batch             | 跨目录、共享、迁移、重复移动、同名碰撞后检查实际图片内容                               |
| 图片排版     | flow 6 项、drag 8 项、A8                                       | 连续粘贴、左右拖放、取消、撤销、换序、独立宽度、折行、保存并重启后核对图序和引用       |
| 正文与源码   | F01、F02、E05、正文重启、P0-1/2、P2-2、F1/F2、T1–T4、T6–T10    | 只改末段，检查源文件、警告、二次保存。检查表格、公式、撤销、模式切换                   |
| 助手和工作区 | S08、A4、A5、D19、workspace-state、remote-file-surface         | 未保存、冲突、查询后新增输入、其他页签、磁盘抢写。Agent 使用真实工具实现和模拟会话应答 |
| 导出与异常   | D01、D02、D12、D17、E03、E06                                   | 导出前后源文件字节、失败重试、外部新版、异常退出恢复                                   |

S01 遍历 `.md / .markdown` × 普通编辑或清空 × 原样、替换或删除 × 手动或自动 × 当前或恢复会话，共 48 项通过。恢复使用序列化状态再水合，自动保存主动刷新队列。E01–E03 另走真实定时器。E06 在关闭自动保存并输入 2.5 秒后终止隔离实例，外部改盘再重启，草稿恢复，首屏未提示冲突，按保存后拦截且保住新版。未验证刚输入就断电。

F01 以 25 个样本分别使用 LF 和 CRLF，只编辑相邻的 END_MARK，再检查保存与重新解析。F02 插入 16 种字面文本后核对可见文字。D08 在目标目录预放同名不同内容的图，验证最终引用读取的字节，覆盖普通、空格、中文、井号、问号、百分号、括号及带查询锚点的路径。

### agy 独立复核与余项

agy 根据操作描述独立提出 22 组黑盒场景，再对六类合成时序复核误报条件。源码追踪与本地执行由 Codex 完成。下表显示每组的实际覆盖范围，部分场景只验证了其中一段。

| 编号 | 场景                 | 已执行与结论                                  | 未覆盖或限制                                      |
| ---- | -------------------- | --------------------------------------------- | ------------------------------------------------- |
| R01  | 外部改写撞上自动保存 | S01、E02 通过。S02 乱序失败                   | 系统同步盘事件重排                                |
| R02  | 粘多图立即切页       | flow、源码异步粘贴单测                        | 富文本大图转码途中关页                            |
| R03  | 跨目录另存与重开     | D06、D08、D16、D17 失败，普通路径通过         | 跨卷中断、继续编辑两份                            |
| R04  | 流式改写中途撤销     | S08 仅验证工具写入                            | 未验证流式改写、取消与撤销组合，先核对入口        |
| R05  | 助手和用户同时编辑   | S08 五种时序、A4、A5 通过                     | 真实模型、多进程同时改多文件                      |
| R06  | 格式混排与重复保存   | F01、F02、A1、A2、E05，见 M08 至 M12          | 大文档随机组合及多次跨模式往返                    |
| R07  | 崩溃后外部改写       | E06 草稿恢复、保存拦截通过，首屏无冲突提示    | 新建未命名草稿、强杀发生在恢复记录落盘前          |
| R08  | 写失败后重试         | E03 只读目录恢复通过，D17 回滚失败            | 磁盘满、文件独占锁、临时文件落盘失败              |
| R09  | 同一文件多个别名     | S06 符号链接入口已拒绝，原件受保护            | 两个真实窗口及大小写别名                          |
| R10  | 外部删除与重命名     | S01 保护脏文档，S04、E04、D11 失败            | 失联后跨窗口关闭、恢复与另存                      |
| R11  | 跨文件正则替换       | 本次只覆盖单文档搜索、替换及工作区搜索        | 批量正则替换未作为已支持的 Markdown 能力计入      |
| R12  | 共享图回收           | D03、D09、D18 通过，M06 断图                  | 跨工作区共享、外部恢复废纸篓后再检查              |
| R13  | 输入法组合态         | 合成键盘事件和源码查找测试                    | 真实中日文输入法未上屏时切模式、保存与失焦        |
| R14  | 并发导出             | 实际 ZIP 路径 D01、D02、D12 失败              | 同包资源并发变化。PDF、DOCX 等未纳入本次 ZIP 契约 |
| R15  | 文件监听风暴         | S07 同内容替换八次通过，S02 旧响应失败        | 持续云盘同步和高频重命名                          |
| R16  | 切换项目与设置       | 工作区恢复与 Tab 状态单测，E01 同项目切页通过 | 双工作区同名文档、不同设置实机切换                |
| R17  | 损坏数据             | D02、S09 非 UTF-8 失败                        | 超大二进制伪装、恢复文件被截断                    |
| R18  | 冲突重载后撤销       | F2、S03、E02 通过                             | 长撤销栈叠加重做与连续外部版本                    |
| R19  | 复杂剪贴板           | 粘贴、图片、表格单测及合成 File 粘贴          | 系统剪贴板、超大网页粘贴与撤销                    |
| R20  | 外部打开与退出       | A3、A7、正文重启测试通过                      | 双窗口文件关联、全局退出取消再退出                |
| R21  | 跨项目助手写入       | S08、编辑工具与工作区边界单测                 | 双项目同名 README 的真实助手并发                  |
| R22  | 大文档资源预算       | A8 大图降级与按需加载通过                     | 10 MB 正文、300 图长时压力及内存曲线              |

二次复核提出的复合压力场景仍待专测，包括非法编码叠加导出和旧监听、特殊路径叠加另存抢写、共享图迁移叠加导出、另存原子替换叠加迟到监听。没有把这些推演计作复现。

## 重跑

重跑时在已安装依赖的仓库根目录执行。专项已经加入默认 Vitest 套件，也可单独执行。维护故障注入用例时确认 D01、D06、D07、D16、D17 的注入点仍命中相应时机。

```sh
pnpm exec vitest run --maxWorkers=3 --testTimeout=25000 $(cat scripts/markdown-stability/baseline.txt) scripts/markdown-stability/ src/main/ipc/renderer-response-ipc.test.ts src/renderer/src/utils/workspace-transition.test.ts src/renderer/src/features/workspace-open/workspace-open-controller.test.ts src/main/ipc/ipc-contract.test.ts
pnpm exec vitest run --config scripts/markdown-stability/vitest.config.mjs
pnpm exec electron-vite build
node scripts/markdown-stability/desktop.mjs
```

桌面验收按 macOS 快捷键与普通用户权限运行。Playwright 的 Electron 驱动依赖调试连接，仅在隔离测试配置中使用 `legacy-cdp`，不修改应用默认模式。E03 临时收紧测试目录权限，E06 只终止测试实例。旧验收串行执行，每项都要检查具体结果，脚本退出码为零仍可能含 ERROR。P0-3、F3、T5 和完整图片复制流程需要改写系统剪贴板，未计入本矩阵。

```sh
(
  set -eu
  audit=$(mktemp -d)
  trap 'rm -rf -- "$audit"' EXIT
  export DIARY_BUILD="$PWD/out" HOME="$audit" TMPDIR="$audit"
  CCLINK_AUTOSAVE_EVIDENCE_DIR="$audit/auto" node scripts/markdown-autosave-smoke.mjs
  node scripts/markdown-body-smoke.mjs
  node scripts/markdown-a1-a9-acceptance.mjs "$audit/a"
  node scripts/markdown-image-acceptance.mjs --flow-only "$audit/flow"
  node scripts/markdown-image-acceptance.mjs --drag-only "$audit/drag"
  ONLY=P0-1,P0-2,P2-2,P2-1,P2-3,F1,F2 node scripts/markdown-p0-p2-acceptance.mjs "$audit/p"
  ONLY=T1,T2,T3,T4,T6,T7,T8,T9,T10 node scripts/markdown-table-acceptance.mjs "$audit/t"
  node -e 'for (const path of process.argv.slice(1)) for (const row of require(path).results) {console.log(row.id, row.status, row.summary); if (row.status !== "PASS") process.exitCode = 1}' "$audit"/a/results.json "$audit"/flow/results.json "$audit"/drag/results.json "$audit"/p/results.json "$audit"/t/results.json
)
```
