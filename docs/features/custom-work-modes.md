# 项目内 HTML 自定义能力

本地项目打开「全部 → 新建能力」，输入名称。需求可留空，默认固定到常用。创建后进入定制模式，有需求时自动发送一次。CCLink 和 CodexHost 远程项目不加载本地能力。

## 从空白页开始

1. 创建「资料卡」，先不填需求。初始左栏列出清单允许展示的文件，中栏是空白页，右栏是定制会话。
2. 在定制模式说明页面和交互。默认只改能力目录。需要专用左栏时让 Agent 生成 \`sidebar.html\` 并启用它，也可随时切回默认列表。
3. 切换到工作模式处理项目资料。当前选区显示在右栏，两种模式各自保留会话，均沿用当前轮的统一授权。隔离页面只能通过 \`window.studioCapability\` 操作清单声明的数据，不能访问 Node 或外网。
4. 从「快照 · 回滚」查看历史。页面报错时可恢复上一正常版、把错误带入定制会话草稿或查看原始数据。恢复只替换定义，业务文件保持原样。

## 同步与信任

项目中的 \`.cclink-studio/capabilities/<id>/\` 包含清单、工作说明、HTML 和本地资源。提交和上传前检查文件类型、大小、清单与敏感内容。不要将凭证放进能力文件。克隆或外部改动后，先核对数据范围和变更文件，再决定是否信任这一版。信任记录、快照、选区与会话绑定存放在 Studio 本机用户目录，不随项目同步。

## 历史文件

旧版供应商比选和逐条评审的 \`.work.md\` 可从文件树或项目事务打开。草稿和已完成文件均显示冻结的报告，可另存为新的 Markdown 文件。损坏文件显示原文。「以 Markdown 打开」进入普通编辑器，手工保存会修改原文。旧版不再提供模板、编辑器、专用对话或完成操作。旧固定项 \`custom:<id>\` 不再显示，其他布局不受影响。Studio 不再读取、写入或删除 localStorage 的 \`studio.review.v1:\` 数据。

[ADR 0103](../decisions/0103-html-custom-capabilities.md) · [交互原型](../design/custom-capabilities-html-2026-12-29/index.html) · [开发计划与验收](custom-capabilities-development-plan.md) · [Electron 回归脚本](../../scripts/custom-capability-smoke.mjs)

运行 \`pnpm smoke:custom-capability\` 使用隔离配置和可控 Agent 替身。真实模型生成页面的质量及外部托管仓库的跨设备同步仍需单独验收。
