# 复核意见：affair-board-v1 需要修的 4 处（Claude 复核，2026-12-13）

> **历史任务**　保留当时的执行要求供追溯。交办看板与待决操作的分工见[定稿](principles.md)。

我在你的分支 `affair-board-v1`（277c09e4）上复跑了验证：`pnpm typecheck`、`pnpm lint`、交办相关单测（662 项）通过；`smoke:owner-write-permission-real`、`smoke:owner-full-access` 通过。下面 4 处需要修，修完在同一分支追加提交。

## 1. 执行中编辑方案有竞态（必须修，冒烟 3 次失败 2 次）

`pnpm smoke:owner-board-real` 在我这边 3 次里失败 2 次，失败点：

```
Error: Error invoking remote method 'owner-directory:edit-plan': Error: 交办版本已变化，请重新读取
waiting for ... getByRole('region', { name: '待决' }).getByText('看板修改')   (scripts/owner-board-smoke.mjs:143)
```

原因：`owner-agreement.tsx` 第 40～58 行在渲染层先 `get()` 比对、再 `editPlan(revision)`，两步之间执行回执推进了 revision，主进程拒绝。真实用户在执行中改方案时也会碰到。

要求：把“只要方案、可写目录、暂停状态、待确认变更没变，就允许在新 revision 上应用这次编辑”的判断移到主进程 `AffairDirectoryService` 里，在同一个目录写队列中原子完成；渲染层不再自己做 check-then-write。冲突（方案本身被别人改了）时才报错。补一个单测：编辑请求带旧 revision、期间只有进度回执写入，编辑成功；期间方案被改，编辑被拒。冒烟连跑 5 次都要通过。

## 2. 中栏状态行的文案

缺证据、二选一等不是“确认”的请求，中栏状态行也写“去右栏确认 →”（截图 `codex-v1-screens/05-missing-evidence.png`）。改成按请求类型：确认方案、授权变更写“去右栏确认 →”，其他写“去右栏处理 →”。

## 3. 缺证据卡片的显示问题

同一截图里：卡片左上角多出一个空白复选框；卡片列表被截断（最后一行 `studio/releases` 只露出一半），内部滚动不明显。去掉多余的复选框；卡片内列表超出时要有清楚的滚动提示或“展开全部”。

## 4. 右栏头部重复显示“待决”

Bot 面板头部状态徽章写“待决”，下面待决区又写“待决 · 1”。按原则第 4 条，醒目提醒只在待决区一处。头部徽章只显示 Bot 自己的状态（空闲 / 忙碌中 / 值守中），不重复“待决”。

## 交付

修完后：`pnpm typecheck`、`pnpm lint`、受影响单测通过；`smoke:owner-board-real` 连跑 5 次通过；`smoke:owner-write-permission-real` 通过。更新受影响的截图。在同一分支提交，不推送、不合并。
