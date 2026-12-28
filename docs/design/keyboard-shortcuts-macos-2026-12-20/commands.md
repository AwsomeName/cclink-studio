# macOS 命令对照表

[返回方案](./README.md) · [按键与焦点演示](./index.html)

当前列记录调整前的 macOS 出厂值，建议列对应新版布局，不含个人覆盖和 Electron 原生菜单。横线表示注册表无默认键。「可配置」表示建议提供可搜索的改键入口，初始留空。「统一」表示通过单一命令接管原生菜单已有或相邻的动作。旧版 48 个有键命令共 50 条绑定，46 个不同组合。新版 61 个有键命令共 66 条绑定，57 个不同组合。9 个按键由不同焦点复用。另有 10 项不设默认。

工作台指主窗口的 Studio 界面，包括浏览器工具栏。原生网页、远程桌面、独立窗口和弹窗的例外见[焦点规则](./README.md#焦点与冲突)。反引号键通常位于数字 1 左侧，⌘ 为 Command，⌥ 为 Option，⌃ 为 Control，⇧ 为 Shift，↩ 为 Return。

## 标签与终端

| 动作与命令 ID | 当前 | 建议 | 范围 | 处理 | 执行与例外 |
| --- | --- | --- | --- | --- | --- |
| 新建标签<br>`workbench.newTab` | <kbd>⌘T</kbd> | <kbd>⌘T</kbd> | 工作台 | 调整 | 网页与地址栏新建网页并聚焦网址。其他标签按偏好新建终端或 Markdown。Agent 输入时按当前组活动标签处理，不提交草稿。 |
| 新建终端<br>`terminal.newTab` | — | <kbd>⌃⇧&#96;</kbd> | 工作台 | 新增 | 固定开独立会话，目录取工作空间根目录。原生网页正文不接管，先按 ⌘L。CodexHost、离线或无 PTY 不回退本地。 |
| 切换到最近终端<br>`terminal.focusRecent` | — | <kbd>⌃&#96;</kbd> | 工作台 | 新增 | 同空间先找本组最近的交互终端，再找另一组。没有时新建。再次按返回离开前的内容，不杀进程。 |
| 新建 Markdown 草稿<br>`editor.newMarkdown` | — | <kbd>⌘N</kbd> | 工作台 | 新增 | 聚焦空白未命名文稿，不落盘。与个人笔记、运营稿分开。原生网页正文不接管。 |
| 直接新建网页<br>`browser.newTab` | — | — | 工作台 | 可配置 | 从任意工作台标签直达网页。默认通过 ＋ 或命令面板调用。 |
| 关闭当前标签<br>`workbench.closeTab` | <kbd>⌘W</kbd> | <kbd>⌘W</kbd> | 工作台 | 沿用 | 只关当前标签，沿用未保存与终端关闭策略。首页不关闭，不能继续落到关闭主窗口。 |
| 恢复最近关闭的标签<br>`workbench.reopenClosedTab` | <kbd>⇧⌘T</kbd> | <kbd>⇧⌘T</kbd> | 工作台 | 调整 | 包括 Markdown 正文。只恢复当前工作空间可恢复的批次。不保证重新启动终端进程。 |
| 上一个标签<br>`tab.prevTab` | <kbd>⌥⌘[</kbd> | <kbd>⌃⇧Tab</kbd> 或 <kbd>⇧⌘[</kbd> | 工作台 | 调整 | 按当前组视觉顺序循环，不跨组。旧键可自行保留。保留表单的普通 Tab。 |
| 下一个标签<br>`tab.nextTab` | <kbd>⌥⌘]</kbd> | <kbd>⌃Tab</kbd> 或 <kbd>⇧⌘]</kbd> | 工作台 | 调整 | 与 Safari 和终端的 Control-Tab 习惯一致。原有 Option 组合可留给代码折叠。 |
| 网页移到新窗口<br>`workbench.moveTabToNewWindow` | — | — | 网页 | 可配置 | 仅已支持分离的网页。不能把其他标签移到新窗口。 |

## 工作台与文件

| 动作与命令 ID | 当前 | 建议 | 范围 | 处理 | 执行与例外 |
| --- | --- | --- | --- | --- | --- |
| 命令面板<br>`workbench.showCommands` | <kbd>⇧⌘P</kbd> | <kbd>⇧⌘P</kbd> | 工作台 | 沿用 | 按名称、别名和按键搜索，回车执行。Esc 关闭并恢复原焦点。 |
| Studio 设置<br>`settings.open` | <kbd>⌘,</kbd> | <kbd>⌘,</kbd> | 工作台 | 沿用 | 沿用 Mac 设置入口。 |
| 快捷键设置<br>`preferences.openKeybindings` | — | — | 工作台 | 可配置 | 从命令面板或设置页进入。不引入连续按键。 |
| 打开项目<br>`workspace.open` | — | — | 工作台 | 可配置 | 保留现有项目选择器。⌘O 留给原生打开文件，不拿来打开项目。 |
| 保存当前内容<br>`workbench.save` | <kbd>⌘S</kbd> | <kbd>⌘S</kbd> | 当前内容 | 沿用 | 沿用编辑器、可写远程文件、任务等保存路径。保存任务不执行任务。 |
| 另存为…<br>`workbench.saveAs` | — | <kbd>⇧⌘S</kbd> | 当前内容 | 调整 | 只在支持另存为的文稿中唤起保存对话框。取消后不改变原文件。此命令当前已可配置。 |
| 在当前内容中查找<br>`workbench.find` | <kbd>⌘F</kbd> | <kbd>⌘F</kbd> | 当前内容 | 沿用 | 使用所属编辑器、网页、终端或预览器的查找栏。不可用时不打开项目搜索。 |
| 下一处匹配<br>`workbench.findNext` | — | <kbd>⌘G</kbd> | 查找 | 新增 | 已有查找词和匹配时定位下一处，保留查找栏内的回车。 |
| 上一处匹配<br>`workbench.findPrevious` | — | <kbd>⇧⌘G</kbd> | 查找 | 新增 | 仅使用本操作面的查找状态，保留查找栏内的 Shift-回车。 |
| 聚焦项目搜索<br>`workbench.showSearch` | — | — | 工作台 | 可配置 | 本机系统热键表中 ⇧⌘F 已启用，默认留空。仅聚焦该工作空间已有且接入的搜索入口，不自动查询。没有挂载搜索框时提示先打开支持搜索的文件面板。 |
| 重新加载 Studio 窗口<br>`window.reload` | <kbd>⌘R</kbd> | — | 工作台 | 撤键 | 保留命令面板和故障恢复入口。正常重载前检查未保存内容和活动任务，不能通过网页触发。取消默认键，不占 ⇧⌘R。 |

## 视图与分栏

| 动作与命令 ID | 当前 | 建议 | 范围 | 处理 | 执行与例外 |
| --- | --- | --- | --- | --- | --- |
| 切换侧栏<br>`workbench.toggleSidebar` | <kbd>⌘B</kbd> | <kbd>⌘B</kbd> | 非输入区 | 沿用 | 普通输入框不触发，正文优先加粗。终端输入不抢键。 |
| 向右拆分<br>`workbench.splitRight` | <kbd>⌘&#92;</kbd> | <kbd>⌘&#92;</kbd> | 工作台 | 沿用 | 沿用两组上限与首页、固定标签规则。可复制预览则复制，单实例移动。 |
| 聚焦左组<br>`workbench.focusLeftGroup` | <kbd>⌘1</kbd> | <kbd>⌘1</kbd> | 工作台 | 沿用 | 双栏才生效。Studio 保留组定位，不同时用数字切第几个标签。 |
| 聚焦右组<br>`workbench.focusRightGroup` | <kbd>⌘2</kbd> | <kbd>⌘2</kbd> | 工作台 | 沿用 | 双栏才生效，单栏不创建组。 |
| 移到左组<br>`workbench.moveTabToLeftGroup` | <kbd>⌃⌘←</kbd> | <kbd>⌃⌘←</kbd> | 工作台 | 沿用 | 移动当前标签，保留原会话。与系统桌面切换 ⌃← 区分。 |
| 移到右组<br>`workbench.moveTabToRightGroup` | <kbd>⌃⌘→</kbd> | <kbd>⌃⌘→</kbd> | 工作台 | 沿用 | 移动当前标签，不复制终端或会话。 |
| 合并所有组<br>`workbench.joinGroups` | — | — | 工作台 | 可配置 | 双栏时可用。 |
| 均分组宽度<br>`workbench.evenGroupWidths` | — | — | 工作台 | 可配置 | 双栏时可用。 |
| 切换窗口全屏<br>`view.toggleFullscreen` | — | <kbd>⌃⌘F</kbd> | 原生菜单 | 统一 | 保留 Mac 全屏语义，核对 Electron 菜单并复用窗口命令。远程桌面独占区遵循现有退出规则。 |
| 放大 Studio 界面<br>`view.zoomIn` | — | <kbd>⌘=</kbd> 或 <kbd>⇧⌘=</kbd> | 非网页 | 统一 | 等号与加号均可。通过现有界面缩放，不改网页比例。硬件键位以当前布局显示。 |
| 缩小 Studio 界面<br>`view.zoomOut` | — | <kbd>⌘-</kbd> | 非网页 | 统一 | 应用界面与网页比例分别控制，不叠加。 |
| 还原 Studio 界面<br>`view.zoomReset` | — | <kbd>⌘0</kbd> | 非网页 | 统一 | 只还原应用界面缩放。保留画布裸键 0 适应视图。 |

## 网页

| 动作与命令 ID | 当前 | 建议 | 范围 | 处理 | 执行与例外 |
| --- | --- | --- | --- | --- | --- |
| 聚焦并选中网址<br>`browser.navigate` | <kbd>⌘L</kbd> | <kbd>⌘L</kbd> | 网页 | 调整 | 地址栏和主窗口网页正文一致。压缩地址栏先展开。不能触发编辑器添加到会话。 |
| 刷新当前网页<br>`browser.reload` | — | <kbd>⌘R</kbd> | 网页 | 新增 | 只重载当前网页，复用现有按钮的正常刷新能力。不清缓存，不重载主窗口。地址栏有未提交改动时先保护输入。 |
| 后退<br>`browser.back` | — | <kbd>⌘[</kbd> | 网页 | 新增 | 复用本页后退，无上一页时禁用。保留正文列表缩进键。 |
| 前进<br>`browser.forward` | — | <kbd>⌘]</kbd> | 网页 | 新增 | 复用本页前进，无下一页时禁用。 |
| 放大网页<br>`browser.zoomIn` | <kbd>⌘=</kbd> | <kbd>⌘=</kbd> 或 <kbd>⇧⌘=</kbd> | 网页 | 调整 | 通过 BrowserManager 操作当前页，支持等号和加号，不改变 Studio 界面。 |
| 缩小网页<br>`browser.zoomOut` | <kbd>⌘-</kbd> | <kbd>⌘-</kbd> | 网页 | 沿用 | 只作用于当前网页。网页正文需通过受限桥接验收。 |
| 网页恢复 100%<br>`browser.zoomReset` | — | <kbd>⌘0</kbd> | 网页 | 新增 | 使用现有浏览器缩放入口，复位页面与视觉比例，不用重载补偿。 |

## Agent 与语音

| 动作与命令 ID | 当前 | 建议 | 范围 | 处理 | 执行与例外 |
| --- | --- | --- | --- | --- | --- |
| 显示或隐藏 Agent<br>`workbench.toggleAgentPanel` | <kbd>⌘J</kbd> | <kbd>⌘J</kbd> | 工作台 | 沿用 | 保留 Studio 已有面板习惯，保留输入草稿。 |
| 专注 Agent 对话<br>`workbench.focusAgentPanel` | <kbd>⇧⌘J</kbd> | <kbd>⇧⌘J</kbd> | 工作台 | 沿用 | 切到专注布局，保留当前会话。 |
| 新建项目会话<br>`agent.newConversation` | — | — | 工作台 | 可配置 | 保留各后端现有创建时机和权限，避免一按就创建远程资源。 |
| 显示项目会话列表<br>`agent.showConversations` | — | — | 工作台 | 可配置 | 沿用当前工作空间会话列表。 |
| 补充当前任务<br>`agent.supplementCurrentRun` | <kbd>⌘↩</kbd> | <kbd>⌘↩</kbd> | Agent 输入 | 沿用 | 只补充目标运行。目标过期或不支持则保留草稿，不降级为发送或中断。 |
| 添加选区到会话<br>`markdown.sendSelectionToConversation` | <kbd>⌘L</kbd> | <kbd>⌘L</kbd> | 编辑器 | 沿用 | 只在编辑器选区有效时添加。沿用大小和权限限制，不发送消息。 |
| 截取当前标签页到输入框<br>`agent.captureActiveTab` | — | <kbd>⌥⌘S</kbd> | 工作台、网页 | 新增 | 等同输入框工具栏的截图按钮，只加入草稿，不发送。没有可用输入框或标签页不可截取时提示原因。 |
| 开始或完成语音输入<br>`voiceInput.toggle` | <kbd>⇧⌘M</kbd> | <kbd>⇧⌘M</kbd> | 工作台 | 沿用 | 遵循麦克风授权，完成只落字，不发送。 |

## Markdown

| 动作与命令 ID | 当前 | 建议 | 范围 | 处理 | 执行与例外 |
| --- | --- | --- | --- | --- | --- |
| 撤销<br>`markdown.undo` | <kbd>⌘Z</kbd> | <kbd>⌘Z</kbd> | 正文 | 沿用 | 仅当前编辑器历史。其他输入框走原生撤销。 |
| 重做<br>`markdown.redo` | <kbd>⇧⌘Z</kbd> 或 <kbd>⌘Y</kbd> | <kbd>⇧⌘Z</kbd> 或 <kbd>⌘Y</kbd> | 正文 | 沿用 | 提示优先显示 Mac 的 ⇧⌘Z，兼容旧键。 |
| 粗体<br>`markdown.bold` | <kbd>⌘B</kbd> | <kbd>⌘B</kbd> | 正文 | 沿用 | 正文操作，不收起侧栏。 |
| 斜体<br>`markdown.italic` | <kbd>⌘I</kbd> | <kbd>⌘I</kbd> | 正文 | 沿用 | 只作用于当前文本。 |
| 删除线<br>`markdown.strike` | <kbd>⇧⌘S</kbd> 或 <kbd>⇧⌘X</kbd> | <kbd>⇧⌘X</kbd> | 正文 | 调整 | 移除与另存为相冲的别名，保留现有第二个组合。 |
| 行内代码<br>`markdown.inlineCode` | <kbd>⌘E</kbd> | <kbd>⌘E</kbd> | 正文 | 沿用 | 保留已建立的格式习惯，Mac 使用选区查找的习惯让位于正文格式。其他区域不占。 |
| 插入或编辑链接<br>`markdown.link` | <kbd>⌘K</kbd> | <kbd>⌘K</kbd> | 正文 | 沿用 | 保留链接习惯，不作为连续键前缀。终端内留给终端。 |
| 无序列表<br>`markdown.bulletList` | <kbd>⇧⌘8</kbd> | <kbd>⇧⌘8</kbd> | 正文 | 沿用 | 仅在正文中转换列表。 |
| 有序列表<br>`markdown.orderedList` | <kbd>⇧⌘7</kbd> | <kbd>⇧⌘7</kbd> | 正文 | 沿用 | 仅在正文中转换列表。 |
| 任务列表<br>`markdown.taskList` | <kbd>⇧⌘9</kbd> | <kbd>⇧⌘9</kbd> | 正文 | 沿用 | 不触发任何任务执行。 |
| 引用<br>`markdown.blockquote` | <kbd>⇧⌘B</kbd> | <kbd>⇧⌘B</kbd> | 正文 | 沿用 | 仅切换引用样式。 |
| 代码块<br>`markdown.codeBlock` | <kbd>⌥⌘C</kbd> | <kbd>⌥⌘C</kbd> | 正文 | 沿用 | 仅在正文焦点生效。图片焦点保留复制来源。 |
| 硬换行<br>`markdown.hardBreak` | <kbd>⌘↩</kbd> | <kbd>⌘↩</kbd> | 正文 | 沿用 | 不触发 Agent 或 Git。表格内部局部键另列。 |
| 正文段落<br>`markdown.paragraph` | <kbd>⌥⌘0</kbd> | <kbd>⌥⌘0</kbd> | 正文 | 沿用 | 恢复普通段落。 |
| 1 级标题<br>`markdown.heading1` | <kbd>⌥⌘1</kbd> | <kbd>⌥⌘1</kbd> | 正文 | 沿用 | 切换为 1 级标题。 |
| 2 级标题<br>`markdown.heading2` | <kbd>⌥⌘2</kbd> | <kbd>⌥⌘2</kbd> | 正文 | 沿用 | 切换为 2 级标题。 |
| 3 级标题<br>`markdown.heading3` | <kbd>⌥⌘3</kbd> | <kbd>⌥⌘3</kbd> | 正文 | 沿用 | 切换为 3 级标题。 |
| 4 级标题<br>`markdown.heading4` | <kbd>⌥⌘4</kbd> | <kbd>⌥⌘4</kbd> | 正文 | 沿用 | 切换为 4 级标题。 |
| 5 级标题<br>`markdown.heading5` | <kbd>⌥⌘5</kbd> | <kbd>⌥⌘5</kbd> | 正文 | 沿用 | 切换为 5 级标题。 |
| 6 级标题<br>`markdown.heading6` | <kbd>⌥⌘6</kbd> | <kbd>⌥⌘6</kbd> | 正文 | 沿用 | 切换为 6 级标题。 |
| 增加列表层级<br>`markdown.indentList` | <kbd>⌘]</kbd> | <kbd>⌘]</kbd> | 正文 | 沿用 | 仅当前列表，不触发网页前进。 |
| 减少列表层级<br>`markdown.outdentList` | <kbd>⌘[</kbd> | <kbd>⌘[</kbd> | 正文 | 沿用 | 仅当前列表，不触发网页后退。 |
| 插入完整日期时间<br>`markdown.insertDateTime` | <kbd>⌥⌘T</kbd> | <kbd>⌥⌘T</kbd> | 正文 | 沿用 | 要求光标在可编辑正文中。 |
| 插入时间<br>`markdown.insertTime` | <kbd>⇧⌘T</kbd> | <kbd>⌥⇧⌘T</kbd> | 正文 | 调整 | 为恢复标签让出旧键。与插入完整日期时间同属 T 键，保留命令入口。 |
