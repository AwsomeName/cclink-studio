# Agent 完全访问修复复审

2026-12-25 · 审查 `2e4d54f5..cbb902a2`，对照[上轮报告](agent-full-access-2026-12-24.md)、[ADR 0062](../decisions/0062-agent-full-access.md)和[验收矩阵](../features/agent-system.md#完全访问验收)。

**在本地判定或授权链上复现 8 处误拦截，其中 1 处确认由这次修改引入。** 同一判断影响多种输入或多个后端只计一次。建议先处理会改变整轮权限的绘板识别、未归档会话挂页，以及新增的调度路径回归。此次只复审，未改执行逻辑或测试。

## Cloudflare

普通本地项目和项目 Bot 主聊天各验证 7 个只读动作。模拟项目 A 仍打开、B 在前台，A 处于「全部 → 完全访问」并挂载网页。由实际授权服务决定放行，将其返回的确认标记传给实际云模块，替代 Bot 身份服务和云服务。两组的 `cloud_manage`（accounts、discover）和 `cloud_service`（list、status、logs、usage、versions）共 **14 次均到达 A 的模拟服务**。未复现两个工具同时不可用。

`agent-core/tools/agent-tool-authorization-broker.ts:677–689` 会给完全访问 Bot 返回确认标记。原项目身份核对也没有要求原项目始终在前台。没有连接 Cloudflare、读取真实账号或执行写入。原截图缺少该轮实际作用域、挂载和宿主授权记录，不能把以下其他入口的问题归因到该轮。

## 8 处可复现问题

代码位置相对 `src/main/`，行号对应 `cbb902a2`。命令只传给策略函数，未实际运行。以下对照可直接用于新增回归。

### 1. 普通提问或固件任务触发专用绘板会话

`eda/board-design.ts:17–60`、`agent/agent-bridge.ts:486–538`。不挂板时，“PCB 布线规则是什么？”“不要改板，只分析 PCB 布线”“给控制板固件添加串口日志”均命中绘板。非本机 Codex 会被拒，本机 Codex 会收窄工具，续聊也可能沿用绘板状态。上次修过的“PCB 布线有什么注意事项？”已正常。

还存在反向误判，“检查 PCB 并修复布线”未命中。应验证问答、固件修改和明确改板三类意图，并检查下一轮是否仍保留预期工具。

### 2. 未归档会话挂网页仍会丢失本机工具

`ipc/agent-ipc.ts:390`、`agent/agent-bridge.ts:1145–1164`。同为交互消息、「全部」、完全访问、一个本会话网页，实际发送计划对 local 返回 `browserAttachment=true`，对 global 返回 `forceVisibleBrowser=true`。后者关闭 Codex 原生工具，两种 Claude 的普通内置工具仅留 WebFetch，见 `agent-core/backends/local-codex-backend.ts:318–325` 和 `local-claude-code-backend.ts:907–916`。

应保留未归档会话原有的非项目能力。显式浏览器范围仍只操作指定页面，云服务仍要求项目归属。

### 3. Claude 把项目相对路径当成系统程序（新增回归）

`agent-core/backends/claude-native-scheduling-policy.ts:199–219,269–289,314–322`。同一组输入分别调用父提交与本次提交的调度检查。原先通过的 `git add bin/batch` 和 `Write(file_path="bin/batch")` 现在分别返回 `SYSTEM_SCHEDULER_COMMAND_BLOCKED` 和 `NATIVE_SCHEDULING_FILE_BLOCKED`。同一项目文件用绝对路径写入通过。

命令预检用根目录解析相对路径，文件检查又丢弃了绝对路径标记。应按真实工作目录和目标校验，保留实际系统调度器、配置与链接目标检查。

### 4. Claude 把多行输入正文当成命令

`agent-core/backends/claude-native-scheduling-policy.ts:214–244,324–347`、`local-claude-code-backend.ts:1088–1099`。把下列两段分别传给 Bash 预检，均在统一授权前命中系统调度。第一段在父提交也能复现。

```sh
cat <<'EOF'
at noon
EOF

python3 - <<'PY'
batch = [1,2]
PY
```

普通引号内的换行已通过。需区分数据、解释器输入与真实调度命令，另测结束标记之后的真实命令。

### 5. Bot 把只读命令和搜索文字当成记录修改

`agent-core/tools/owner-tool-policy.ts:76–132`。授予 Bot 对自己交办目录的读取权。读取同一个文件，`head -n 5` 通过，`head -n5`、`grep -in error` 和 `cat 文件 | head` 报不能修改记录。即使目标是普通源码目录，`rg "交办" src` 的搜索词也被解析成受保护路径。

应覆盖同义参数、文本操作数和管道，继续拒绝写入或搬移受保护记录。

### 6. Claude Bot 从项目根搜索普通源码被拒

`owner/owner-desk-files.ts:13–32,72–76`、`agent-core/backends/local-claude-code-backend.ts:1110–1127,2007–2019`。即使尚无交办，规范化后的保护列表也含项目的“交办”目录。完全访问时，默认根目录的 `Glob(pattern="src/**/*.ts")` 返回路径错误，改成 `path="src"`、`pattern="**/*.ts"` 通过。Grep 默认根目录与显式 src 也有同样差异。

应先核对搜索实际覆盖范围，确保普通源码可搜、未授权记录不可读。无法安全排除子树时，提示可用的搜索根。

### 7. macOS 上其他 Bot 新增交办会中断当前授权

`owner/owner-tool-authority.ts:72–85`、`owner/affair-directory.ts:1499–1516`。在已安装命令执行器的 Bot 主聊天上下文中调用实际授权函数。初始“交办”整棵子树已禁止访问。模拟其他 Bot 在其中新增目录，当前 Bot 没有读权变化，下一次核验仍要求开始新一轮。原因是按路径列表逐项比较，没有区分冗余拒绝项和真实撤权。

应同时测冗余子目录、本人交办转交和新增独立保护目录。后两种情况必须使过期授权失效。

### 8. 普通导航和搜索被判为最终提交

`mcp/modules/browser/index.ts:1415–1418,1599–1640`。给实际判断函数提供唯一匹配的模拟元素，“提交记录”、Design、Payload 和 Search 已通过。“查看提交记录”“发布历史”“支付方式”和普通表单里的“搜索文章”提交按钮仍判敏感。关联浏览器任务走到这一通用分支会暂停转人工。

应结合导航目标和表单语义验证，保留真实支付、删除、授权和最终发布确认。

## 未计入 8 处的边界与疑点

- Claude 限定编辑器或 Android 时，域内带 MCP 前缀的工具能通过。ToolSearch、Bash 均被拒并错误提示“该操作需要本轮完全访问”。范围限制应保留，错误应说明实际目标。ToolSearch 是否影响延迟加载、SDK 资源工具是否有未登记别名，需采集实际 SDK 工具清单与调用事件。
- 未归档会话中的文件传输、编辑器目录操作仍有项目路径前提。需核对是否应在缺少目标时隐藏或解释。不能据此给未归档会话绑定任意项目。
- 存在受保护空间源码时，Codex 拒绝接入无法隔离写入的外部 HTTP MCP，符合 [ADR 0068](../decisions/0068-custom-workspace.md)。外部 MCP 的当前项目开关、只读评审委派、用户禁用、身份归属、专用任务和真实平台授权继续保留。

## 验证范围

Claude Opus 5.6 分四组复审完整 38 文件差异、运行时与宿主、21 个 MCP 模块入口及相关服务、Bot 和委派与远端适配。另用本地源码函数、内存提取的发送计划和路径检查、模拟依赖做对照。22 个相关 Vitest 文件共 658 项通过，1 项真实 Codex 测试按环境条件跳过。没有进行真实桌面、线上 Cloudflare、远端设备或所有后端的端到端验收。

下一轮验收应从发消息开始，核对工具清单、直接调用、实际执行、续接与切档后的下一轮。用同一组样例对照完全访问、自动、严格、显式目标、禁用和越界，检查允许与拒绝两侧。
