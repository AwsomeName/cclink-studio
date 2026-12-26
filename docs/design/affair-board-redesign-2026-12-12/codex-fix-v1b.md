# 合并前自查意见：affair-board-v1 还要修的 6 处（Claude，2026-12-13）

> **历史任务**　保留当时的执行要求供追溯。交办看板与待决操作的分工见[定稿](principles.md)。

对分支 `affair-board-v1`（37d14c94）做了逻辑自查。前面 4 处已修好；下面 6 处修完才合并。修完在同一分支追加提交。

## 必须修

1. **“单 Bot 免打扰”开关失效，说明文字还在描述旧行为**（`owner-override-settings.tsx:183`）。分支删掉了所有读取 `doNotDisturb` 的地方（`owner-desk-surface` 的 DeskAsks 条件、`owner-tree` 的 quiet、`owner-contacts` 的弱化样式、`owner-signals` 的 urgent 计数）。
   按新原则重新定义：免打扰的 Bot，**右栏待决卡照常显示**（这是唯一能处理的地方，不能藏）；但它的事务不在左栏亮圆点、不计入顶栏 Bot 面板开关上的数字、不计入底栏“其他项目待决”，项目标签上也不亮点。说明文字改成：“这个 Bot 的待决只在它自己的面板里出现，其他地方不提醒。”补单测。
2. **“全局红点提醒”（`reminders.topbarCount`）开关不再生效**（`owner-settings.tsx:370`，`owner-instance-settings.tsx:312`）。让顶栏 Bot 面板开关上的待决数字遵守它：关闭时不显示数字。补单测。
3. **确认 / 采纳 / 撤回入口仍是严格 revision 比对**（`owner-runtime.ts` 的 `shown()`，用于 `confirmResearch`、`withdrawProposal`、`confirmAmendment`）。看板编辑已改为指纹比对，这三个入口在点击前只要有别的写入推进了 revision，就会误报“方案已变化”。改成和 `editPlan` 一样：用 `planEditStamp`（方案、授权边界、暂停状态、待确认变更）比对，只有这些变了才拒绝；比对放在主进程写队列里。补单测：期间只有回执写入，确认成功；期间方案变了，确认被拒。

## 应该修

4. **执行中改任何方案字段都会暂停执行**（`affair-directory.ts` 的 `checkDeskChanges`）。`principles.md` 第四节约定：只有授权边界（本地只读目录、联网上限、可写子目录）变化才先安全暂停；只改验收清单时不暂停，只在右栏生成“按新版继续吗”的待确认卡。照此实现，补单测。
5. **编辑指纹里含当前时间**（`planEditStamp` 中的 `proposal.expiresAt > Date.now()`），修订提议在读取和提交之间过期会误拒。把与当前时间有关的判断移出指纹，留在 `editPlan` 等写入方法内部。
6. **“刚改了 N 处”只计最后一次编辑**（`boardEdits = revised.rows.length`）。确认前多次修改时，应按 Bot 原稿与当前方案的差异累计计数（记下 Bot 原稿），或把文案改成“上次修改了 N 处”。推荐前者。

## 交付

`pnpm typecheck`、`pnpm lint`、受影响单测通过；`smoke:owner-board-real` 连跑 5 次通过；`smoke:owner-write-permission-real` 通过。在同一分支提交，不推送、不合并，不改 ADR。汇报时逐条写明怎么修的。
