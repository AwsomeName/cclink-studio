# ADR 0053：交办文件放在所属项目里，位置即归属

- 状态：accepted（2026-12-13，随 [ADR 0056](./0056-affairs-as-markdown-engineering.md) 转正；§3 以 `.owner.json` 为事实源的部分由 ADR 0056 第 2 节取代，§7 迁移目标格式改为 ADR 0056 第 10 节）
- 日期：2026-12-11
- 负责人：用户
- 修订：
  - [ADR 0042](./0042-bot-name-and-affair-home.md)：§2.4（“归属不授权”中关于产出目录的部分）、“改归属”接口 `owner-directory:set-home`（§决策末段与实施第 5 步）、风险段“产出文件仍在‘我的空间/Owner 事务’下……另行决定”、§“磁盘上的文件夹名不改”中关于 `我的空间/Owner 事务` 的部分。
  - [ADR 0048](./0048-bot-instance-bound-to-project.md)：§3 中“交办归属”作为独立存储字段的部分（改为由文件位置决定），§5 “额外授予该 Bot 名下交办目录（`我的空间/Owner 事务/<affairId>/`）只读访问”的路径。
  - [ADR 0049](./0049-macos-bot-command-sandbox.md)：私有根中的 `我的空间/Owner 事务` 换成各项目的 `交办/`。

## 问题

ADR 0048 已经规定：Bot 绑定一个项目，交办属于它的 Bot 所在的项目，左栏只列本项目的交办。可是交办的文件还在 `我的空间/Owner 事务/<标题>/`，或者在用户自选的“保存位置”下。结果是：

- 在项目 X 派的活，报告不在 X 里。用户在 X 的文件树、Git 和备份里都找不到它。
- 同一件事有两套位置：存储字段 `workspaceHome` 表示“属于哪里”，`userData/owner-directories` 登记的路径表示“文件在哪里”。两者可以不一致，于是又长出“改归属”接口、“保存位置”设置、“保存子目录”覆盖项，以及 inode 绑定和“请恢复原事务目录”的修复路径。

这些不是互相独立的缺陷，都出自同一个错误：文件位置和归属是两件事。本 ADR 把它们合成一件。

## 决策

### 1. 位置即归属

- 每件交办是一个文件夹：`<所属项目根>/交办/<标题>/`。
- “我的空间”也是一个项目（固定目录 `~/CCLink Studio/我的空间`），它的交办放在 `我的空间/交办/`。“我的公司”放在公司目录的 `交办/`。
- 交办属于哪个项目，由它的文件夹在哪个项目里决定。journal 不再存 `workspaceHome`；读取时由主进程按文件夹所在项目推出，作为只读的投影字段交给界面。
- 新建交办时，文件夹建在派活所在的项目，也就是负责 Bot 的项目（沿用 ADR 0048 §3）。没有其他选项。
- 文件夹名取标题，重名时加 ` (2)`。用户自己把文件夹改名，或者在 `交办/` 里移动它，不影响身份：身份是 journal 里的交办 id，不是路径。

### 2. 删除旧结构

以下内容整体删除，不保留兼容读取：

- `我的空间/Owner 事务` 默认父目录及常量 `PERSONAL_AFFAIR_FOLDER`。
- Owner 偏好里的“保存位置”：`defaultParentId`、`affairParent()`、`saveLocation` 视图，以及 `purpose: 'output'` 的目录登记。`reference`（可读来源目录）保留，它和保存位置无关。
- Bot 覆盖项 `saveSubdir`（新事务保存位置子目录）及其设置行。
- 改归属：`AffairDirectoryService.setHome`、IPC `owner-directory:set-home`、preload 与渲染层入口（`affair-home-bar` 中的改归属动作）。
- `userData/owner-directories` 下的 `<id>`（路径 + inode 绑定）。`location()` 的 inode 校验和“请恢复原事务目录”提示随之删除。
- journal 中的 `workspaceHome` 字段，以及 `locateHomes()`、`AffairHomes.normalize/locate` 中只为交办服务的部分。Bot 的 `workspaceHome` 不动，它仍然是 Bot 的绑定。

### 3. 事实源与状态所有者

- 交办的唯一事实源是交办文件夹里的 `.owner.json`，由主进程 `AffairDirectoryService` 唯一读写。这一点不变，变的只是它的位置。
- `事务.md`、`事务配置.md`、`调度.md`、`工作记录.md`、`交付物/`、`资料/` 都是由 journal 生成的展示文件，journal 记有它们的哈希。这一点不变。
- 写入前的预写意图（原 `owner-directories/<id>.pending.json`）移到交办文件夹里，存为 `.owner.pending.json`。这样一件交办的全部状态都在它自己的文件夹里，`userData` 不再持有交办状态。
- 交办文件现在是项目文件，项目里的普通 Agent 会话、用户手工编辑和 Git 操作都可能改到它们。统一原则只有一条：**磁盘上合法的 journal 就是事实；不合法就只读，并告诉用户为什么**。
  - Git checkout、revert 或 pull 换成另一个合法版本的 journal：以磁盘为准。正在跑的写入方因版本号不一致被拒绝（现有的 revision 校验），需要重新打开再继续。
  - journal 无法解析、id 和文件夹不符，或者同一 id 出现在两个文件夹里：这件交办整体只读，列表显示具体原因，不派工也不交付，直到用户修好或移走其中一份。
  - 展示文件被改：沿用现有规则（“文件已有其他修改，请先保留或移走该文件再重试”），Studio 不覆盖别人写的内容。
  - 不再为项目里的普通会话另加“交办文件写保护名单”。普通会话本来就有整个项目的写权限，靠名单挡不全；完整性由上面的规则兜底。

### 4. 发现与列举

- 主进程扫描已知项目的 `交办/*/.owner.json` 来列出交办。已知项目包括：我的空间、当前绑定的我的公司、每个 Bot 绑定的本地项目，以及最近打开过的本地项目。
- `userData` 里只保留一份可重建的缓存 `affair-index.json`（id → 文件夹路径），用来按 id 快速定位。缓存不是事实源：命中后必须核对该路径下 journal 的 id；没命中或核对失败就重新扫描。删掉缓存不丢任何东西。
- 左栏“交办”只扫描当前项目。状态栏的跨项目浮层扫描全部已知项目。
- 项目目录不存在或暂时不可读时，该项目的交办不出现在列表里。它的 Bot 走 ADR 0048 的“需修复归属”路径，交办随项目找回而重新出现。不再有交办自己的“原项目找不到了”。
- 一个从未打开过、也没有 Bot 的项目里如果有交办（例如从 Git 克隆来的），打开该项目后就会出现。journal 里的 `ownerId` 在本机不存在时，显示为“待指派”。

### 5. 生命周期

- 项目移动或改名：交办随文件夹一起走。Bot 按 ADR 0048 用项目编号找回项目，交办自然跟着它。
- 项目文件夹被用户在 Studio 外删除：交办作为项目文件一起没了。Studio 不另存副本（Studio 自己的“移除项目”只是从列表移除，不删文件夹）。
- 项目从顶栏关掉：交办不变，仍按“已知项目”参与跨项目汇总。
- 改派只能在本项目的 Bot 之间进行（ADR 0048 §3 不变）。要换项目，就在目标项目里重新派活。
- 远程项目（CodexHost 或 CCLink 远程）：本地 Bot 不能在远程项目运行（ADR 0048 §2），所以不能在远程项目里新建交办。入口禁用并说明原因，不悄悄退回到别的项目。

### 6. 权限

- Bot 主聊天（ADR 0048 §5，cwd 是本项目根）：`<项目>/交办/` 默认不可写。本 Bot 负责的交办文件夹只读，其他交办文件夹不可读。对交办的修改只能通过 Studio 的交办工具（修订提议等），由 `AffairDirectoryService` 落盘。
- 交办执行会话：cwd 是本交办文件夹，可写本文件夹（Studio 生成的文件和 `.owner*.json` 除外），以及约定里列出的“所在项目 / 子目录”。其他交办文件夹不可写。这和现有规则一致，只是路径换了。
- macOS 命令沙箱（ADR 0049）的私有根从 `我的空间/Owner 事务` 改为：本项目的 `交办/`，再减去本 Bot 有权读的交办。`我的空间/Owner`（Bot 档案）和 `userData` 不变。
- 上面这些名单都在运行开始时，由主进程从扫描结果算出，不读渲染层传来的路径。

### 7. 一次性迁移

- 触发：升级后首次启动，在 `AffairDirectoryService` 对外提供服务之前，由主进程执行一次。
- 对每件已有交办（读 `owner-directories/<id>` 的登记）：
  1. 有未完成的 `<id>.pending.json` 时，随文件夹一起搬成 `<交办文件夹>/.owner.pending.json`，由交办服务按现有恢复逻辑重放或丢弃。
  2. 确定目标项目：journal 的 `workspaceHome`；缺失时视为我的空间；ADR 0048 迁移后它等于负责 Bot 的项目。用现有 `AffairHomes.locate` 求出项目当前的真实路径。
  3. 目标是 `<项目>/交办/<原文件夹名>`，重名时加 ` (2)`。同一磁盘卷上用 `rename` 原子移动；跨卷时先复制，逐个核对文件哈希，再删除源文件夹。
  4. 移动后删除该 id 的旧登记；索引缓存在第一次列举时重建。
- 每一步都可以重复执行：中途中断，下次启动从未完成的那件继续，已移动的不会再动。
- 无法迁移的交办（目标项目找不到、是远程项目、目标不可写、journal 损坏）：原地保留不动，在交办列表的错误里逐件列出原因。用户修好项目后重新启动会再试。这些交办在迁完之前不会被列出或改写。这是迁移失败的状态，不是第二种存储模型，不会有新交办进入这个状态。
- 迁移前，把 `userData/owner-directories` 整体复制到 `userData/owner-directories.bak-pre-0053`。交办文件夹本身只移动不改写，所以不另做备份。
- 迁完后：`我的空间/Owner 事务` 空了（只剩 `.DS_Store` 也算）就删掉，不空就保留。用户自选的旧保存位置是用户自己的目录，不删除。`owner-directories` 里保留 `preferences.json`（Bot 全局默认，已去掉保存位置字段）和迁移失败那几件的登记，其余在备份里。
- 迁移记录写入框架日志：每件交办的 id、源路径、目标路径和结果。

### 8. 不在本 ADR 范围

- Bot 档案 `我的空间/Owner/<名字>/描述.md` 和 `记忆.md` 的位置。Bot 也绑定了项目，同样的问题存在；但 Bot 档案和交办是两种东西，要另做决定。本 ADR 不用“避免污染 Git”作为交办留在外面的理由，也不替 Bot 档案做决定。
- 交办文件进不进 Git：交办文件就是项目文件，Studio 不自动写 `.gitignore`，也不加特殊规则，由用户决定。

## 不变量

- 一件交办只有一个文件夹，它所在的项目就是它的归属；不存在另一个能和位置不一致的“归属”值。
- 交办状态只在交办文件夹里；`userData` 里关于交办的东西只有可删除的缓存和迁移备份。
- 主进程是交办文件唯一的 Studio 内写入方；渲染层不传路径决定写在哪里。
- journal 不合法时只读并说明原因，不猜测、不自动修复、不退回到别的位置。

## 备选方案

- **保留“保存位置”设置，只把默认值改成项目目录**：仍然有两套位置，“改归属”和修复路径都得留着。否决。
- **新旧并存：新交办放项目，旧交办留在原处**：长期两套读取路径，用户要去两个地方找。否决。
- **放进隐藏目录 `<项目>/.cclink-studio/交办/`**：用户在文件树里看不到，违背“在项目里找得到”这个目标。否决。
- **给项目里的普通会话加交办文件写保护**：普通会话有整个项目的写权限，名单挡不全，挡住了也只是假安全。改用“journal 不合法即只读”兜底。否决。

## 风险

- **项目里的普通会话或 Git 操作改坏 journal**：交办变为只读并说明原因，用户可以从 Git 恢复。代价是偶尔需要人工处理；好处是不会有静默的错误状态。
- **扫描成本**：每个项目一次 `readdir`，加上每件交办读一次 journal。交办数量多时，跨项目浮层会变慢。先靠索引缓存，以及只在窗口回到前台时刷新来控制；如果真机上不够，再做增量扫描。
- **迁移跨卷复制中途失败**：先复制、核对、再删除，加上可以重复执行，保证不会两边都丢。最坏情况是两边都有一份，按“同一 id 出现两次即只读”处理，用户删掉一份即可。
- **在 Studio 外删掉项目文件夹会连交办一起删掉**：这符合“交办是项目文件”，交办和项目里的其他文档一样，由用户自己的备份或 Git 保护。

## 涉及代码

- 主进程：`src/main/owner/affair-directory.ts`（`bind`、`binding`、`location`、`intentPath`、`listRecords`、`registeredFolders`、`deskFolders`、`setHome`、`locateHomes`、`save` 中的 `workspaceHome` 处理）、`owner-preferences.ts`（删除 output 根、`defaultParentId`、`affairParent`、`saveLocation`）、`owner-desk-files.ts`、`owner-tool-authority.ts`、`affair-homes.ts`、`owner-home-migration.ts`（Bot 投票改为从文件位置取项目）、`directory-ipc.ts`、`src/main/runtime/core-services.ts`（构造参数与 `privateRoots`）。新增 `affair-migration-0053.ts`（一次性迁移）；扫描与索引缓存留在 `affair-directory.ts` 内。
- 共享契约：`src/shared/owner/affair.ts`（journal 去掉 `workspaceHome`，投影保留只读的 `home`）、`overrides.ts`（删除 `saveSubdir`）、`src/shared/ipc/owner-directory.ts`（删除 `setHome`）、`src/shared/ipc/owner-preferences.ts`（删除保存位置相关字段）、`src/preload/index.ts`、`index.d.ts`。
- 渲染层：`src/renderer/src/features/owner/` 下的 `affair-home-bar.tsx`、`affair-home.ts`、`home-locations.ts`、`owner-override-settings.tsx`、`owner-settings.tsx`、`owner-tree.tsx`、`owner-attention.tsx`，以及引用 `workspaceHome` 或保存位置的其他组件。
- 测试与 smoke：`affair-directory.test.ts`、`owner-preferences` 相关测试，以及 `scripts/owner-*-smoke.mjs` 中断言 `Owner 事务` 路径的部分。

## 验收（真人在真实应用中执行）

1. 打开项目 X，派一件交办。X 的文件树里出现 `交办/<标题>/`，里面有 `事务.md` 和 `事务配置.md`。`我的空间` 下没有新增任何东西。
2. X 左栏的“交办”列出这件事。打开项目 Y，Y 的左栏没有它。在状态栏浮层里能看到它，点开会切到 X。
3. 确认约定，让 Bot 交付。报告出现在 `X/交办/<标题>/交付物/`。
4. Bot 设置和 Owner 设置里，不再有“保存位置”和“新事务保存位置子目录”；交办详情里不再有“改归属”。
5. 用旧版本先在我的空间和项目 X 各建过交办的数据启动新版本：交办分别出现在 `我的空间/交办/` 和 `X/交办/`，内容、交付记录和工作记录完整；`我的空间/Owner 事务` 已被删除；框架日志里有逐件的迁移记录。
6. 在 Finder 里把 X 移到别处，再从顶栏重新打开：交办还在，Bot 正常。
7. 手工把某件交办的 `.owner.json` 改坏：这件交办显示为只读并说明原因，其他交办不受影响。用 `git checkout` 恢复后回到正常。
8. 在远程项目里，新建交办的入口不可用，并且说明原因。
