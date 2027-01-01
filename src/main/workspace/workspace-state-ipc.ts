import type { BackgroundWorkRequest, BackgroundWorkResult } from '../../shared/background-work'
import { workspaceHomeFile } from './studio-home'
import { WorkspaceMemory } from './workspace-memory'
import type { MemorySources } from './workspace-memory-index'
import {
  type PersonalDiarySource,
  personalDiarySourceSchema,
  personalDiarySourceSection,
} from '../../shared/personal-diary-source'
import { workspaceStateIpcContracts } from '../../shared/ipc/workbench-contract'
import { ConversationChunks } from './conversation-chunks'
import { ConversationLimitError } from './conversation-json-file'
import { MissingConversationBaseError, WorkspaceStateService } from './workspace-state-service'
import type { DiaryChangeTracker } from './diary-change-tracker'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { SettingsService } from '../settings/settings-service'
import type { FileService } from '../fs/file-service'
import type { WebContents } from 'electron'
import { generateBrief } from './workspace-brief-ai'
import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { isMissingFileError } from './workspace-state-storage'
import type { WorkspaceBriefSnapshot } from '../../shared/workspace-brief'
import type {
  ArchivedConversationInfo,
  DefaultWorkspaceResult,
  SavedConversationVersion,
  WorkspaceStateSnapshot,
} from '../../shared/ipc/workspace-state'
import type { CompanyWorkspaceService } from '../company-workspace/company-workspace-service'

function savedVersions(snapshot: WorkspaceStateSnapshot) {
  const versions = snapshot?.conversationFiles?.versions
  if (!versions?.length) return {}
  const section = snapshot.sections.agentConversations as {
    conversations: Record<string, { updatedAt?: unknown }>
  }
  return {
    conversationVersions: versions.map(
      ([id, version]): SavedConversationVersion => [
        id,
        version,
        section.conversations[id]?.updatedAt,
      ],
    ),
  }
}

export function registerWorkspaceStateIpc(
  workspaceStateService: WorkspaceStateService,
  trustedRendererGuard: TrustedRendererGuard,
  settingsService?: SettingsService,
  fileService?: FileService,
  getCompanyService?: () => CompanyWorkspaceService | null,
  assertDiarySourceChange?: (previous: PersonalDiarySource) => Promise<void>,
  getDiaryChangeTracker?: () => DiaryChangeTracker | null,
  requestBriefText?: (prompt: string, signal: AbortSignal) => Promise<string>,
  businessEvidence?: (root: string) => Promise<MemorySources>,
  backgroundWork?: (input: BackgroundWorkRequest) => Promise<BackgroundWorkResult>,
  draftRemoteHome?: (
    ref: import('../../shared/workspace-ref').RemoteWorkspaceRef,
    signal: AbortSignal,
    generate: (prompt: string) => Promise<string>,
  ) => Promise<string>,
  canActivateRemote?: (ref: import('../../shared/workspace-ref').RemoteWorkspaceRef) => boolean,
): void {
  registerTrustedIpcContract(
    workspaceStateIpcContracts.backgroundWork,
    trustedRendererGuard,
    async (_event, input): Promise<BackgroundWorkResult> => {
      try {
        if (!backgroundWork) throw Error('后台工作服务尚未就绪')
        return await backgroundWork(input)
      } catch (error) {
        return {
          success: false,
          error:
            error instanceof Error && !('code' in error)
              ? error.message
              : '无法访问项目或写入本机记录，请检查目录和权限',
        }
      }
    },
  )
  trustedRendererGuard.assertWorkspaceOrigin =
    workspaceStateService.assertWorkspaceOrigin?.bind(workspaceStateService)
  trustedRendererGuard.onWorkspaceChanged = (listener) =>
    workspaceStateService.onActiveWorkspaceChanged(listener)
  trustedRendererGuard.workspaceActivation = () => {
    const { ref, generation } = workspaceStateService.getActivation()
    return { ref, generation, workspacePath: ref.kind === 'local' ? ref.path : null }
  }
  const drafts = new Map<number, { id: string; controller: AbortController }>()
  // All drafts belong to the current activation. Renderer cancellation can
  // arrive after a remote turn has already started, or never arrive at all.
  const cancelDrafts = () => {
    for (const { controller } of drafts.values()) controller.abort()
  }
  const memory = new WorkspaceMemory()
  const unsubscribe = workspaceStateService.onActiveWorkspaceChanged?.(() => {
    cancelDrafts()
    fileService?.invalidateFilePickerGrants()
    memory.dispose()
  })
  trustedRendererGuard.ipcRegistrations?.onDispose(() => {
    unsubscribe?.()
    cancelDrafts()
    memory.dispose()
  })
  registerTrustedIpcContract(
    workspaceStateIpcContracts.memory,
    trustedRendererGuard,
    async (event, path, request) => {
      const generation = workspaceStateService.getActiveLocalWorkspace().generation
      const active = () =>
        workspaceStateService.getActiveLocalWorkspace().generation === generation &&
        workspaceStateService.getActiveLocalWorkspace().workspacePath === path &&
        !event.sender.isDestroyed()
      if (
        !fileService ||
        !requestBriefText ||
        !businessEvidence ||
        (!active() && request.action !== 'stop')
      )
        throw Error('仅限当前本地项目')
      assertWorkspaceAccess(event.sender.id, path)
      const root = await realpath(path)
      assertWorkspaceAccess(event.sender.id, root)
      return memory.request(
        root,
        request,
        event.sender,
        fileService,
        active,
        (index, check, signal) =>
          fileService.withAccess({ rendererId: event.sender.id }, async () =>
            index.collect(fileService, await businessEvidence(root), check, signal),
          ),
        requestBriefText,
      )
    },
  )
  const cleanupBoundSenders = new WeakSet<WebContents>()
  const bindCapabilityCleanup = (sender: WebContents): void => {
    if (!fileService || cleanupBoundSenders.has(sender) || typeof sender.once !== 'function') return
    cleanupBoundSenders.add(sender)
    sender.once('destroyed', () => fileService.releaseRendererCapabilities(sender.id))
  }
  const assertWorkspaceAccess = (rendererId: number, workspaceKey?: string | null): void => {
    if (
      workspaceKey &&
      isAbsolute(workspaceKey) &&
      fileService &&
      !fileService.canActivateWorkspace(rendererId, workspaceKey)
    ) {
      throw new Error('工作空间状态只能访问当前项目或主进程已授权的项目')
    }
  }
  registerTrustedIpcContract(
    workspaceStateIpcContracts.inspectArchived,
    trustedRendererGuard,
    async (event, generation, owner, ids): Promise<ArchivedConversationInfo[]> => {
      const activation = workspaceStateService.getActivation()
      if (activation.ref.kind !== 'local' || activation.generation !== generation)
        throw Error('项目已切换')
      assertWorkspaceAccess(event.sender.id, activation.ref.path)
      return workspaceStateService.inspectArchived(activation, owner, [...new Set(ids)])
    },
  )
  async function runDraft<T>(
    sender: WebContents,
    id: string,
    collect: (signal: AbortSignal, generate: (prompt: string) => Promise<string>) => Promise<T>,
    timeoutMs = 30000,
  ) {
    if (!requestBriefText) throw Error('本机 Agent 尚未就绪')
    if (drafts.has(sender.id)) throw Error('已有提炼任务进行中')
    const senderId = sender.id
    const controller = new AbortController()
    const abort = () => controller.abort()
    drafts.set(senderId, { id, controller })
    sender.once('destroyed', abort)
    const signal = controller.signal
    const timeout = setTimeout(() => controller.abort(Error('提炼超时，请重试')), timeoutMs)
    const cancelled = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })

    try {
      const result = await Promise.race([
        collect(signal, (prompt) => requestBriefText!(prompt, signal)),
        cancelled,
      ])
      signal.throwIfAborted()
      return result
    } finally {
      clearTimeout(timeout)
      drafts.delete(senderId)
      sender.removeListener('destroyed', abort)
    }
  }
  registerTrustedIpcContract(
    workspaceStateIpcContracts.generateBrief,
    trustedRendererGuard,
    (event, path, id) => {
      assertWorkspaceAccess(event.sender.id, path)
      return runDraft(event.sender, id, async (signal, generate) => {
        const root = await realpath(path)
        signal.throwIfAborted()
        assertWorkspaceAccess(event.sender.id, root)
        return generateBrief(root, generate, signal)
      })
    },
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.draftRemoteHome,
    trustedRendererGuard,
    (event, ref, id) => {
      if (!draftRemoteHome) throw Error('远程首页起草暂不可用')
      return runDraft(
        event.sender,
        id,
        (signal, generate) => draftRemoteHome(ref, signal, generate),
        90000,
      )
    },
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.homeFile,
    trustedRendererGuard,
    (event, path, request) => {
      const sender = event.sender
      if (!fileService) throw Error('文件服务尚未就绪')
      const id = sender.id
      const generation = workspaceStateService.getActiveLocalWorkspace().generation
      assertWorkspaceAccess(id, path)
      const perform = async (
        signal?: AbortSignal,
        generate?: (prompt: string) => Promise<string>,
      ) => {
        const root = await realpath(path)
        const check = () => {
          signal?.throwIfAborted()
          const active = workspaceStateService.getActiveLocalWorkspace()
          if (
            sender.isDestroyed() ||
            active.workspacePath !== root ||
            active.generation !== generation
          )
            throw Error('项目已切换')
          assertWorkspaceAccess(id, root)
        }
        check()
        return fileService.withAccess({ rendererId: id }, () =>
          workspaceHomeFile(root, request, fileService, check, generate),
        )
      }
      return request.action === 'draft' ? runDraft(sender, request.id, perform, 90000) : perform()
    },
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.cancelBrief,
    trustedRendererGuard,
    (event, id) => {
      const draft = drafts.get(event.sender.id)
      if (draft?.id === id) draft.controller.abort()
    },
  )
  const previousDiarySource = async (workspaceKey: string | null | undefined): Promise<unknown> => {
    if (!workspaceKey || !isAbsolute(workspaceKey)) return undefined
    const config = await workspaceStateService.getWorkspaceSettings(workspaceKey)
    if (!config.settings.diary) return undefined
    return {
      version: 1,
      workspacePath: workspaceKey,
      projectId: await workspaceStateService.getLocalProjectId(workspaceKey),
      ...config.settings.diary,
    }
  }
  const guardDiaryChange = async (previous: unknown, value: unknown): Promise<void> => {
    if (!assertDiarySourceChange) return
    const before = personalDiarySourceSchema.safeParse(previous)
    const after = personalDiarySourceSchema.safeParse(value)
    if (
      before.success &&
      (!after.success ||
        before.data.workspacePath !== after.data.workspacePath ||
        before.data.projectId !== after.data.projectId ||
        before.data.directory !== after.data.directory ||
        before.data.timezone !== after.data.timezone ||
        before.data.taskIds.some((id) => !after.data.taskIds.includes(id)))
    )
      await assertDiarySourceChange(before.data)
  }
  registerTrustedIpcContract(
    workspaceStateIpcContracts.verifyLocalIdentity,
    trustedRendererGuard,
    async (event, path, id) => {
      assertWorkspaceAccess(event.sender.id, path)
      await workspaceStateService.verifyLocalIdentity(path, id)
    },
  )
  async function authorizedBrief(senderId: number, result: Promise<WorkspaceBriefSnapshot>) {
    const snapshot = await result
    const resolvedPaths: WorkspaceBriefSnapshot['resolvedPaths'] = Object.create(null)
    if (fileService)
      await fileService.withAccess({ rendererId: senderId }, async () => {
        await Promise.all(
          Object.entries(snapshot.resolvedPaths).map(async ([part, kind]) => {
            const stat = await fileService.stat(join(snapshot.workspaceKey, part)).catch(() => null)
            if (stat?.type === (kind === 'dir' ? 'directory' : 'file')) resolvedPaths[part] = kind
          }),
        )
      })
    return { ...snapshot, resolvedPaths }
  }
  registerTrustedIpcContract(
    workspaceStateIpcContracts.getBrief,
    trustedRendererGuard,
    (event, path) => {
      assertWorkspaceAccess(event.sender.id, path)
      return authorizedBrief(
        event.sender.id,
        workspaceStateService.getBrief(path, (root) =>
          assertWorkspaceAccess(event.sender.id, root),
        ),
      )
    },
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.saveBrief,
    trustedRendererGuard,
    (event, input) => {
      assertWorkspaceAccess(event.sender.id, input.workspacePath)
      return authorizedBrief(
        event.sender.id,
        workspaceStateService.saveBrief(input, (root) =>
          assertWorkspaceAccess(event.sender.id, root),
        ),
      )
    },
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.getSettings,
    trustedRendererGuard,
    (event, path) => {
      assertWorkspaceAccess(event.sender.id, path)
      return workspaceStateService.getWorkspaceSettings(path)
    },
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.saveSettings,
    trustedRendererGuard,
    async (event, input) => {
      assertWorkspaceAccess(event.sender.id, input.workspacePath)
      // Moving or retiming a diary must obey the same task handoff guard.
      await guardDiaryChange(
        await previousDiarySource(input.workspacePath),
        input.settings.diary
          ? {
              version: 1,
              workspacePath: input.workspacePath,
              projectId: await workspaceStateService.getLocalProjectId(input.workspacePath),
              ...input.settings.diary,
            }
          : null,
      )
      return workspaceStateService.saveWorkspaceSettings(input)
    },
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.inspectWorkspaceEntry,
    trustedRendererGuard,
    (event, path) => {
      if (!fileService) throw Error('文件服务未就绪')
      if (!fileService.canActivateWorkspace(event.sender.id, path)) {
        if (!workspaceStateService.isPersistedProjectStripPath?.(path)) {
          assertWorkspaceAccess(event.sender.id, path)
        }
        return lstat(path).then(
          () => {
            assertWorkspaceAccess(event.sender.id, path)
            return null
          },
          (error: unknown) => {
            if (isMissingFileError(error)) return null
            assertWorkspaceAccess(event.sender.id, path)
            return null
          },
        )
      }
      return workspaceStateService.inspectWorkspaceEntry(path, (root) =>
        assertWorkspaceAccess(event.sender.id, root),
      )
    },
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.previewWorkspaceDestination,
    trustedRendererGuard,
    (event, parent, name) => {
      if (!fileService) throw Error('文件服务未就绪')
      assertWorkspaceAccess(event.sender.id, parent)
      return workspaceStateService.previewWorkspaceDestination(parent, name, (root) =>
        assertWorkspaceAccess(event.sender.id, root),
      )
    },
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.createWorkspace,
    trustedRendererGuard,
    async (event, input) => {
      if (!fileService?.canActivateWorkspace(event.sender.id, input.parentPath))
        throw Error('请先通过目录选择器选择父目录')
      const result = await workspaceStateService.createWorkspace(input, (root) =>
        assertWorkspaceAccess(event.sender.id, root),
      )
      grant(event.sender, [result.workspacePath])
      return result
    },
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.diaryDocument,
    trustedRendererGuard,
    (event, input) => {
      if (input.workspacePath) assertWorkspaceAccess(event.sender.id, input.workspacePath)
      return workspaceStateService.diaryDocument(input)
    },
  )
  const defaultFailure = (error: unknown): DefaultWorkspaceResult => ({
    success: false,
    workspacePath: null,
    errorCode: 'DEFAULT_WORKSPACE_UNAVAILABLE',
    error: error instanceof Error ? error.message : '默认工作空间当前不可用',
  })
  const grant = (sender: WebContents, paths: string[]): void => {
    bindCapabilityCleanup(sender)
    // ADR 0052: a known project is browsable for the renderer's lifetime; no timed grant.
    fileService?.registerKnownWorkspaces(sender.id, paths)
  }
  registerTrustedIpcContract(
    workspaceStateIpcContracts.inspectDiaryImport,
    trustedRendererGuard,
    (event, path) => {
      assertWorkspaceAccess(event.sender.id, path)
      return workspaceStateService.inspectDiaryImport(path)
    },
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.importDiaryHistory,
    trustedRendererGuard,
    (event, preview) => {
      assertWorkspaceAccess(event.sender.id, preview.sourcePath)
      return workspaceStateService.importDiaryHistory(preview)
    },
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.listDiaryChanges,
    trustedRendererGuard,
    async (event, path) => {
      assertWorkspaceAccess(event.sender.id, path)
      return (await getDiaryChangeTracker?.()?.list(path)) ?? []
    },
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.undoDiaryChange,
    trustedRendererGuard,
    async (event, id) => {
      const tracker = getDiaryChangeTracker?.()
      if (!tracker) throw Error('改动记录当前不可用')
      const report = (await tracker.listAll()).find((item) => item.id === id)
      if (!report) throw Error('改动报告不存在')
      assertWorkspaceAccess(event.sender.id, report.workspacePath)
      return tracker.undo(id)
    },
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.describeDefaultPersonalSpace,
    trustedRendererGuard,
    () => workspaceStateService.describeDefaultPersonalSpace(),
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.initializePersonalSpace,
    trustedRendererGuard,
    async (event) => {
      const fixed = await workspaceStateService.initializePersonalSpace()
      grant(event.sender, [fixed.personal!.workspacePath])
      return fixed
    },
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.hubJournal,
    trustedRendererGuard,
    (_event, input) => workspaceStateService.requestJournal(input, requestBriefText),
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.hubDocument,
    trustedRendererGuard,
    (_event, input) => workspaceStateService.hubDocument(input),
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.hubImage,
    trustedRendererGuard,
    (_event, input) => workspaceStateService.hubImage(input),
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.hubOverview,
    trustedRendererGuard,
    async (event, action) => {
      if (action !== 'choose') return workspaceStateService.requestHub(action)
      const { dialog, BrowserWindow } = await import('electron')
      const parent = BrowserWindow.fromWebContents(event.sender)
      if (!parent) return null
      const result = await dialog.showOpenDialog(parent, {
        title: '选择汇总仓库根目录',
        properties: ['openDirectory'],
      })
      if (result.canceled || !result.filePaths[0] || event.sender.isDestroyed()) return null
      return workspaceStateService.requestHub('choose', result.filePaths[0])
    },
  )
  registerTrustedIpcContract(workspaceStateIpcContracts.getFixedSpaces, trustedRendererGuard, () =>
    workspaceStateService.getFixedSpaces(),
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.ensurePersonalSpace,
    trustedRendererGuard,
    async (event) => {
      const fixed = await workspaceStateService.ensurePersonalSpace(
        settingsService?.getAll().defaultWorkspacePath,
        { createDefault: false },
      )
      if (fixed.personal) grant(event.sender, [fixed.personal.workspacePath])
      return fixed
    },
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.saveCompanyGit,
    trustedRendererGuard,
    async (event, path, policy) => {
      assertWorkspaceAccess(event.sender.id, path)
      return workspaceStateService.updateCompanyGit(path, policy, () =>
        assertWorkspaceAccess(event.sender.id, path),
      )
    },
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.inspectCompanyGit,
    trustedRendererGuard,
    async (event, path) => {
      assertWorkspaceAccess(event.sender.id, path)
      const root = await realpath(path)
      assertWorkspaceAccess(event.sender.id, root)
      return workspaceStateService.inspectCompanyGit(root)
    },
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.inspectCompanySpace,
    trustedRendererGuard,
    async (event, path) => {
      assertWorkspaceAccess(event.sender.id, path)
      return workspaceStateService.inspectCompanySpace(path, (root) =>
        assertWorkspaceAccess(event.sender.id, root),
      )
    },
  )
  const preparedCompany = new WeakMap<
    WebContents,
    { workspacePath: string; projectId: string; previous: string | null }
  >()
  registerTrustedIpcContract(
    workspaceStateIpcContracts.prepareCompanySpace,
    trustedRendererGuard,
    async (event, input) => {
      if (input.workspacePath) assertWorkspaceAccess(event.sender.id, input.workspacePath)
      const fixed = await workspaceStateService.prepareCompanySpace(
        input,
        async (target, name) => {
          const service = getCompanyService?.()
          if (!service) throw new Error('公司能力当前不可用，请稍后重试；原资料已保留')
          await service.enableForBinding(target, name)
        },
        (root) => assertWorkspaceAccess(event.sender.id, root),
      )
      preparedCompany.set(event.sender, { ...fixed, previous: input.expectedCompany })
      grant(event.sender, [fixed.workspacePath])
      return fixed
    },
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.resolveFixedSpace,
    trustedRendererGuard,
    async (event, role) => {
      try {
        const workspacePath = await workspaceStateService.resolveFixedSpace(role)
        grant(event.sender, [workspacePath])
        return { success: true, workspacePath }
      } catch (error) {
        return defaultFailure(error)
      }
    },
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.getDefaultWorkspace,
    trustedRendererGuard,
    () => ({
      success: true,
      workspacePath:
        workspaceStateService.getFixedSpaces().personal?.workspacePath ??
        workspaceStateService.getDefaultWorkspacePath(
          settingsService?.getAll().defaultWorkspacePath,
        ),
    }),
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.ensureDefaultWorkspace,
    trustedRendererGuard,
    async (event) => {
      bindCapabilityCleanup(event.sender)
      try {
        if (!settingsService) throw new Error('设置服务当前不可用')
        const fixed = await workspaceStateService.ensurePersonalSpace(
          settingsService.getAll().defaultWorkspacePath,
          { createDefault: false },
        )
        // Not set up yet: start without a workspace; the renderer shows first use (D2).
        if (!fixed.personal) return { success: true, workspacePath: null }
        const workspacePath = fixed.personal.workspacePath
        fileService?.registerKnownWorkspaces(event.sender.id, [workspacePath])
        return { success: true, workspacePath }
      } catch (error) {
        return defaultFailure(error)
      }
    },
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.resolveLocalWorkspace,
    trustedRendererGuard,
    async (event, workspacePath) => {
      bindCapabilityCleanup(event.sender)
      if (fileService && !fileService.canActivateWorkspace(event.sender.id, workspacePath)) {
        return {
          valid: false,
          workspacePath: null,
          error: '工作空间必须来自主进程文件选择器或已登记的最近项目',
        }
      }
      const result = await workspaceStateService.resolveLocalWorkspace(workspacePath)
      if (fileService && result.valid && result.workspacePath) {
        // The switch reads the target before it becomes active; that must not depend on a
        // grant that can expire while the outgoing project is still saving (ADR 0052).
        fileService.registerKnownWorkspaces(event.sender.id, [result.workspacePath])
      }
      return result
    },
  )

  // Only a trusted main renderer can activate. A settlement read invalidates just
  // its unresolved request, before any late realpath result can publish it.
  const pending = new Map<WebContents, string>()
  trustedRendererGuard.ipcRegistrations?.onDispose(() => pending.clear())
  registerTrustedIpcContract(
    workspaceStateIpcContracts.getActivation,
    trustedRendererGuard,
    async ({ sender }, id) => {
      if (id && pending.get(sender) === id) pending.delete(sender)
      await workspaceStateService.settleCompanyActivation()
      return workspaceStateService.getActivation()
    },
  )
  let preferenceWrites = Promise.resolve()
  registerTrustedIpcContract(
    workspaceStateIpcContracts.setActiveLocalWorkspace,
    trustedRendererGuard,
    async (event, workspacePath, intent = 'selection', request) => {
      const { sender } = event
      bindCapabilityCleanup(sender)
      const authorizeCommit = () => {
        if (pending.get(sender) !== request.requestId || !trustedRendererGuard.isTrusted(event))
          return false
        if (
          workspacePath &&
          fileService &&
          !fileService.consumeWorkspaceActivation(sender.id, workspacePath)
        )
          throw Error('工作空间授权已失效，请重新从项目选择器打开')
        return true
      }
      try {
        if (!!request.remote !== (intent === 'remote') || (request.remote && workspacePath))
          throw Error('工作空间目标与切换意图不一致')
        workspaceStateService.assertActivation(request.expected)
        if (request.remote && !canActivateRemote?.(request.remote))
          throw Error('远程设备或工作空间已变化，请重新选择')
        if (
          workspacePath &&
          fileService &&
          !fileService.canActivateWorkspace(sender.id, workspacePath)
        )
          throw Error('工作空间授权已失效，请重新从项目选择器打开')
        if (request.companySwitch) {
          const prepared = preparedCompany.get(sender)
          if (
            !prepared ||
            prepared.workspacePath !== workspacePath ||
            prepared.projectId !== request.companySwitch.projectId ||
            prepared.previous !== request.companySwitch.previous ||
            intent !== 'selection'
          )
            throw Error('请重新选择并核验公司文件夹')
        }
        preparedCompany.delete(sender)
        pending.set(sender, request.requestId)
        const activeWorkspace = await workspaceStateService.setActiveLocalWorkspace(
          workspacePath,
          intent === 'remote',
          request,
          authorizeCommit,
        )
        if (!settingsService || intent === 'restore') return { success: true, activeWorkspace }

        const save = async () => {
          if (
            workspaceStateService.getActiveLocalWorkspace().generation !==
            activeWorkspace.generation
          )
            return
          const path = activeWorkspace.workspacePath
          await settingsService.set({
            lastWorkspacePath: path ?? '',
            startupWorkspaceTarget:
              intent === 'remote'
                ? 'resume'
                : path
                  ? path === workspaceStateService.getFixedSpaces().personal?.workspacePath
                    ? 'default'
                    : 'resume'
                  : 'unfiled',
          })
        }
        // A preference failure cannot undo a published selection. A newer
        // activation always wins over delayed writes or retries.
        const write = preferenceWrites.then(save)
        preferenceWrites = write.catch(async () => {
          console.warn('[WorkspaceState] 启动偏好保存失败，重试', activeWorkspace.generation)
          await save().catch(() =>
            console.warn('[WorkspaceState] 启动偏好重试失败', activeWorkspace.generation),
          )
        })
        // Never hold the renderer and its outgoing inputs hostage to slow disk I/O.
        let timeout: ReturnType<typeof setTimeout> | undefined
        try {
          const pending = await Promise.race([
            write.then(
              () => false,
              () => true,
            ),
            new Promise<boolean>((resolve) => {
              timeout = setTimeout(() => resolve(true), 250)
            }),
          ])
          return { success: true, activeWorkspace, ...(pending ? { preferencePending: true } : {}) }
        } finally {
          clearTimeout(timeout)
        }
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) }
      } finally {
        if (pending.get(sender) === request.requestId) pending.delete(sender)
      }
    },
  )

  const chunks = new ConversationChunks()
  trustedRendererGuard.ipcRegistrations?.onDispose(() => chunks.dispose())
  registerTrustedIpcContract(
    workspaceStateIpcContracts.get,
    trustedRendererGuard,
    async (event, workspaceKey, ownerKey, known, liveIds) => {
      assertWorkspaceAccess(event.sender.id, workspaceKey)
      const snapshot = await workspaceStateService.getSnapshot(
        workspaceKey,
        ownerKey,
        known ?? [],
        true,
        liveIds,
      )
      return chunks.project(
        { sender: event.sender, workspace: workspaceKey ?? null, owner: ownerKey ?? null },
        snapshot,
      )
    },
  )

  registerTrustedIpcContract(
    workspaceStateIpcContracts.readConversationChunk,
    trustedRendererGuard,
    ({ sender }, id, sequence) =>
      chunks.read(sender, id, sequence, (workspace) => assertWorkspaceAccess(sender.id, workspace)),
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.saveConversationChunk,
    trustedRendererGuard,
    async ({ sender }, workspace, owner, chunk, options) => {
      let committing = false
      try {
        assertWorkspaceAccess(sender.id, workspace)
        if (options && chunk.offset + chunk.data.byteLength !== chunk.totalBytes)
          throw Error('仅最后一块可携带会话操作')
        let saved: WorkspaceStateSnapshot | undefined
        const reply = await chunks.receive({ sender, workspace, owner }, chunk, async (value) => {
          assertWorkspaceAccess(sender.id, workspace)
          committing = true
          saved = await workspaceStateService.setSection(
            workspace,
            'agentConversations',
            value,
            owner,
            options,
          )
        })
        return saved ? { ...reply, ...savedVersions(saved) } : reply
      } catch (error) {
        if (error instanceof ConversationLimitError) {
          return {
            success: false,
            errorCode: 'agent_conversations_too_large' as const,
            rejectionReason: error.reason,
            rejectedFrameIndex: error.frameIndex,
            error: error.message,
          }
        }
        return {
          success: false,
          ...(error instanceof MissingConversationBaseError
            ? { retryFullConversationSnapshot: true }
            : {}),
          errorCode: 'workspace_flush_failed' as const,
          rejectionReason: committing ? ('storage' as const) : ('transfer' as const),
          error: error instanceof Error ? error.message : '保存会话分块失败',
        }
      }
    },
  )
  registerTrustedIpcContract(
    workspaceStateIpcContracts.setSection,
    trustedRendererGuard,
    async (_event, workspaceKey, section, value: unknown, ownerKey, options) => {
      try {
        assertWorkspaceAccess(_event.sender.id, workspaceKey)
        if (section === personalDiarySourceSection)
          throw new Error('日记只能放在项目自己的目录里，不再支持关联外部目录')
        if (section === 'project-sync') throw new Error('项目同步状态只由 Git 同步服务写入')
        if (section === 'tabs' || section === 'browserTabs' || section === 'browserBookmarks') {
          throw new Error(`${section} 已由主进程 Workbench model 单独拥有，renderer 不得直接写入`)
        }
        const snapshot = options
          ? await workspaceStateService.setSection(workspaceKey, section, value, ownerKey, options)
          : await workspaceStateService.setSection(workspaceKey, section, value, ownerKey)
        return section === 'agentConversations'
          ? { success: true, ...savedVersions(snapshot) }
          : { success: true, snapshot }
      } catch (error: unknown) {
        return {
          success: false,
          ...(error instanceof MissingConversationBaseError
            ? { retryFullConversationSnapshot: true }
            : {}),
          error: `保存 ${section} 失败：${error instanceof Error ? error.message : String(error)}`,
          errorCode: 'workspace_flush_failed' as const,
        }
      }
    },
  )

  registerTrustedIpcContract(
    workspaceStateIpcContracts.clear,
    trustedRendererGuard,
    async (_event, workspaceKey, ownerKey) => {
      try {
        assertWorkspaceAccess(_event.sender.id, workspaceKey)
        await workspaceStateService.clear(workspaceKey, ownerKey)
        return { success: true }
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error)
        return { success: false, error: message }
      }
    },
  )

  registerTrustedIpcContract(
    workspaceStateIpcContracts.listLocalWorkspaces,
    trustedRendererGuard,
    (event, ownerKey) => {
      bindCapabilityCleanup(event.sender)
      const workspaces = workspaceStateService.listLocalWorkspaces(ownerKey)
      const workspacePaths = workspaces.map((workspace) => workspace.workspacePath)
      // Registered roots are browsable without a timed grant (ADR 0052), so startup recovery can
      // probe them with fs:isDirectory before any one of them becomes active.
      fileService?.registerKnownWorkspaces(event.sender.id, workspacePaths)
      return workspaces
    },
  )

  registerTrustedIpcContract(workspaceStateIpcContracts.diagnostics, trustedRendererGuard, () => {
    return workspaceStateService.getDiagnostics()
  })
}
