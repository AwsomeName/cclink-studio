# 科技日报验收

> 规格：[personal-techdaily.md](../features/personal-techdaily.md) §15。

## 2027-01-02 配置与试采（真实 Electron，SearXNG 用本机替身）

结论：项目设置里的科技日报配置、SearXNG 测试连接、保存、试采和重启恢复在真实 Electron 中通过。
本节验证配置和试采，未连接真实搜索服务或验证 AI 成稿。

复现：

```bash
pnpm exec electron-vite build --outDir .cache/techdaily-build
```

```bash
DIARY_BUILD=.cache/techdaily-build node scripts/techdaily-settings-smoke.mjs
```

脚本使用自建的隔离 home/profile，并在本机起一个要求 Basic 认证、记录请求参数的 SearXNG 替身（返回 5 条：两条当天新闻、
一条百科、一条非白名单引擎、一条旧闻）。

| 步骤                                   | 结果                                                                                                                                                 |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 首次打开项目设置 · 我的空间            | 显示“还没有设置文件……9 个领域、54 个搜索词”；默认选中“跟随 Studio 联网搜索”，显示“✗ 联网搜索未启用”和“打开联网搜索设置”                                               |
| 首次保存后将 `search_provider` 手改为 `deepseek` 并重新读取 | 界面和主进程均使用 `web_search`，磁盘仍为旧值。修改预算并保存后写回 `web_search`。 |
| 选 SearXNG，填地址和错误密码，测试连接 | “SearXNG 拒绝访问：请检查访问凭证”                                                                                                                   |
| 改正密码再测                           | “连接成功：5 条结果，其中 4 条来自采用的引擎，3 条带日期”，显示引擎分布；请求只有 `q/format/categories/language`，`categories=news`，无 `time_range` |
| 保存 SearXNG 连接                      | `userData/techdaily/searxng.json` 有地址、无密码；密码只在凭证文件 `extension:searxng:default`                                                       |
| 开启、单次上限改 3、保存               | `科技日报/设置.yaml` 按默认词表创建，注释保留，`enabled: true`、`search_provider: searxng`、`daily_call_limit: 3`，不含 SearXNG 地址                 |
| 试采一轮                               | 3 次搜索 → 原始 15、黑名单 3、引擎 3、过期 3、留下 6（带日期 100%），本机库新增 6；“提前停止：达到单次调用上限 3”                                    |
| 手改 `设置.yaml` 后重新读取、重启      | 搜索服务、地址、上次测试结果、开关恢复；手改内容保留                                                                                                 |

历史截图（旧版界面）
[T2a 测试连接](../design/techdaily-2026-11-25/acceptance/T2a-searxng-test.png)、
[T2 保存](../design/techdaily-2026-11-25/acceptance/T2-settings-searxng.png)、
[T3 试采](../design/techdaily-2026-11-25/acceptance/T3-trial-collect.png)。

验收中发现并修复：单选框被项目设置表单的通用输入样式撑满整行；达到调用上限时当前领域已搜到的结果被丢弃；
保存前做的测试结果在重启后丢失；切换到未保存的 SearXNG 时仍显示原渠道的状态。

未验证：真实 SearXNG（地址待提供；需服务端开启 JSON 输出；重定向按错误处理）、真实 Studio 上游搜索（隔离配置未启用联网搜索）、
对 Argus 当日入选的覆盖率。

2027-01-02 复跑手动生成脚本时，隔离配置没有可用的本机 AI。第 3 步搜索已完成，第 7 步显示 AI 精选失败。`RESULT PASS (failed)` 表示失败展示符合预期，未验证本次完整成稿。

## 2026-11-26 侧栏、日历与手动生成（真实 Electron，SearXNG 替身 + 本机 Codex 真实成稿）

结论：从侧栏到生成当天日报的闭环在真实 Electron 中通过，AI 精选与成稿由本机 Codex 真实完成（16 秒 + 32 秒）。
**新闻来自本机 SearXNG 替身（每个搜索词返回两条带当天日期的占位标题），不是真实新闻**；日报内容因此只能证明流程，不能证明质量。

复现：

```bash
pnpm exec electron-vite build --outDir .cache/techdaily-build
```

```bash
DIARY_BUILD=.cache/techdaily-build node scripts/techdaily-report-smoke.mjs
```

| 步骤                       | 结果                                                                                                                                                                                                                             |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 侧栏点“科技日报”           | 日历变为“科技日报日历”，预置的前两天日报带圆点，“本月 1 份日报”；今天显示“今天的科技日报还没生成”和“生成今天的日报”                                                                                                              |
| 点有日报的那天             | 中间编辑器打开该天 `MMDD.md`，显示“示例头条”                                                                                                                                                                                     |
| 回到今天点“生成今天的日报” | 执行详情出现，“正在生成”；第 3 步显示“模型能力 · 第 2/6 次 · 已留下 2 篇”等真实计数                                                                                                                                              |
| 完成                       | 10 步：1–8、10 完成，9“模型能力榜尚未接入”跳过；用时 67 秒；写入 `科技日报/2026/11/1126.md`，5 条均有原文链接；编辑器直接显示日报（头条解读、分领域、开源热点、论文前沿、今日趋势、数据口径），日历今天出现圆点，“本月 2 份日报” |

GitHub 与 arXiv 为真实公开接口（各取到 3 条）。截图：
[R1 侧栏与今天](../design/techdaily-2026-11-25/acceptance/R1-sidebar-today-empty.png)、
[R2 过去的日报](../design/techdaily-2026-11-25/acceptance/R2-past-report.png)、
[R3 生成中](../design/techdaily-2026-11-25/acceptance/R3-generating.png)、
[R4 完成](../design/techdaily-2026-11-25/acceptance/R4-outcome.png)。

验收中发现并修复：编辑器工具栏里“执行详情 / 重新生成”被工具栏 28px 图标按钮宽度压在一起（改为文字按钮宽度，生成时间放进悬停提示）。

### 2026-11-26 第二轮：模型能力榜 + 单行执行条

用户反馈（用真实 DeepSeek 生成一份后）：执行详情占半页，应只留一行，正文为主；缺模型排行。同一脚本重跑：

| 步骤     | 结果                                                                                                                                |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 生成中   | 正文区只有“正在生成今天的科技日报”；底部一行（高 ≤ 40px）：状态 · 10 个步骤小标签 · 当前步骤详情（“第 n/6 次”真实计数）· “停止”     |
| 完成     | 编辑器占满高度，执行条仍是一行（脚本断言编辑器高度 > 执行条 8 倍），右侧为“重新生成”                                                |
| 第 9 步  | 真实读取 6 个公开榜单页：“6 个榜单今日更新；已写入 科技日报/榜单.json”；`榜单.json` 含 代码、Agent、多模态、图片生成、视频生成、ASR |
| 日报正文 | 头条之后“模型能力榜”：每榜 5 行（# / 模型 / 机构 / 得分 / 变化）与口径、数据源、抓取日期                                            |

截图：[R3 生成中](../design/techdaily-2026-11-25/acceptance/R3-generating.png)、
[R4 完成](../design/techdaily-2026-11-25/acceptance/R4-outcome.png)、
[R5 模型能力榜](../design/techdaily-2026-11-25/acceptance/R5-leaderboard.png)。

验收中发现并修复：步骤小标签被 `.personal-diary-home button` 的边框底色覆盖，详情被挤成“更新模型能…”（选择器加 `.techdaily-runline` 前缀、详情最小宽 240px）。

“变化”列首次运行都是“—”或空：名次变化要第二天再生成才有对比。

未验证：真实 SearXNG、榜单观察区（未实现）、热点补采、线索去重、跨天去重的实际效果（定时生成见下节）。

## 2026-11-30 默认每天自动生成与补生成（真实 Electron，ADR 0029）

```bash
pnpm exec electron-vite build --outDir .cache/techdaily-build
DIARY_BUILD=.cache/techdaily-build node scripts/techdaily-auto-smoke.mjs
```

当前脚本在项目时区 06:10 前检查当天调度和 Studio 未启用提示，过点后检查默认补生成。随后切到本机 SearXNG 替身，验证停止、重启和 3 次请求预算。

历史记录使用隔离 profile、全新我的空间、SearXNG 本机替身，结果 `RESULT PASS (report)`（18:04–18:10）。

| 步骤         | 实际结果                                                                                                                                                                                |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0 默认开启   | 不碰任何设置（没有 `设置.yaml`），绑定我的空间后当天页显示“今天的生成时间已过，HH:MM 自动补生成。”，约 30 秒后自动开始（`trigger: catch-up`）；没配搜索服务时如实失败为“联网搜索未启用” |
| 1 设置       | 项目设置“什么时候生成”改为两分钟后并保存：`设置.yaml` 写入 `generate_at`、`catch_up: true`，页面显示“下一次：今天 HH:MM”                                                                |
| 2 到点       | 不点任何按钮，到点当天页执行条显示“定时 · 正在生成”；用户点“停止” → `stopped`                                                                                                           |
| 3 重启       | 当天已停止：重启后 45 秒内不再自动生成                                                                                                                                                  |
| 4 补生成     | 删掉当天记录后重启：先显示“今天的生成时间已过，HH:MM 自动补生成。”，约 30 秒后“补生成 · 正在生成”，本机 Codex 真实成稿，日历当天出现日报                                                |
| 5 已有日报   | 重启后不再生成                                                                                                                                                                          |
| 6 关闭补生成 | `catch_up: false` 后重启：不生成，页面显示“下一次自动生成：M/D HH:MM。”                                                                                                                 |

截图：[A0 默认开启](../design/techdaily-2026-11-25/acceptance/A0-auto-default-on.png)、
[A1 设置](../design/techdaily-2026-11-25/acceptance/A1-auto-settings.png)、
[A2 到点自动开始](../design/techdaily-2026-11-25/acceptance/A2-auto-scheduled.png)、
[A3 待补生成](../design/techdaily-2026-11-25/acceptance/A3-auto-catch-up-pending.png)、
[A4 补生成中](../design/techdaily-2026-11-25/acceptance/A4-auto-catch-up-running.png)、
[A5 补生成结果](../design/techdaily-2026-11-25/acceptance/A5-auto-catch-up-outcome.png)、
[A6 补生成关闭](../design/techdaily-2026-11-25/acceptance/A6-auto-catch-up-off.png)。

验收中发现并修复：

- 自动生成原先默认关闭，而手动生成不看开关——手动生成过的用户到点也从不自动生成（用户 11/28、11/30 两次撞上）。改为默认开启，只有 `enabled: false` 才关。
- 启动时还没有我的空间（或设置随同步晚到）时排期为空且永不重读；改为绑定我的空间立即重排、每 5 分钟重读。
- Electron 默认 en-US 区域，时间显示成“05:50 PM”；科技日报页面统一 24 小时制。
- 一次压测中补生成的本机 AI 成稿超时（“Agent 生成超时”），如实记为失败；下次重启或到点会重试。

未验证：电脑睡眠跨过设定时间后唤醒的真实表现（单测覆盖）；多设备同时开启时的重复生成。

## 2026-12-01 模型能力榜补上具身智能（真实 Electron + 真实榜单页）

用户反馈“模型榜单缺少具身模型的能力”。`techdaily-report-smoke` 重跑，`RESULT PASS (report)`：第 9 步“7 个榜单今日更新”，
`榜单.json` 依次为 代码、Agent、多模态、**具身智能**、图片生成、视频生成、ASR；日报正文“多模态”之后出现“具身智能”表
（ERQA，llm-stats.com，当日前 5：Qwen3.8 Max 77.8%、Qwen3.8 Flash、Seed 2.1 Pro、Seed 2.1 Turbo、Qwen3.7-Plus），
口径注明“非实机策略榜”。截图：[R6 具身智能榜](../design/techdaily-2026-11-25/acceptance/R6-leaderboard-embodied.png)。

顺带修了验收脚本：月初 1–2 号“过去某天”被算成两天后的日期，日历不计入，导致假失败；现改为总取两天前（必要时翻到上个月）。

未覆盖：机器人策略（VLA）实机榜——RoboArena 没有可直接读取的页面，暂不接入。
