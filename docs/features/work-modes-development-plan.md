# 文件能力回归清单

依据 [ADR 0110](../decisions/0110-file-based-capabilities.md)。当前操作见[文件能力与历史记录](work-modes.md)。以下为验收动作，真人试装和平台公开发布分别验收。

1. 选择文稿，修改一段，确认磁盘和会话恢复。依次改名、移动、切项目并重启。视频工程核对分镜差异、渲染失败和重试。
2. 在三档授权下比较普通会话和能力会话，检查下一轮切档、禁用、越界与工作空间归属。交办讨论保持只读，执行与 Bot 走原交办流程。
3. 选板子目录，定位报告位号、BOM 和坐标。删除部分输入后查看提示，补齐后重试。重检对比有标记与无标记报告，核对人工备注。
4. 用新 STEP 生成 V1。转换已有版本、装配与试装的旧设计。测试移位、改动、含糊和同名冲突。核验干涉、修订、再采纳，核对新版本未试装。
5. 在隔离项目打开五种方式和五种旧状态的全部组合、比选、评审及损坏原文。切换项目、重启后比较文件及原会话索引，验证发布草稿锁。

隔离 Electron 脚本为 `scripts/file-capabilities-smoke.mjs`、`scripts/board-capability-smoke.mjs`、`scripts/design-capability-smoke.mjs` 和 `scripts/project-affair-compat-smoke.mjs`。使用 DIARY_BUILD 指向构建目录，首个参数为截图目录。测试只使用临时项目。外部模型调用和真实发布需要分别核验。
