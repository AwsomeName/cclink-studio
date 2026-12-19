# 按需接管第 3 阶段验证记录

**用户功能进度**　普通 Studio 仍使用原来的 Playwright 端口连接。按需接管仅在隔离构建启用。没有访问 Google、OpenAI 或真实账号，未验证第三方登录结果。

**工程准备度**　通过本机 HTTP 向真实 McpToolHost 派发浏览器工具，经过 BrowserToolModule、BrowserTaskRuntime、BrowserManager 和 PlaywrightBridge 操作 Electron WebContentsView。开发版和临时 ASAR 应用均通过任务验证。44 个工具中有 34 个成功执行，另 10 个验证了普通任务的权限限制。

## 复现与结果

在 macOS 中运行 `pnpm smoke:browser-on-demand`。只复查开发版任务可运行 `node scripts/browser-on-demand-smoke.cjs --tasks-only`。检查 [任务脚本](../../scripts/browser-on-demand-tasks.cjs) 输出的 `passed` 和 `deniedOnly`，并核对最后的 `Removed`。无需启动现有 Studio 或登录。

1. 无任务时查询项目标签，不产生页面连接。直接读取未绑定页被拒绝。允许的导航在后台新开页面。用过期轮次对 44 个工具逐一发送空参数请求，均返回错误，当前任务没有新增动作记录。部分请求也可能因参数不完整被拒绝。另有任务授权单测覆盖身份和代次不匹配。
2. 两个会话分别操作 A、B。验证标题、标签信息、表单读写、选择、按键、滚动、悬停、拖放、截图、同源 iframe、等待和导航。暂停 A 后 B 仍能操作。模拟人工修改 A，恢复后先重新观察才能继续写入。模拟密码字段触发转人工，字段仍为空。
3. 在写入隐藏输入框的等待期间主动断开调试连接，任务报告结果未知，拒绝直接重写。重新读取确认字段为空。另在等待选择器时取消会话，确认连接释放。已被服务端受理但回执丢失的场景留给事务验证。
4. 验证原生对话框取消、弹窗接纳与关闭、刷新和前进后退。连续新建两个后台标签，切回第一个，核对标签 ID 和标题，再读写未展示的输入框。用户前台仍在 A，不能切换或关闭用户的 B。
5. 校验文件选择后的内容，未向外部发送文件。用本地下载核对归属、跨页拒绝、暂存和保存后的字节。诊断可读到警告级别，不包含测试控制台正文，采集范围注明 `native-navigation`。网络摘要限主框架导航，未覆盖子资源、页面正文或完整挑战识别。

以下 10 个工具即使模拟确认通过，普通网页任务仍按原策略拒绝。它们在允许使用的专有流程中还需单独验证，不能计入成功执行数。

- `evaluate`、`frame_execute`、`mouse_click`、`set_auto_dialog`
- `get_network_logs`、`get_console_logs`、`intercept_request`、`mock_response`、`clear_intercepts`、`clear_cookies`

## 改动边界与待验项

- 主进程按项目、会话、运行轮次、任务、账号租约、Profile、View 代次、WebContents 和 Session 校验目标。按需模式不从全局活动页补选目标。暂停、转人工、取消、结束或变更归属时撤销授权。工具主机通过独立的会话结束信号释放借用的页面。正常结束不会触发其他工具的取消信号。未新增产品 IPC 或工具权限。
- 修复后台页面节流导致输入等待、未展示页面视口为空以及已销毁页面释放时报错的问题。接管结束恢复节流设置。保留旧路径在 Playwright 尚未认领页面时列出标签的行为。按需模式在尚未连接 V2EX 发布页时，对可能提交的点击或回车保守要求确认。
- 本地工作树使用 Electron 43.1.1 和 Playwright Core 1.60.0。8 组隔离检查通过，含旧路径对照、单页、生命周期、重启及任务。本轮的临时目录均已核对回收。旧历史导航 API 有弃用提示，macOS 偶发进程调度警告。24 个相关测试文件共 471 项通过，受影响的 20 个 TypeScript 文件定向类型检查、ESLint 和格式检查通过。未执行全仓 `pnpm verify`。
- [启动脚本](../../scripts/browser-on-demand-smoke.cjs)使用临时 HOME、userData、本机站点和模拟会话。仅独立旧版对照组启用 Chromium 调试端口。任务组使用回环 MCP 服务，模拟确认、未登记账号查询和新标签的渲染端响应。未启动外部 Agent、完整工作台或正式安装包。
- 第 4 阶段仍需对照账号隔离、Cookie、跨源 iframe、缩放、代理、弹窗和下载竞态等场景。发布事务、完整应用人工验收和默认切换按[后续计划](../features/browser-on-demand-automation-plan.md)执行。退出临时进程即可回到默认路径。
