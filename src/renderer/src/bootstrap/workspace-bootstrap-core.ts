import type { AppSettings } from '@shared/ipc/settings'
import type { DefaultWorkspaceResult, WorkspaceStateSnapshot } from '@shared/ipc/workspace-state'
import type { WorkspaceRef } from '@shared/workspace-ref'
import { summarizeWorkspaceConversationSnapshot } from '@shared/workspace-conversation-diagnostics'
import { workspaceRefFromKey } from '../utils/conversation-workspace'
import {
  prepareWorkspaceRestore,
  applyWorkspaceRestore,
  type WorkspaceRestoreSink,
} from '../utils/workspace-restore'
import { recordRendererDiagnosticLog } from '../features/diagnostics/renderer-diagnostic-log'

export interface WorkspaceBootstrapDeps extends WorkspaceRestoreSink {
  setRestoreBlocked?: (
    workspaceKey: string | null,
    ownerKey: string | null,
    blocked: boolean,
  ) => void
  ownerKey?: () => string | null
  isCurrent?: () => boolean
  externalWorkspace?: string | null
  openUnfiled?: boolean
  getSettings: () => Promise<AppSettings | null>
  ensureDefaultWorkspace: () => Promise<DefaultWorkspaceResult>
  reportWorkspaceError?: (error: string) => void
  resolveWorkspacePath: (workspacePath: string) => Promise<string | null>
  getWorkspaceState: (workspacePath?: string | null) => Promise<WorkspaceStateSnapshot>
  setWorkspacePath: (workspacePath: string | null) => void
  createLayoutRestore?: () => {
    hydrate: (sections: Record<string, unknown>) => void
    complete: () => Promise<void>
  }
  restoreAffairSelection?: (id: unknown, ref: WorkspaceRef) => void | Promise<void>
  getHydratedAgentConversations?: () => unknown
  initWorkspace: (
    workspacePath: string | null,
    settings: AppSettings | null,
  ) => Promise<string | null>
  refreshWorkspace: () => Promise<void>
  warn: (message: string, error: unknown) => void
}

export interface WorkspaceBootstrapResult {
  workspacePath: string | null
  canPersistRuntime: boolean
}

/** 恢复 main process 持久化的工作台状态；作为纯函数便于无 DOM 单测。 */
export async function restoreWorkspaceState(
  deps: WorkspaceBootstrapDeps,
): Promise<WorkspaceBootstrapResult> {
  let workspacePath: string | null = null
  let settings: AppSettings | null = null
  try {
    settings = await deps.getSettings().catch(() => null)
    if (!settings) throw new Error('无法读取启动设置，未创建或修改工作空间')
    let candidatePath = settings.lastWorkspacePath || null
    let startupError: string | null = null
    if (deps.externalWorkspace) candidatePath = deps.externalWorkspace
    else if (deps.openUnfiled && !candidatePath) candidatePath = null
    else if (settings.startupWorkspaceTarget === 'unfiled') candidatePath = null
    else if (settings.startupWorkspaceTarget === 'default' || !candidatePath) {
      const result = await deps.ensureDefaultWorkspace()
      candidatePath = result.success ? result.workspacePath : null
      if (!result.success)
        startupError = result.error || '默认工作空间不可用，请定位原目录或选择其他工作空间'
    }
    const resolvedPath = candidatePath
      ? await deps.resolveWorkspacePath(candidatePath).catch(() => null)
      : null
    if (candidatePath && !resolvedPath)
      startupError = '上次工作空间不可用，请定位原目录或选择其他工作空间；未创建空目录替代'
    workspacePath = await deps.initWorkspace(resolvedPath, settings)
    deps.setWorkspacePath(workspacePath)
    if (startupError) deps.reportWorkspaceError?.(startupError)
  } catch (error) {
    deps.warn('[WorkspaceBootstrap] 工作区确认失败:', error)
    workspacePath = null
    deps.setWorkspacePath(null)
    deps.reportWorkspaceError?.(error instanceof Error ? error.message : '工作空间恢复失败')
  }

  const owner = deps.ownerKey?.()
  const writable = (enabled: boolean) => {
    if (deps.ownerKey?.() === owner && deps.isCurrent?.() !== false)
      deps.setRestoreBlocked?.(workspacePath, owner ?? null, !enabled)
  }
  const layoutRestore = deps.createLayoutRestore?.()
  let snapshot: WorkspaceStateSnapshot
  try {
    snapshot = await deps.getWorkspaceState(workspacePath)
  } catch (error) {
    writable(false)
    deps.warn('[WorkspaceBootstrap] 工作台状态读取失败:', error)
    deps.reportWorkspaceError?.('工作台状态暂不可读，已暂停写回并保留原件')
    if (workspacePath) {
      try {
        await deps.refreshWorkspace()
      } catch (refreshError) {
        deps.warn('[WorkspaceBootstrap] 文件树现场恢复失败:', refreshError)
      }
    }
    return { workspacePath, canPersistRuntime: false }
  }

  let canPersistRuntime = true
  try {
    const sections = snapshot.sections
    const workspaceRef = workspaceRefFromKey(workspacePath)
    const storedConversationSummary = summarizeWorkspaceConversationSnapshot(
      sections.agentConversations,
    )
    if (deps.ownerKey?.() !== owner || deps.isCurrent?.() === false) throw Error('启动目标已变化')
    const plan = prepareWorkspaceRestore(snapshot, workspaceRef, owner)
    const scopedAgentSnapshot = plan.agent
    const scopedConversationSummary = summarizeWorkspaceConversationSnapshot(
      scopedAgentSnapshot.value,
    )
    recordRendererDiagnosticLog('info', [
      '[ConversationRestore] snapshot-scoped',
      {
        workspaceKind: workspaceRef.kind,
        snapshotUpdatedAt: snapshot.updatedAt,
        stored: storedConversationSummary,
        scoped: scopedConversationSummary,
      },
    ])
    applyWorkspaceRestore(plan, {
      ...deps,
      hydrateLayout: (value) =>
        layoutRestore ? layoutRestore.hydrate(sections) : deps.hydrateLayout(value),
    })
    try {
      await deps.restoreAffairSelection?.(plan.selection, workspaceRef)
    } catch (error) {
      deps.warn('[WorkspaceBootstrap] 旧交办选择迁移失败:', error)
    }
    const hydratedConversationSummary = summarizeWorkspaceConversationSnapshot(
      deps.getHydratedAgentConversations?.() ?? scopedAgentSnapshot.value,
    )
    recordRendererDiagnosticLog('info', [
      '[ConversationRestore] hydrate-applied',
      {
        workspaceKind: workspaceRef.kind,
        storedConversationCount: storedConversationSummary.storedConversationCount,
        scopedConversationCount: scopedConversationSummary.storedConversationCount,
        storedMessageCount: storedConversationSummary.messageCount,
        scopedMessageCount: scopedConversationSummary.messageCount,
        hydratedConversationCount: hydratedConversationSummary.storedConversationCount,
        hydratedMessageCount: hydratedConversationSummary.messageCount,
      },
    ])
  } catch (error) {
    recordRendererDiagnosticLog('error', ['[ConversationRestore] hydrate-failed', error])
    writable(false)
    deps.warn('[WorkspaceBootstrap] 工作台状态应用失败:', error)
    deps.reportWorkspaceError?.('工作台状态恢复失败，已暂停写回并保留原件')
    canPersistRuntime = false
  }

  if (canPersistRuntime) writable(true)
  if (canPersistRuntime && layoutRestore) {
    await layoutRestore
      .complete()
      .catch((error: unknown) =>
        deps.warn('[WorkspaceBootstrap] 布局兼容迁移失败，保留旧值:', error),
      )
  }

  if (workspacePath) {
    try {
      await deps.refreshWorkspace()
    } catch (error) {
      deps.warn('[WorkspaceBootstrap] 文件树现场恢复失败:', error)
    }
  }

  return { workspacePath, canPersistRuntime }
}
