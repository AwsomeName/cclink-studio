# ADR 0037：运行脚本、远程执行与提权外发在对话窗确认

- 状态：accepted（2026-12-01 用户确认常规命令不弹、本会话内同一脚本不再询问，并审阅通过本 ADR）
- 修订：[ADR 0041](./0041-owner-permissions-orca-aligned.md) 对 Owner 会话按权限级别处理本 ADR 三类（完全访问不再确认，代批档交 Owner 判断）；普通会话、短工作、定时任务不变。
- 讨论记录：[`docs/features/global-resources-discussion.md`](../features/global-resources-discussion.md) 第 5 节
- 修订：[ADR 0020 除删除/终止外自动允许](./0020-auto-except-destructive-permission-mode.md) 第 4 节“脚本文件执行按普通命令放行”及备选方案“对脚本文件执行也 fail-closed 被否决”。
- 关联：[ADR 0036 全局资源目录与“交给 AI”](./0036-global-resource-catalog-and-ai-exposure.md)

## 问题

ADR 0020 之后，除删除/终止类以外的 Bash 命令在两种自动模式下都直接放行，其中包括运行脚本文件、内联代码、`curl … | sh`、`sudo`、`git push --force`、上传文件。

ADR 0036 允许用户把主机和凭证交给 AI。用户要求（2026-12-01）：AI 执行高风险操作或运行脚本时，都在 Agent 对话窗弹确认。用户同时确认：

- 项目内常规命令（`pnpm test`、`pnpm build`、`make` 等包管理器脚本和构建工具）不弹确认；
- 运行脚本的确认允许“本会话内对此脚本不再询问”。

## 决策

### 1. 在 broker 中新增三类强制确认

`AgentToolAuthorizationBroker` 仍是唯一的策略判定入口。在 `deleteKillReasonFor` 旁新增按命令文本判定的 `riskyCommandReasonFor`，复用 ADR 0020 的分段、包装剥离、内联代码和命令替换递归分析。

| 类别     | 命中条件                                                                                                                                                                                                                                                 | 确认方式                               |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| 运行脚本 | 解释器带脚本文件操作数（`python`、`python3`、`node`、`deno`、`bun`、`ruby`、`perl`、`php`、`bash`、`sh`、`zsh`、`osascript`）；`./x`、绝对路径可执行文件；`source x`、`. x`；内联代码（`-c`、`-e`）；管道送入 shell 或解释器（`… \| sh`、`… \| python`） | 逐次确认；文件脚本可选本会话内不再询问 |
| 远程执行 | `ssh`、`scp`、`rsync`、`sftp` 指向 ADR 0036 标注为 `生产` 的主机；指向其他主机时，远程命令命中删除/终止、提权外发类                                                                                                                                      | 逐次确认，不可始终允许                 |
| 提权外发 | `sudo`、`su`、`doas`；`git push` 带 `--force`、`-f`、`--force-with-lease`；`npm`/`pnpm`/`yarn`/`cargo publish`、`twine upload`；`curl` 带 `-T`、`--upload-file`、`-F`、`-d @文件`、`--data-binary @文件`，以及 `wget --post-file`                        | 逐次确认，不可始终允许                 |

- **不属于运行脚本**：包管理器与构建工具，包括 `pnpm`/`npm`/`yarn run`、`npx` 运行已安装命令、`make`、`cargo`、`go`、`gradle`、`tsc`、`vitest` 等；不带脚本操作数的解释器调用，如 `node --version`、`python -m pytest`。
- ADR 0020 中 `sudo` 作为删除判定时的透明包装继续剥离；本 ADR 另外把 `sudo` 本身判为提权。
- `sshpass`（ADR 0036 密码主机登录方式）按透明包装剥离，连同其 `-e`、`-p`、`-f` 等参数，再按其后的 `ssh`、`scp`、`rsync` 判定远程执行；远程命令字符串同样递归分析。主机按 ADR 0036 目录中的地址或别名匹配 `生产` 标注。
- 一条命令同时命中多类时，取最严格的结果：只要命中删除/终止、远程或提权外发类，就不提供任何免问选项。
- 不论权限模式如何（含 `auto` 与 `auto-except-destructive`），这三类都强制确认；Owner、短工作的任务预授权（`authorizationSatisfied`）也不能豁免。定时任务继续沿用只读工具策略，本 ADR 不改变。
- Codex 的命令审批（`item/commandExecution/requestApproval`）已映射为 `Bash` 并经过同一 broker，因此两端规则一致。Codex 当前 `approvalPolicy: 'untrusted'` 只对它自认可信的只读命令跳过审批，这类命令不会命中上表。

### 2. 本会话内对同一脚本不再询问

- 只用于“运行脚本”类，并且命令有稳定的文件身份。
- 身份 = 会话 id + 解释器 + 脚本真实绝对路径（`realpath`）。
- 脚本内容被修改后不重新询问，以免打断“修改—运行”循环。用户已接受这项代价。
- 只保存在 broker 内存中，会话结束或 Studio 重启即失效；不写入设置，也不跨会话。
- 内联代码和管道执行没有稳定的文件身份，不提供此选项。

### 3. 确认卡内容

- 沿用现有对话窗确认卡和 `guard` 字段，显示类别原因，例如“运行脚本（python）需要确认”“远程执行：生产主机 db-1”。
- 运行脚本类附带有界预览：主进程读取脚本路径与前 20 行（上限 2 KB），由 preload 按上界校验后展示；无法读取时显示“无法读取脚本内容”，不阻止确认。
- 预览只在本机确认卡展示，不写入诊断日志。

## 不变量

- 策略判定只在 `AgentToolAuthorizationBroker`；`PermissionManager` 仍只持有模式并执行确认交互；“不再询问”只存在 broker 内存，不产生第二份持久权限状态。
- 删除/终止类继续不可被任何选项跳过（ADR 0020 不变）。
- 常规构建、测试命令继续自动放行，不回到“每条 Bash 都确认”。

## 识别边界（如实披露）

- 这是基于命令文本的静态提示，不是安全边界。`eval "$VAR"` 等动态构造按 ADR 0020 转为确认，但间接调用、编码等手法仍可能绕过。
- `pnpm run xxx`、`make` 执行的内容来自 `package.json`、Makefile；AI 改写这些文件后再运行，本 ADR 不会拦截。
- 已允许“不再询问”的脚本，其后续内容不再检查。
- 以上内容在设置页权限说明中写明，与 ADR 0036“风险由用户自行评估”一致。

## 备选方案

- **常规构建、测试也确认**：回到 ADR 0020 之前的低效状态，用户否决。
- **脚本内容变化后重新询问**：会打断反复修改再运行，用户选择不重新询问。
- **永久记住脚本授权**：跨会话后脚本可能已被改为其他用途，超出“本会话”范围，不采用。

## 验证

- 单元测试：分类器矩阵（三类命中与排除、复合命令、包装剥离、内联与管道）、多类命中取严格、免问身份与失效、预览上界。
- 既有 `delete-kill-policy` 与 broker 测试回归。
- `pnpm typecheck`、`pnpm lint`、`pnpm test`。
- 真实 Studio 验收，Claude Code 和 Codex 各做一遍：
  1. `pnpm test` 不弹确认；
  2. 运行新生成的 `python x.py` 弹确认并显示开头内容；选择“本会话内不再询问”，修改后再运行不弹；新会话中再次运行会弹；
  3. `python -c`、`curl … | sh` 每次都弹且无免问选项；
  4. `ssh` 到标注为 `生产` 的主机执行命令时弹确认；`sudo`、`git push --force` 弹确认且不可始终允许。
