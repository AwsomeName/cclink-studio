# CodexHost 文件只读预览

> **现状（2026-12-14）：真机验收已通过 15/15，见文末。** 中间“本轮未运行”是写作时的状态。

从远程项目文件树打开文件。页眉保留重新读取和下载到本机。Altium 可以选择 PCB 层、查看隐藏文字、平移和缩放。媒体使用播放器的时间轴定位。

## 支持矩阵

| 格式                    | 本地查看                             | CodexHost 查看                                                                                       | 远端上限                                          |
| ----------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| PDF                     | PdfPreview 分页                      | 同一组件                                                                                             | 32 MiB，限制 base64 和页面解码的内存开销          |
| PcbDoc、SchDoc          | Altium worker 解析图纸               | 同一 worker 和 AltiumPreview，切层时重新读取                                                         | 与本地同为 32 MiB，沿用解析复杂度、队列和超时限制 |
| 独立 Gerber 层          | 可查看源码、图元和轮廓               | 使用同一扩展名表、几何解析器和 SVG 视图。无可绘制图元时显示原因                                      | 2 MiB，与本地几何解析预算一致，超限时提示下载     |
| Gerber ZIP 生产包       | 项目生产包检查、层枚举和解包         | 下载；包检查依赖本地项目目录和归档条目读取                                                           | 下载 64 MiB                                       |
| KiCad PCB、原理图、工程 | kicad-cli 渲染；工程页枚举图纸       | UTF-8 源码。CLI 需要本机路径、同目录工程配置和子页，单个文件字节不足以复用                           | 源码前 2 MiB；本地图形输入上限 64 MiB             |
| PrjPcb                  | 解析工程并核验同目录图纸引用         | UTF-8 源码。工程导航依赖对每个引用的独立路径授权                                                     | 源码前 2 MiB                                      |
| 文本、Markdown          | 编辑器或文档预览                     | 只读源码或 Markdown，截断时显示实际前缀和原文件字节数                                                | 前 2 MiB，去掉末尾不完整 UTF-8 字符               |
| 音频、视频              | 原生播放器；本地内联视频上限 300 MiB | 同一原生播放格式表，包含 MP3、WAV、M4A、AAC、OGG、Opus、MP4、MOV、M4V、WebM；实际解码取决于 Electron | 文件 64 MiB，与 P2 下载一致，每次读取最多 2 MiB   |
| 图片                    | 图像查看                             | 延用 P2 的格式识别                                                                                   | 10 MiB                                            |
| DOC(X)、XLS(X)、PPT(X)  | 各格式支持情况不同                   | 延用对端 Office 转 PDF 服务                                                                          | 输入和输出各 10 MiB                               |
| 其他二进制或超限文件    | 按格式处理                           | 显示原因，保留下载入口                                                                               | P2 下载上限 64 MiB                                |

## 数据和权限

Provider 先按项目根校验路径并 stat，分段核验真实路径、版本、总长、偏移、块长和 EOF。PDF、图片和图纸在各自预算内组装。Altium 只将解析结果交给 renderer，远端切层通过同一受信 preview IPC 发起。工具栏提供下载；依赖本机文件路径的系统打开、工程文件修改和生产文件导出仅适用于本地项目。

媒体地址仅包含随机标识。默认 Studio session 的自定义协议只查找已打开预览的内存映射，映射绑定发起窗口及 Provider 已核验的读取函数。GET 支持完整、定长、开放结尾和后缀范围；HEAD 只返回头部，无效范围返回 416。流按消费者需求读取，取消、窗口销毁、文档导航、连接重置和组件卸载会中止传输或撤销映射。浏览器已取得的分段可以继续缓冲播放。凭证仅由主进程客户端使用。错误由界面提示，用户可以重新读取或选择本机下载位置。

## 真人验收

1. 使用一次性 CodexHost 项目和 Studio 配置，按 `scripts/codexhost-p2-p4-smoke.mjs` 文件头准备原有 P2–P4 环境，设置 CH_PROJECT、CH_HOME_PROJECT、CH_DATA、CH_ORIGIN。
2. 在仓库运行 `pnpm build`，再运行 `node scripts/codexhost-p2-p4-smoke.mjs`。脚本在 CH_PROJECT 的独有临时子目录生成 PDF、二进制 SchDoc、单层 Gerber、跨 UTF-8 边界的文本和 WAV，并复制仓库中的 MP4，结束后清理。检查 PDF 页面、Altium 图像、Gerber 图元、前缀长度和媒体 seek 后的播放进度。
3. 在远程文件树打开实际 LCD.PcbDoc，缩放、切换可用层并重新读取，再打开同名本地图纸，分别核对图形和工具栏。下载远程图纸并比对原文件。
4. 打开接近 64 MiB 的音视频，播放后拖动到末尾，再向前拖动。关闭标签后旧地址应失效。换版或断开主机后触发新的读取，确认不会拼接不同版本的数据，本地工作台仍可打开文件。
5. 打开超过 32 MiB 的图纸及超过 64 MiB 的媒体，确认显示对应上限；打开超过 2 MiB 的文本，检查提示并下载完整原文（64 MiB 以内）。

本轮未运行已连接 CodexHost 的 Electron 验收。真实 LCD.PcbDoc、不同编码器的 seek、真机断线与换版、关闭标签后的 Chromium 缓冲行为及本地工作台对照仍待验证。

## 工程验证

- Provider、媒体协议、连接存储和查看器的针对性测试共 38 项通过。
- 类型检查、ESLint、改动文件的 Prettier 检查及 smoke 脚本语法检查通过。全量 ESLint 使用 8 GiB Node 堆上限。
- 全量测试降低并发并放宽单项超时后（`pnpm test --maxWorkers=2 --testTimeout=20000`），5562 项通过、23 项跳过、14 项失败。下载位置的 13 项用例在主目录创建夹具时遇到 EPERM；另 1 项 macOS Claude 凭证隔离用例在嵌套沙箱中退出 71。此前普通并发运行中的超时和时序失败在这次复跑中通过。

## 改动文件

- `docs/design/codexhost-conversation-2026-12-06/remote-preview-implementation.md`
- `scripts/codexhost-p2-p4-smoke.mjs`
- `src/main/codexhost/codexhost-connection-store.ts`
- `src/main/codexhost/codexhost-media.test.ts`
- `src/main/codexhost/codexhost-media.ts`
- `src/main/codexhost/codexhost-remote-provider.test.ts`
- `src/main/codexhost/codexhost-remote-provider.ts`
- `src/main/codexhost/codexhost-workspace-ipc.ts`
- `src/main/index.ts`
- `src/main/runtime/core-services.ts`
- `src/main/runtime/main-window.ts`
- `src/preload/index.ts`
- `src/renderer/src/components/workbench/AltiumPreview.tsx`
- `src/renderer/src/components/workbench/GerberLayerPreview.tsx`
- `src/renderer/src/features/codexhost-workspace/CodexHostFileViewer.test.tsx`
- `src/renderer/src/features/codexhost-workspace/CodexHostFileViewer.tsx`
- `src/renderer/src/utils/hardware-files.ts`
- `src/shared/codexhost-workspace.ts`
- `src/shared/gerber-files.ts`
- `src/shared/ipc/codexhost-workspace.ts`

## 真机验收记录（2026-12-09，Claude）

隔离安装的 CodexHost 0.37.1（127.0.0.1:4410，独立数据目录）+ 真实 Studio：`scripts/codexhost-p2-p4-smoke.mjs` 15/15 通过。
新增覆盖：直接 PDF 分页渲染；生成的 SchDoc；用户真实项目的 `LCD.PcbDoc`（4,487,168 字节，元件 156、走线 3,811）与 `MCU.schdoc` 只读渲染；Gerber 绘图；大文本只显示前 2,097,151 字节；WAV、MP4 播放并拖动进度。原 P2–P4 项全部回归通过，日志中无令牌。

未验证：跨机下大文件与媒体分段读取的速度；KiCad 图形渲染（依赖本机 kicad-cli，远端只看源码）。
