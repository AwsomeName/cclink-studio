# 零件设计 Tab 开发计划

> **2026-11-30 修订（[ADR 0034](../decisions/0034-work-tab-binds-agent.md)、[工作 Tab](./work-tab.md)）**：零件是第一个工作模式。清单文件由 `零件.json` 改为统一的 `工作.json`（`mode: "part"`），文中出现的 `零件.json` 都指它。入口改为工作 Tab 的统一入口（项目首页、文件树、新建、右键），S1 临时加的「工具 → 零件」按钮和未绑定零件的选择页将移除。Agent 会话按零件编号绑定。**版本改由 Git 管理**：本文中的「版本」「当前版本」「版本列表」「旧版本归组」改为工作目录的 Git 历史（核验通过自动提交，从旧提交继续时新建提交），S1 自建的版本目录、`currentVersionId` 和 `legacy.members` 将被取代；版本列表移到工作 Tab 接管的左侧栏「历史」里。

> 状态：S1 代码与隔离真实 Electron 验收已完成，待真人验收；S2、S3 未开工。日期：2026-11-30。
> 产品事实源：[零件设计 Tab](./part-design-tab.md)。本计划只安排第一版：零件 Tab，覆盖外形、结构两个阶段。

## 怎样切分

按项目交付纪律，计划分成三个**纵向切片**。每个切片结束时，真人都能在真实应用里多做一件事。不先花几天统一底层，再一次性出界面。

| 切片            | 完成后用户能做什么                                                          | 预计   |
| --------------- | --------------------------------------------------------------------------- | ------ |
| S1 认出版本     | 打开「底座」零件 Tab，看到全部版本和名称，确认一版为当前版本，重启后仍在    | 2–3 天 |
| S2 接着改       | 在 Tab 里核对、删改这次的要求，点选一个角交给 Agent，新版本出现在同一个 Tab | 3–4 天 |
| S3 出结构和入口 | 从当前版本做结构并导出 STEP，阶段打勾；从项目首页、新建、右键进入零件       | 2–3 天 |

预计时间按单人连续开发估算，不含真人验收的等待时间。任何一个切片超过预计 1.5 倍，就停下来汇报原因和取舍。

## 开工前：P0 对齐（半天）

1. **并行改动**：工作区里有未提交的脚本建模版本界面改动（`CadScriptVersionView`、`cad-script-versions.ts`，以及 `ai-free-modeling.md`「用户看到的界面」一节）。先等它提交或和作者对齐，S1 在它的基础上扩展。两边不同时改同一批文件。
2. **本机后端**：确认 Blender、FreeCADCmd 可用，并重跑 `pnpm smoke:cad-script-real`，记录基线。
3. **两个待定问题，本计划采用的默认做法**（如有异议，开工前提出）：
   - 新零件目录默认放在 `<项目>/结构设计/<零件名>/`，新建时可以改位置。
   - 旧的 `产品造型/<编号>/` 版本按父子链归组：同一条链的版本归为一个零件。没有名字的零件先显示为「未命名零件」，由用户在 Tab 里命名。归组只是读取方式，不移动旧目录。

## S1 认出版本

### 进度（2026-11-30）

- 已实现：`src/shared/cad/part.ts`、`src/main/cad/part/service.ts`（`PartService`）、CAD IPC 下的 6 个零件方法、`part` Tab 与 `src/renderer/src/features/part/PartView.tsx`、活动栏「工具 → 零件」临时入口。
- 与计划不同之处：
  - 零件方法挂在现有 `cad` IPC 命名空间下，没有新开 preload 命名空间，以免改动 `preload/index.ts`。
  - 归为零件时，`零件.json` 会记下当时链上的版本和编号（`legacy.members`）。之后删掉中间一版，后面的版本仍然留在零件里，编号也不会变。
  - 版本条和两版对比还没接入零件 Tab。
- 已验证：`src/main/cad/part/service.test.ts` 6 项单元测试；IPC 契约测试；`pnpm typecheck`；`pnpm smoke:part-tab-real`（隔离 Studio：归组旧版本 → 设第2版为当前 → 重启后仍是第2版 → 删除第2版后提示，第3版仍在）。
- 未验证：真人验收。这台 Mac 没有安装 Blender 和 FreeCAD，验收用的是脚本建模版本；Blender 版本的显示只经过单元测试。
- 已知限制：零件目录自己 `版本/` 里的 Blender 版本还没记录编号，中间一版被删后，后面版本的编号会重排。S2 给造型版本补上 `generation` 后解决。

### 做什么

**共享契约**：新增 `src/shared/cad/part.ts`。

- 零件清单 `零件.json`，存在零件目录根部：`version`、`name`、`currentVersionId`（可空）、`createdAt`。S2 再加 `requirements`，S3 再加 `stages`。
- 统一版本视图 `PartVersion`：把 `ShapeRevision`（Blender）和 `CadScriptRevision`（脚本）映射成同一种结构，包括 `id`、`parentId`、`kind`、`label`、`generation`、`createdAt`、`brief`、`status`、`preview`、`verification`。
- `ShapeRevision` 补上 `kind`、`partName`、`generation`、`createdAt`，向后兼容：旧文件缺这些字段时照样能读，`generation` 按父子链计算。

**主进程**：新增 `src/main/cad/part/service.ts`（`PartService`），是零件事实的唯一所有者。

- `listVersions(partDir)`：读取 `版本/*/revision.json`；遇到旧的 `产品造型/` 目录时按父子链归组。用 zod 校验，坏文件标为“无法读取”，不跳过也不报错崩溃。
- `getPart(partDir)` 和 `setCurrentVersion(partDir, id)`：读写 `零件.json`，经 FileService 授权，临时文件加原子重命名。
- 一致性：版本目录缺失或文件指纹不符时，标为“不见了”或“已变更”。
- IPC：按现有 IPC 契约规则在 `src/shared/ipc/` 增加有界、类型化的 part 通道，preload 只暴露这几个方法。

**Renderer**：

- 新增 TabType `part`，在 `src/renderer/src/types/index.ts` 中定义，以零件目录绝对路径作为身份。重复打开同一目录时跳到已有 Tab。Tab 恢复沿用 `tab-store` 现有机制。
- 新增 `src/renderer/src/features/part/PartView.tsx`：版本列表（缩略图、「底座·第N版」、改动说明、父版本、时间、状态）、「设为当前」，中间区域复用 `ModelViewer` 显示所选版本。版本条和两版对比复用 `CadScriptVersionView` 的组件，并改为从 `PartService` 取数据，不再由 renderer 直接读 `revision.json`。
- 临时入口：活动栏「工具 → 产品造型」改为打开最近一个零件，没有零件时打开新建。正式入口在 S3。

### 完成条件

- 打开一个包含 3 个以上版本的零件，列表名称、顺序、父版本都正确。
- 把第3版设为当前后重启 Studio，第3版仍是当前版本。
- 在访达里删掉一个版本目录，Tab 显示“不见了”。
- 旧的 `产品造型/<编号>/` 版本能归组显示，原目录不被改动。

### 验证

- 单元测试：`part.ts` 映射与兼容（新旧 `ShapeRevision`、`CadScriptRevision`、坏文件）；`PartService` 归组、当前版本读写、缺失与指纹不符。
- 真人：按上面四条在真实 Electron 中操作。

## S2 接着改

### 做什么

**要求清单**：`零件.json` 增加 `requirements`，包含以下三类：

- `references[]`：文件路径（可以在零件目录外）、sha256、加入时间。
- `locks[]`：第一版只有 `{ type: 'edge', edge, toleranceMm }`，对应现有锁定侧面。
- `goal`：用户原话。

`PartService` 提供 `updateRequirements` 和 `checkReferences`。指纹不符时返回“已变更”，由用户选择“继续用旧内容”或“换成新内容”，选择结果写入下一个版本的记录。

**版本写到零件目录**：

- `ProductShapeService.execute` 和 `CadScriptService` 增加可选参数 `partDir`。传入时，新版本发布到 `<partDir>/版本/<id>/`；不传时行为不变，旧调用保持兼容。
- 新版本的 `revision.json` 记录本轮使用的要求快照（参考路径加指纹、锁定、目标）以及参考变化时用户的选择。
- MCP 工具 `cad_create_shape`、`cad_revise_shape`、`cad_run_script` 的 schema 增加可选 `partDir`，写入范围仍受 FileService 授权约束。

**Agent 绑定**：

- 从零件 Tab 发起的对话，在会话元数据里记录 `{ partDir, versionId }`，对话顶部显示「正在改：底座·第3版」。切换 Tab 不改变这次对话的目标。
- 现有 `ProductShapeView` 用一段自然语言提示来启动会话，这里改为：要求清单和点选结果作为结构化上下文随消息发送，工具参数里带上 `partDir` 和 `sourceId`。
- 「锁住这条边」「移到这里」等按钮，与 Agent 调用同一个 MCP 工具，走同一套工具确认。不新增只给按钮用的执行路径。

**结果回到 Tab**：工具成功后由 `PartService` 发出变更事件，零件 Tab 刷新列表并选中新版本，同时显示锁定核验结果。生成失败时不产生版本，原因显示在 Tab 和对话中。

### 完成条件

- 在 Tab 里移除一份参考、添加一份参考，重启后清单仍一致。
- 在 3D 里点一个角，交给 Agent 往外移 5 mm。确认工具调用后，第4版出现在同一个 Tab，锁定检查显示通过。
- 在访达里修改参考文件后回到 Tab，看到“已变更”，可以选择继续或更换。
- 发起修改后切到别的 Tab，Agent 仍然改的是「底座·第3版」。

### 验证

- 单元测试：要求清单读写、指纹检查；两个服务传入 `partDir` 后的发布路径和兼容路径；会话绑定元数据。
- 新增 `pnpm smoke:part-tab-real`：启动隔离 Studio，用本机真实 Agent 和 Blender，新建零件，生成两版，校验版本目录、`零件.json`、要求快照，以及 Tab 是否自动刷新。
- 真人：按上面四条操作。

## S3 出结构和入口

### 做什么

**阶段**：`零件.json` 增加 `stages`，记录外形、结构、出图、试装各自的状态（未开始、进行中、完成、已跳过、未开放）。

- 外形阶段完成：当前版本是 Blender 版本，并且锁定核验通过。
- 结构阶段完成：由当前版本经 `cad_shell_shape` 导出 STEP，并且回读核验通过。
- 阶段状态只由 `PartService` 根据版本记录计算或写入，Agent 自述不算。
- 出图、试装显示为“未开放”。

**结构按钮**：在当前版本上填壁厚、底厚，调用 `cad_shell_shape`。输出写到 `<partDir>/输出/<版本ID>/`，版本状态标为「已出工程件」。

**入口**：

- 电子开发项目首页（`WorkspaceHome.tsx` 中 `electronics` 分支）增加「零件」列表，每行显示名称、当前版本、阶段，点击打开零件 Tab。
- 「新建零件」：填零件名，可选位置，建好标准目录后打开 Tab。
- 文件树右键「作为零件打开」，通过 `context-action-system` 注册，不另写菜单。
- 活动栏「产品造型」入口改为「新建零件」。旧的 `product-shape` Tab 类型保留用于恢复已有的 Tab，打开时引导到对应零件。

### 完成条件

- 首页能看到「底座·第4版·正在做结构」。
- 做结构、导出 STEP 后，结构阶段打勾，首页显示「结构已出」。
- 铰链类零件可以跳过外形阶段，进度上显示“已跳过”。
- 缺少 FreeCAD 时，结构按钮提示缺什么，版本列表照常可用。

### 验证

- 单元测试：阶段计算、跳过，以及缺后端时的降级。
- 扩展 `pnpm smoke:part-tab-real`，覆盖结构导出和首页列表。
- 真人：执行产品文档中的完整 6 步验收。

## 失败与降级

| 情况                     | 表现                                             |
| ------------------------ | ------------------------------------------------ |
| 未装 Blender / FreeCAD   | 查看、版本列表、要求清单可用；对应按钮说明缺什么 |
| 生成或核验失败           | 不生成版本，失败原因显示在 Tab 和对话中          |
| 版本目录被外部删掉或改动 | 标为“不见了”或“已变更”，不自动修复               |
| `零件.json` 损坏         | 只读显示版本，提示重建清单，不覆盖原文件         |
| 参考文件变化             | 提示，允许继续；选择记入下一版                   |
| 用户切换 Tab 或关闭 Tab  | 进行中的 Agent 运行不取消，目标不变              |

## 不做

板子 Tab、零件与板子联动、空隙检查、出图和试装阶段、零件模板、通用设计 Tab 框架、锁孔位或锁尺寸等新锁定类型。

## 风险

- **并行改动冲突**：S1 依赖未提交的脚本建模版本界面。P0 没对齐就不开工。
- **两种版本的语义差异**：Blender 版本有锁定和点位，脚本版本有实测数据。统一视图只取公共部分，各自特有的信息分开显示，不强行合并。
- **renderer 直读 `revision.json`**：并行改动里的版本条由渲染端直接读文件。S1 要把读取收回主进程，否则会和“唯一状态所有者”冲突。
- **真实 smoke 依赖本机 Blender 和 Agent**：CI 跑不了，只能作为本机门禁，必须同时有真人验收记录。
