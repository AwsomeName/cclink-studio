# 结构设计锁定 STEP 在 Bambu Studio 中打开（第三版）

> 第三版设计稿与原型（未确认前不修改 `src/` 或其他代码）。用户已取消 Studio 内切片，仅保留把选中的已锁定 STEP 交给本机 Bambu Studio 打开的能力。不修改 `design.json`，不新增切片状态、历史或回执，不做代装、CLI 切片、版本门槛，也不回落到系统默认 STEP 软件。

## 1. 用户可执行验收动作

在安装了 Bambu Studio 的 macOS 机器上按以下顺序验收（涉及移走或改写文件的测试请只在测试副本零件中操作，勿动真实零件）：

1. 打开本地项目的「结构设计」，进入零件页面（如 `底座`），点击 `V2.step · 已锁定` 或 `V1.step · 已锁定`。确认按钮旁明确显示零件名、版本与 STEP 文件名。
2. 点击版本栏旁的「在 Bambu Studio 中打开」。页面提示「系统已受理打开 `底座/V2.step` 的请求，请在 Bambu Studio 中确认模型」，不宣称“已导入”；随后 Bambu Studio 拉起并处理该 STEP。
3. 切回「工作副本」。打开按钮禁用，旁注提示先选择已有锁定版本，或先核验几何并采纳；不会自动退回打开最新锁定版本。
4. 在测试副本中移走或修改当前锁定版本 `V2.step` 后重新点选该版本。3D 视口显示该版本缺失提示，不回退显示工作副本或上一版模型；按钮禁用并提示原因，切到完好的 `V1.step · 已锁定` 仍可正常打开。
5. 在未安装 Bambu Studio 的环境选中本地锁定版本。按钮禁用，旁注提示安装后重新选中版本触发复检，不会唤起默认 STEP 软件。
6. 触发打开失败（如系统拒绝启动）时，旁注给出失败原因与 Finder 替代路径（左侧文件树右键该文件选「在 Finder 中显示」后手动打开），直接再次点击原「在 Bambu Studio 中打开」按钮可重试。
7. 切换到远程只读项目时，不提供本地打开入口。

## 2. 范围边界与设计理由

- 职责划分：所有打印参数、打印板、支撑、切片、切片预览、打印前检查及发送打印全部由用户在 Bambu Studio 内完成；Studio 保留自身原有的 CAD 3D 与只读 STEP 视图，仅负责把已锁定 STEP 原文件交给本机 Bambu Studio 打开。
- 仅针对已锁定版本（`V1.step`、`V2.step`…）：工作副本 `model.step` 可能已通过几何核验，甚至与某个锁定版本字节一致，但工作副本本身可变，不能稳定代表特定已采纳版本；后续修改会覆盖原文件，导致外部软件中打开的几何与锁定版本脱节。因此本按钮仅打开已锁定版本，并始终按 `design.json` 的 `file`、`revision`、`hash` 做只读核验。
- 不改写 `design.json`：现行 `cclink-design/1`（`z.strictObject`）保持只读，不新增字段，不落盘任何打开记录或切片状态。打开反馈仅保留在当前视图内存态中，并绑定发起时的目标版本。
- 目标绑定与执行前复核：发起请求时固定 `(workspaceRoot, partDir, file, revision, hash)` 与请求序号；真正交给系统前再次复核工作区身份、清单内版本条目及原 STEP 文件（存在性、普通文件、根目录边界与现场 SHA-256 哈希）；迟到的异步反馈若与当前选中版本不一致直接丢弃，不串写到其他版本。
- 统一权限与 Agent 复用：界面按钮与 Agent（若接入工具）调用同一主进程业务服务。Agent 使用宿主授权的工作区与显式 `(partDir, versionFile)` 参数，不要求用户先在界面点选；权限完全交由主进程统一 Broker 按档位判定（完全访问下直接执行，不追加二次确认，模块内不自设白名单或降级）。

## 3. 状态说明

| 状态                            | 所有者                                            | 触发条件                                                                                             | 按钮旁反馈（与 UI 一致）                                                                                                                                                                                                                                                          | 恢复 / 可做动作                                | 诊断与验收                                                         |
| ------------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------ |
| 可打开                          | 主进程探测结果 + 当前显式选中锁定版本             | 本地项目、选中 `Vn.step · 已锁定`、文件存在且与 `design.json` 哈希一致、检出本机 Bambu Studio `.app` | 显示 `底座 · V2.step 已锁定`；点击后提示「系统已受理打开 `底座/V2.step` 的请求，请在 Bambu Studio 中确认模型。」                                                                                                                                                                  | 可重复点击，或切换其他已锁定版本               | 主进程记录目标路径、`.app` 路径与退出码 `0`；绝不显示“已导入”      |
| 版本未锁定（工作副本）          | `VersionControls` 当前选择态（`current` 为空）    | 选中「工作副本」                                                                                     | 按钮禁用；未采纳时提示「工作副本还没锁定。请选择已有锁定版本，或先核验几何并采纳。」；若当前几何刚采纳为 `V3.step` 且未再改动，提示「当前内容已采纳为 `V3.step`。请点选上方『V3.step · 已锁定』后打开。」                                                                         | 点选已有锁定版本，或先核验并采纳后再点选该版本 | 不产生外部进程调用；不能重复采纳未变化几何，不自动退回历史版       |
| 没有 STEP 或文件丢失 / 哈希不符 | 主进程只读核验 + `PartEdit` 目标绑定态            | 选中 `Vn.step` 但文件不存在、非普通文件、符号链接越界或 SHA-256 与清单不一致                         | 按钮禁用；视口显示该版本缺失提示（不回退显示旧模型或工作副本）；旁注「找不到 `底座/V2.step` 或文件已变化，无法打开。可切换到 `V1.step`，或恢复文件后重新选择。」                                                                                                                  | 切换至完好的已锁定版本，或恢复文件后重选       | 记录 `FILE_MISSING` / `HASH_MISMATCH` 与绑定目标，确认不展示旧模型 |
| 未安装 Bambu Studio             | `ExternalToolService` 固定目录探测                | `/Applications/BambuStudio.app` 与 `~/Applications/BambuStudio.app` 均未检出有效 `.app`              | 按钮禁用；旁注「本机未检测到 Bambu Studio。请安装 Bambu Studio 后重新选中该版本触发复检。」                                                                                                                                                                                       | 安装后重新选中该版本触发复检                   | 确认不会回落系统默认关联软件，不提供代装入口                       |
| 打开失败                        | 主进程调用返回错误（绑定当次目标）                | `/usr/bin/open -a` 返回非 0、应用无法启动或权限拒绝                                                  | 按钮保持可点；有明确错误时展示具体原因，原因未知时仅说明未能打开、不编造原因。示例（仅限模拟系统拒绝情境）：「系统拒绝启动 Bambu Studio，未能打开 `底座/V2.step`。请检查应用能否正常启动，再点上方按钮重试。也可在文件树右键该文件，选『在 Finder 中显示』后拖入 Bambu Studio。」 | 直接点击原按钮重试，或走 Finder 替代路径       | 主进程记录退出码与错误详情；切换版本后自动清除失败提示             |
| 远程只读项目                    | `projectView(project, 'product-design').readOnly` | 当前项目为远程只读                                                                                   | 不显示本地打开入口                                                                                                                                                                                                                                                                | 在本地项目或本地克隆后操作                     | 主进程同样拒绝远程工作区调用                                       |

## 4. 源码核实与扩展边界

以下行号均基于当前 worktree 实读核对，区分现有实现与需扩展部分：

- [VersionControls.tsx](../../../src/renderer/src/features/cad/product-design/VersionControls.tsx#L104-L133)、[L148-L152](../../../src/renderer/src/features/cad/product-design/VersionControls.tsx#L148-L152)、[L187-L188](../../../src/renderer/src/features/cad/product-design/VersionControls.tsx#L187-L188)、[L189-L219](../../../src/renderer/src/features/cad/product-design/VersionControls.tsx#L189-L219)
  - 现有：L104 `active = doc.versions.find((v) => v.file === current) ?? doc.versions.at(-1)` 会回退最新锁定版本（仅用于试装状态展示，不可用于打开）；L187–188 是锁定版本提示小字，L189–219 是工作副本操作区与错误栏。
  - 扩展：在版本栏上下文区旁新增唯一「在 Bambu Studio 中打开」按钮，严格绑定显式 `current`（且 `!readOnly && !section`）；`nav-meta` 试装状态跟随当前选中锁定版本，工作副本不借用历史版本冒充。
- [PartEdit.tsx](../../../src/renderer/src/features/cad/product-design/PartEdit.tsx#L234-L253)、[L308-L325](../../../src/renderer/src/features/cad/product-design/PartEdit.tsx#L308-L325)、[L450-L458](../../../src/renderer/src/features/cad/product-design/PartEdit.tsx#L450-L458)
  - 现有：L234–L253 的 `review(file)` 校验历史文件哈希，但 `catch` 仅弹窗而未清空旧 `historic`；L450–L458 的 `current={form.current ?? historic?.buffer ?? fixture.candidate ?? (effectiveView === 'before' ? null : (after?.stl ?? null))}` 在 `historic` 为空时会回退渲染工作副本 `after?.stl`。
  - 扩展：记录目标版本、请求序号与绑定目标的失败状态；目标历史文件读取或哈希校验失败时立即清空 `historic` 并显式渲染缺失态，阻断回退到工作副本或沿用旧模型打开。
- [product-design-service.ts](../../../src/main/cad/product-design/product-design-service.ts#L111-L137)、[step-assembly.ts](../../../src/main/cad/product-design/step-assembly.ts#L147-L165)、[product-design-ipc.ts](../../../src/main/cad/product-design/product-design-ipc.ts#L15-L85)、[design-data.ts](../../../src/shared/cad/product-design/design-data.ts#L1-L43)
  - 现有：`ProductDesignService.read`（L111–L137）已是只读清单入口；`step-assembly.ts`（L147–L165）采用先发布锁定 STEP（`publishAuthorizedFile`）、校验哈希再调用 `tasks.adopt` 并在失败时清理已发布文件的策略，并非跨文件原子事务；`product-design-ipc.ts` 提供 `ProjectFiles.open`、`files.scope(controller.signal)`、`files.project.assertCurrent()` 与 `inWorkspace` 守卫；`design-data.ts` 定义 `cclink-design/1`。
  - 扩展：复用上述只读清单与工作区守卫，新增打开锁定 STEP 的主进程业务动作，执行前复核清单内版本条目及原 STEP 文件，不改 `design.json`。
- [WorkbenchContent.tsx](../../../src/renderer/src/components/workbench/WorkbenchContent.tsx#L577-L584)、[FilePreview.tsx](../../../src/renderer/src/components/workbench/FilePreview.tsx#L213-L228)
  - 现有：`WorkbenchContent.tsx`（L577–L584）虽为 `result={{ kind: 'model' }}` 传入 `openExternal={() => fs.openPath(...)}`，但 `FilePreview.tsx`（L213–L228）的 `model` 分支直接渲染 `<ModelViewer />` 而非 `<FilePreviewBar />`，因此模型预览页不会出现通用外部打开按钮。
- [SpeakerFitPanel.tsx](../../../src/renderer/src/features/cad/product-design/SpeakerFitPanel.tsx#L994-L1003)、[file-context-actions.ts](../../../src/renderer/src/features/context-actions/domains/file-context-actions.ts#L608-L620)、[file-service.ts](../../../src/main/fs/file-service.ts#L2268-L2277)、[L2331-L2339](../../../src/main/fs/file-service.ts#L2331-L2339)
  - 现有：试装面板与文件树右键均复用 `fs.revealPath`（`validateWorkspaceTarget` + `shell.showItemInFolder`）；`file-service.ts` L2331–L2339 的 `openPath` 调用 `shell.openPath`，会走系统默认关联软件，不能直接用于指定 Bambu Studio。
  - 扩展：Finder 替代路径直接复用已有 `fs.revealPath`；在共用主进程文件/外部工具层新增「指定已检出应用打开已授权文件」原语，复用 `validateWorkspaceTarget`、普通文件与 `realpath` 越界检查及现场 SHA-256 校验。
- [user-app-catalog.ts](../../../src/main/external-tools/user-app-catalog.ts#L13-L19)、[L115-L130](../../../src/main/external-tools/user-app-catalog.ts#L115-L130)、[external-tools.ts](../../../src/shared/external-tools.ts#L6-L19)、[L44-L134](../../../src/shared/external-tools.ts#L44-L134)、[external-tool-service.ts](../../../src/main/external-tools/external-tool-service.ts#L56-L113)、[external-tool-probes.ts](../../../src/main/external-tools/external-tool-probes.ts#L35-L218)、[blender-locator.ts](../../../src/main/cad/blender-locator.ts#L12-L45)
  - 现有：`user-app-catalog.ts` 只管理一键代装发行包，不是应用启动器；`ExternalToolService` 与 `createExternalToolProbes`（如 `blenderCandidates` 扫描 `/Applications` 与 `~/Applications`）是唯一的外部工具检测层。
  - 扩展：仅新增已安装 `.app` 探测（检查 `/Applications/BambuStudio.app`、`~/Applications/BambuStudio.app`，通过 `Info.plist` 的 `CFBundleExecutable` 校验可执行文件存在，不设版本门槛与代装），启动时以 `execFile('/usr/bin/open', ['-a', verifiedAppBundlePath, verifiedStepAbsPath])` 独立参数执行，不经过 shell，不回落默认关联。

## 5. 待实机验证（macOS）

当前开发机未安装 Bambu Studio，以下 3 项以及 `Info.plist` 读取逻辑均尚未在实机验证，须在安装 Bambu Studio 的 macOS 机器运行：

1. 直接通过 `/usr/bin/open -a <BambuStudio.app> <Vn.step>` 传入 `.step` 时，Bambu Studio 能否直接受理并载入模型。
2. Bambu Studio 已运行时再次执行，观察其复用窗口、弹窗还是新起实例。
3. 指定应用是否严格生效，应用路径不存在时是否直接报错而不回落到默认 STEP 软件。（2027-01-02 已在开发机用不存在的应用路径执行 `/usr/bin/open -a`，退出码为 1，未打开默认软件。已安装时的效果仍待核验。）

### 可复制验证命令（兼容 macOS 默认 zsh，子 shell 隔离退出）

```sh
(
  APP_PATH=""
  for p in "/Applications/BambuStudio.app" "$HOME/Applications/BambuStudio.app"; do
    if [ -d "$p" ] && [ -f "$p/Contents/Info.plist" ]; then
      BIN_NAME="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$p/Contents/Info.plist" 2>/dev/null || true)"
      if [ -n "$BIN_NAME" ] && [ -x "$p/Contents/MacOS/$BIN_NAME" ]; then
        APP_PATH="$p"
        break
      fi
    fi
  done
  echo "APP_PATH=${APP_PATH:-未找到} (CFBundleExecutable=${BIN_NAME:-未知})"
  [ -n "$APP_PATH" ] || { echo "【停止】本机未检测到可用 BambuStudio.app"; exit 1; }

  STEP_PATH="$(osascript -e 'POSIX path of (choose file with prompt "请选择一个测试副本中的已锁定 .step 文件")' 2>/dev/null || true)"
  echo "STEP_PATH=${STEP_PATH:-已取消}"
  [ -f "$STEP_PATH" ] || { echo "【停止】未选择有效 STEP 文件"; exit 1; }

  /usr/bin/open -a "$APP_PATH" "$STEP_PATH"
  echo "首次 open 退出码=$?"

  printf "确认 Bambu Studio 已响应后按回车，测试已运行状态下再次打开..."
  read -r _ </dev/tty
  /usr/bin/open -a "$APP_PATH" "$STEP_PATH"
  echo "二次 open 退出码=$?"

  /usr/bin/open -a "/Applications/NotExist-BambuStudio-Check.app" "$STEP_PATH"
  echo "负向测试退出码=$?（期望非 0 且不唤起默认软件）"
)
```

### 通过标准

- 首次 `open` 退出码为 `0`，Bambu Studio 启动并正确载入所选 STEP 模型，未误开 FreeCAD 等默认关联软件。
- 二次 `open` 退出码为 `0`，记录已运行时的实际行为并确认请求未被静默丢弃。
- 负向测试退出码非 `0`，且系统未改用默认关联软件打开该 STEP 文件。
