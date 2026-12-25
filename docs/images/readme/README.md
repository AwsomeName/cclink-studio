# 首页截图与动态图来源

首页使用真实应用截图、隔离环境录制的真实应用动态图（GIF）及架构示意插图。文档编辑、能力示意和文章发布图直接引用仓库中的原图。

| 文件 | 内容 | 拍摄/录制版本 |
| --- | --- | --- |
| `workbench-tour.gif` | 隔离演示项目：文件树、Markdown 渲染、源码标签、真实本地 PTY 执行命令与左侧「全部」能力抽屉 | v0.3.40 |
| `agent-slots-demo.gif` | 隔离演示环境：右侧新建会话输入提示词、底部多后端算力位菜单与全新「服务商与密钥 / 外观 / 编辑器」设置页 | v0.3.40 |
| `navigation-and-themes.gif` | 隔离演示环境：项目首页、左栏导航一键收展、全局搜索、命令面板与外观设置 | v0.3.40 |
| [studio-writing.jpg](../../../promotion/assets/screenshots/studio-writing.jpg) | 本地文件、Markdown 编辑器及待发送的 Agent 指令 | v0.1.118 |
| `browser-workspace.jpg` | 多项目工作空间、文件树、内嵌浏览器与会话列表 | v0.1.134 |
| `pcb-agent.jpg` | Altium PCB 只读预览与 Agent 项目解读 | v0.1.134 |
| [toutiao-plan-result.jpeg](../../../artifacts/article-day192-20260922/toutiao-plan-result.jpeg) | 头条发布分步计划与公开页面核验 | v0.1.94 |
| `conversation-terminal.png` | 会话代码块关联终端与交互输入 | v0.1.131 |

三张 v0.3.40 动态 GIF 均在隔离临时 `userData` 与虚构演示项目 `smart-wearable-demo` 中启动真实 Electron 应用通过 Playwright 抓帧、由 ffmpeg 调色板编码生成，不包含任何个人账号、真实目录路径或私有项目信息。

文档截图来自本地宣传素材的 `assets/screenshots/studio-writing.jpg`，使用专门准备的演示文档，输入框中的指令尚未发送。

浏览器和 PCB 截图由用户在本次会话提供，并于 2026-11-10 明确同意两张原图公开到 GitHub，包括图中可见的项目目录、会话标题和服务 IP。截图中的网页与对话属于实际使用内容，不作为项目官方技术结论或时效信息。

文章发布图来自仓库已有公开材料 `artifacts/article-day192-20260922/toutiao-plan-result.jpeg`，是单条历史任务的实测结果，不代表所有平台或账号均能自动发布。

终端图来自 `studio-command-run-smoke-oJtuM6/interactive-command.png` 的真实 Electron 验收，完整流程说明见 `docs/features/conversation-command-run.md`。Agent 消息使用固定夹具；中央为真实 PTY 执行 `python3 prompt.py` 并输入 `READY` 后的回显，不将其描述为真实模型生成命令。

后续新增截图优先使用演示资料；未经授权的账号、服务地址和个人会话不进入首页。
