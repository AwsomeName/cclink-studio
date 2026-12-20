# CCLink Studio

本地优先的桌面工作台。打开项目，在同一个窗口里查资料、改文件、和 Agent 一起工作，最后回到原文或图纸核对成果。

## 开发计划

> 建议排期 · 2026-12-18 整理。以下日期为预计完成日，尚未确认。

### 2026-12-30 · 项目首页 · 当前

- 从项目文件读取首页
- 并排列出各阶段工作
- 修改日期后重排时间轴

**验收** 修改本文件中某一阶段的日期和一项工作，保存后回到首页。新日期和工作直接可见，其他阶段的内容不变。

[依据](docs/design/workspace-home-2026-12-17/README.md)

### 2027-01-15 · 工作接续

- 列出未完成任务
- 标明负责人和等待原因
- 重启后回到原任务

**验收** 检查主板时退出 Studio。重启后，即使关闭 AI 摘要，也能从首页打开同一项检查，看到上次停在哪一步。

[依据](docs/reviews/core-product-architecture-2026-12-16.md)

### 2027-01-29 · 证据核对

- 打开原始检查报告
- 按器件位号定位板图
- 对照坐标表和资料版本

**验收** 从恢复的任务打开报告，点 U5 定位到板图，核对坐标缺失的原始记录。文件有更新时能认出报告使用的版本。

[依据](docs/features/work-modes-development-plan.md) · [跨重启验收目标](docs/reviews/core-product-architecture-2026-12-16.md)

### 2027-02-26 · Bot 交办

- 授权 Bot 只写报告
- 缺少资料时暂停并提示
- 补齐资料后继续检查

**验收** 交办时漏选坐标表，Bot 提示需要补充的文件。补齐后继续原任务，板图、物料清单和坐标表都保持原样。

[依据](docs/reviews/core-product-architecture-2026-12-16.md)

### 2027-03-19 · 成果验收

- 核对约定的交付范围
- 退回报告并保留批注
- 接收后记录交付版本

**验收** 退回一次报告，核对修订后接收。重新打开项目，能找回交付版本，并确认只交付了约定文件。

[依据](docs/project-memo.md)

## 项目待办

- [录屏长测](docs/design/studio-recording-2026-12-17/README.md) · 以 30 倍速连续录制 30 分钟，中途切换项目，核对成片约 1 分钟且保存到起始项目。
- [远端会话接续](docs/design/codexhost-continue-2026-12-17/README.md) · 在两台 Mac 上验证原会话被占用时保留草稿，释放后消息只发一次。
- [淘宝和闲鱼回复辅助](docs/design/business-channels-2026-12-17/README.md) · 用脱敏咨询核对 AI 草稿，确认店主在哪里修改和发送回复。

## 常用资料

- [项目说明](README.md)
- [功能清单](docs/README.md)
- [架构说明](docs/architecture.md)
- [开发指南](docs/development.md)
- [项目备忘](docs/project-memo.md)
- [核心产品与架构评估](docs/reviews/core-product-architecture-2026-12-16.md)

## 项目约定

- 交互改版先看可操作的原型，确认后再开发。
- 验收时用真实项目走完一件事，单独记录自动测试结果。
- 本地工作台免登录，远程服务故障时仍能继续本地工作。

[查看完整约定](AGENTS.md)

## 快捷入口

- 启动开发版 · `pnpm dev`
- [项目仓库](https://github.com/AwsomeName/cclink-studio)
