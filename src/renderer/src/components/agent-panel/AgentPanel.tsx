import { localMessageQueueModel } from '../../features/agent-conversations/local-message-queue-model'
import { useMachineAccess } from '../../features/agent-composer/use-machine-access'
import { ReadingContext } from '../../features/agent-conversations/reading-context'
import { useContext, useEffect, useRef, useCallback, useState, useMemo } from 'react'
import { canChangeConversationRuntime } from '../../features/agent-conversations/conversation-state'
import {
  useAgentStore,
  useBrowserDownloadStore,
  useBrowserTaskStore,
  useDataSourceStore,
  useFsStore,
  useSettingsStore,
  useTabStore,
  useUIStore,
  useWorkspaceStore,
} from '../../stores'
import { useEditorFileStatus } from '../../features/agent-conversations/use-editor-file-status'
import { isOwnerConversationId } from '../../../../shared/owner/profile'
import { useAppPageStore } from '../../stores/app-page-store'
import { isDetachedFromMain, useWorkbenchWindowStore } from '../../stores/workbench-window-store'
import { activateOrFocusTab } from '../../utils/activate-or-focus-tab'
import { workspaceRefKey, workspaceRefLabel } from '../../../../shared/workspace-ref'
import { useImageImport } from '../../features/agent-conversations/use-image-import'
import {
  stripTrailingMentionToken,
  toMountedResource,
  toMountedSkill,
} from '../../features/agent-conversations/payload'
import { createConversationRunController } from '../../features/agent-conversations/conversation-run-controller'
import { createCompactionRecoveryConversation } from '../../features/agent-conversations/compaction-recovery'
import { agentFailurePresentation } from '../../features/agent-conversations/agent-failure-presentation'
import {
  buildResourceCandidates,
  buildSlashCandidates,
  type AgentSlashCandidate,
  buildQuickThreadList,
  buildActiveContextChips,
  createConversationRuntimeForWorkspace,
  type AgentResourceCandidate,
  type AgentSkillCandidate,
} from '../../features/agent-conversations/view-model'
import type { PermissionMode } from '../../types'
import type { BrowserActionLog, BrowserTaskRun } from '@shared/ipc/browser'
import type { AgentCapabilityStatus } from '@shared/agent-protocol'
import type { AgentRoleSummary, AgentSkillRef } from '@shared/agent-role'
import { DEFAULT_AGENT_RUNTIME_BINDING, supportsManualCompaction } from '@shared/agent-runtime'
import {
  AGENT_FOLLOW_UP,
  followUpUnavailableReason,
} from '../../features/agent-conversations/follow-up-actions'
import { useCommandStore } from '../../stores/command-store'
import { useComposerHistory } from '../../features/agent-composer/use-composer-history'
import { isAgentConfirmationVisible } from '../../utils/workspace-resource-visibility'
import {
  buildAgentDiagnosticMarkdown,
  selectDiagnosticBrowserTask,
} from '../../features/diagnostics/agent-diagnostic-report'
import { collectUnifiedDiagnosticReport } from '../../features/diagnostics/unified-diagnostic-report'
import { recordConversationNavigation } from '../../features/diagnostics/conversation-context-diagnostics'
import { APP_VERSION } from '../../app-metadata'
import { useCommandShortcutLabel } from '../../features/shortcuts/use-command-shortcut-label'
import { useToastStore } from '../common/Toast'
import {
  AGENT_FOCUS_COMPOSER_EVENT,
  composerFocusMatches,
} from '../../features/markdown/markdown-navigation'
import { openMountedResource } from '../../features/agent-conversations/open-mounted-resource'
import { useAgentRoles } from '../../features/agent-profiles/use-agent-profiles'
import { useAgentSkills } from '../../features/agent-skills/use-agent-skills'
import { useAgentNativeCommands } from '../../features/agent-conversations/use-agent-commands'
import {
  STUDIO_AGENT_COMMANDS,
  findStudioCommand,
  parseLeadingSlashCommand,
  resolveStudioCommand,
  type StudioAgentCommandId,
} from '@shared/agent-command'
import {
  applyAgentRoleToConversation,
  getApplyAgentRoleError,
} from '../../features/agent-roles/agent-role-actions'
import { buildAgentConversationTimeline } from '../../features/agent-roles/AgentConversationTimeline'
import {
  AgentPanelView,
  isAgentComposerCandidateSelectionKey,
  type AgentPanelActivityModel,
  type AgentPanelPermissionModel,
  type AgentPanelTimelineItem,
} from './agent-panel-view'
import { localAgentStatus } from './local-agent-status'
import { RemoteAgentController } from '../../features/cclink-remote/remote-agent-controller'
import { CodexHostAgentPanel } from '../../features/codexhost-workspace/CodexHostAgentPanel'
import { useTerminalConfirmationViewModels } from './terminal-confirmation-view-model'
import { agentPanelSurfaces } from './agent-panel-surfaces'
import {
  selectBrowserTabConversationTask,
  selectConversationBrowserTask,
} from '../../features/agent-conversations/browser-task-binding'
import {
  canDismissBrowserTask,
  dismissBrowserTask,
  downloadStatusLabel,
  getBrowserTaskCardActions,
  hasInFlightDownload,
  selectDisplayedBrowserTaskDownloads,
  selectVisibleBrowserTask,
  useDismissedBrowserTaskIds,
  type BrowserTaskCardActionId,
} from '../../features/agent-conversations/browser-task-visibility'

import {
  getBrowserDownloadActions,
  invokeBrowserDownloadAction,
  type BrowserDownloadActionId,
} from '../../features/browser/browser-download-actions'

type CandidatePicker =
  | { kind: 'resource'; source: 'button' | 'input'; query: string }
  | { kind: 'skill'; query: string; includeCommands: boolean }

export const RESOURCE_BUTTON_PICKER = { kind: 'resource', source: 'button', query: '' } as const

export function candidatePickerFromInput(text: string): CandidatePicker | null {
  const match = /(?:^|\s)([@/])([^\s@/]*)$/.exec(text)
  if (!match) return null
  const query = match[2] ?? ''
  return match[1] === '@'
    ? { kind: 'resource', source: 'input', query }
    : { kind: 'skill', query, includeCommands: /^\s*\/[^\s@/]*$/.test(text) }
}

/** Only a typed @ completion consumes part of the draft. */
export function resourceCompletionDraft(text: string, picker: CandidatePicker | null): string {
  return picker?.kind === 'resource' && picker.source === 'input'
    ? stripTrailingMentionToken(text)
    : text
}

interface AgentPanelProps {
  variant?: 'center' | 'side'
}

export function AgentPanel({ variant = 'side' }: AgentPanelProps): React.ReactElement {
  const activeWorkspaceRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const workspaceGeneration = useWorkspaceStore((state) => state.generation)

  if (activeWorkspaceRef.kind === 'remote' && activeWorkspaceRef.transport === 'codexhost') {
    return <CodexHostAgentPanel workspaceRef={activeWorkspaceRef} variant={variant} />
  }

  if (activeWorkspaceRef.kind === 'remote') {
    return (
      <RemoteAgentController
        key={workspaceRefKey(activeWorkspaceRef) + '::' + workspaceGeneration}
        workspaceRef={activeWorkspaceRef}
        workspaceGeneration={workspaceGeneration}
        variant={variant}
      />
    )
  }

  return <ClaimedLocalAgentPanel variant={variant} />
}

type ClaimRender = (standard: React.ReactElement) => React.ReactElement

/** What a registered feature claims the panel shows, or null. */
function useRegisteredClaim(): ClaimRender | null {
  // The registry is filled at module load and never shrinks, so the hook count is stable.
  let render: ClaimRender | null = null
  for (const surface of agentPanelSurfaces()) {
    const claimed = surface.useClaim()
    if (!render && claimed) render = claimed
  }
  return render
}

/** The local panel, unless a registered feature claims what the panel shows. */
function ClaimedLocalAgentPanel({ variant = 'side' }: AgentPanelProps): React.ReactElement {
  const render = useRegisteredClaim()
  const standard = <LocalAgentPanelController variant={variant} />
  return render ? render(standard) : standard
}

function LocalAgentPanelController({ variant = 'side' }: AgentPanelProps): React.ReactElement {
  const conversations = useAgentStore((s) => s.conversations)
  const conversationOrder = useAgentStore((s) => s.conversationOrder)
  const activeConversationId = useAgentStore((s) => s.activeConversationId)
  const messages = useAgentStore((s) => s.messages)
  const input = useAgentStore((s) => s.input)
  const loading = useAgentStore((s) => s.loading)
  const backendState = useAgentStore((s) => s.backendState)
  const sessionId = useAgentStore((s) => s.sessionId)
  const lastCost = useAgentStore((s) => s.lastCost)
  const contextUsage = useAgentStore((s) => s.contextUsage)
  const contextCompaction = useAgentStore((s) => s.contextCompaction)
  const allPendingConfirmations = useAgentStore((s) => s.pendingConfirmations)
  const permissionMode = useAgentStore((s) => s.permissionMode)
  const setInput = useAgentStore((s) => s.setInput)
  const setContextUsage = useAgentStore((s) => s.setContextUsage)
  const removePendingConfirmation = useAgentStore((s) => s.removePendingConfirmation)
  const setPermissionMode = useAgentStore((s) => s.setPermissionMode)
  const addMountedResource = useAgentStore((s) => s.addMountedResource)
  const removeMountedResource = useAgentStore((s) => s.removeMountedResource)
  const addPendingImages = useAgentStore((s) => s.addPendingImages)
  const removePendingImage = useAgentStore((s) => s.removePendingImage)
  const addMountedSkill = useAgentStore((s) => s.addMountedSkill)
  const removeMountedSkill = useAgentStore((s) => s.removeMountedSkill)
  const scope = useAgentStore((s) => s.scope)
  const createConversation = useAgentStore((s) => s.createConversation)
  const switchConversation = useAgentStore((s) => s.switchConversation)
  const restoreArchivedConversation = useAgentStore((s) => s.restoreArchivedConversation)
  const setRuntimeBinding = useAgentStore((s) => s.setRuntimeBinding)
  const tabs = useTabStore((s) => s.tabs)
  const reading = useContext(ReadingContext)
  const selectedTabId = useTabStore((s) => s.activeTabId)
  const activeTabId = reading ? null : selectedTabId
  const openTab = useTabStore((s) => s.openTab)
  const settings = useSettingsStore((s) => s.settings)
  const loadSettings = useSettingsStore((s) => s.loadSettings)
  const updateSettings = useSettingsStore((s) => s.updateSettings)
  const editorFiles = useEditorFileStatus()
  const selectedPath = useFsStore((s) => s.selectedPath)
  const activeWorkspaceRef = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const browserTasks = useBrowserTaskStore((s) => s.tasks)
  const browserActionLogs = useBrowserTaskStore((s) => s.actionLogs)
  const upsertBrowserTask = useBrowserTaskStore((s) => s.upsertTask)
  const upsertBrowserActionLog = useBrowserTaskStore((s) => s.upsertActionLog)
  const refreshBrowserTasks = useBrowserTaskStore((s) => s.refresh)
  const browserDownloads = useBrowserDownloadStore((s) => s.downloads)
  const upsertBrowserDownload = useBrowserDownloadStore((s) => s.upsertDownload)
  const refreshBrowserDownloads = useBrowserDownloadStore((s) => s.refresh)
  const dataSources = useDataSourceStore((s) => s.sources)
  const savedQueriesBySourceId = useDataSourceStore((s) => s.savedQueriesBySourceId)
  const loadDataSources = useDataSourceStore((s) => s.loadSources)
  const loadSavedQueries = useDataSourceStore((s) => s.loadSavedQueries)
  const steerKey = useCommandShortcutLabel(AGENT_FOLLOW_UP.supplement.id)
  const showToast = useToastStore((s) => s.show)
  const { roles, error: rolesError } = useAgentRoles()
  const { skills: availableSkills, error: skillsError } = useAgentSkills()
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const focusedTabConversationRef = useRef<string | null>(null)
  const [picker, setPicker] = useState<CandidatePicker | null>(null)
  const resourceQuery = picker?.kind === 'resource' ? picker.query : null
  const skillQuery = picker?.kind === 'skill' ? picker.query : null
  const slashAtStart = picker?.kind === 'skill' && picker.includeCommands
  const [toolbarMenuRequest, setToolbarMenuRequest] = useState<{
    menu: 'runtime' | 'permission' | 'context'
    nonce: number
  } | null>(null)
  const [mentionSelectedIndex, setMentionSelectedIndex] = useState(0)
  const [persistedPublishingBinding, setPersistedPublishingBinding] = useState<{
    tabId: string
    affairId: string
    attemptId: string
    executionGeneration: number
    conversationId: string
  } | null>(null)
  const pendingConfirmations = useMemo(
    () =>
      allPendingConfirmations.filter((confirmation) =>
        isAgentConfirmationVisible(confirmation, activeConversationId),
      ),
    [activeConversationId, allPendingConfirmations],
  )
  const terminalConfirmationModels = useTerminalConfirmationViewModels()
  const runController = useMemo(
    () => createConversationRunController({ conversationId: activeConversationId }),
    [activeConversationId],
  )
  const contextCompacting = contextCompaction.status === 'compacting'

  useEffect(() => {
    let cancelled = false
    void window.cclinkStudio.agent.getContextUsage(activeConversationId).then((usage) => {
      if (!cancelled && usage) setContextUsage(usage, activeConversationId)
    })
    return () => {
      cancelled = true
    }
  }, [activeConversationId, setContextUsage])

  useEffect(() => {
    void refreshBrowserTasks()
    const offTask = window.cclinkStudio.browser.onTaskChanged(({ task }) => {
      upsertBrowserTask(task)
    })
    const offLog = window.cclinkStudio.browser.onActionLogChanged(({ log }) => {
      upsertBrowserActionLog(log)
    })
    const offDownload = window.cclinkStudio.browser.onDownloadChanged(({ download }) => {
      upsertBrowserDownload(download)
    })
    return () => {
      offTask()
      offLog()
      offDownload()
    }
  }, [refreshBrowserTasks, upsertBrowserTask, upsertBrowserActionLog, upsertBrowserDownload])

  const referencedDownloadIds = useMemo(
    () =>
      JSON.stringify(
        [...new Set(Object.values(browserTasks).flatMap((task) => task.downloadIds))].sort(),
      ),
    [browserTasks],
  )
  useEffect(() => {
    let disposed = false
    let retry: ReturnType<typeof setTimeout>
    const ids: string[] = JSON.parse(referencedDownloadIds)
    const refresh = (): void => {
      void refreshBrowserDownloads(ids).catch(() => {
        if (!disposed) retry = setTimeout(refresh, 5000)
      })
    }
    refresh()
    return () => {
      disposed = true
      clearTimeout(retry)
    }
  }, [refreshBrowserDownloads, referencedDownloadIds])

  const activeBrowserTab = useMemo(
    () => tabs.find((tab) => tab.id === activeTabId && tab.type === 'browser') ?? null,
    [activeTabId, tabs],
  )
  const activeBrowserTabId = activeBrowserTab?.id ?? null
  const activePublishingAffairId = useMemo(() => {
    const tab = tabs.find((candidate) => candidate.id === activeTabId)
    return tab?.type === 'article-publishing' ? (tab.articlePublishing?.affairId ?? null) : null
  }, [activeTabId, tabs])
  const activeConversationBrowserTask = useMemo(
    () =>
      selectConversationBrowserTask({
        tasks: Object.values(browserTasks),
        conversationId: activeConversationId,
        workspaceKey: workspaceRefKey(activeWorkspaceRef),
      }),
    [activeConversationId, activeWorkspaceRef, browserTasks],
  )
  const activeTabConversationTask = useMemo(
    () =>
      activeBrowserTabId
        ? selectBrowserTabConversationTask({
            tasks: Object.values(browserTasks),
            tabId: activeBrowserTabId,
            workspaceKey: workspaceRefKey(activeWorkspaceRef),
          })
        : null,
    [activeBrowserTabId, activeWorkspaceRef, browserTasks],
  )

  useEffect(() => {
    let cancelled = false
    if (!activeBrowserTabId || activeWorkspaceRef.kind !== 'local') {
      setPersistedPublishingBinding(null)
      return
    }
    // Navigation replaces the Tab object as URL/title change. The binding lifecycle belongs to the
    // stable Tab id, otherwise navigation churn repeatedly clears and restores the Agent selection.
    // Never project the previous Browser Tab's publishing Agent while the persistent mapping for
    // the newly focused Tab is still loading.
    setPersistedPublishingBinding(null)
    const refresh = async () => {
      const result = await window.cclinkStudio.webAffairs.getSnapshot({
        workspaceRef: activeWorkspaceRef,
      })
      if (cancelled) return
      if (!result.success) {
        setPersistedPublishingBinding(null)
        return
      }
      const affair = result.data.affairs.find((candidate) => {
        const attemptId = candidate.articlePublishing?.execution.currentAttemptId
        const attempt = attemptId
          ? candidate.attempts.find((item) => item.id === attemptId)
          : undefined
        return candidate.kind === 'article-publishing' && attempt?.tabId === activeBrowserTabId
      })
      const attemptId = affair?.articlePublishing?.execution.currentAttemptId
      const attempt = attemptId ? affair?.attempts.find((item) => item.id === attemptId) : undefined
      setPersistedPublishingBinding(
        affair && attempt
          ? {
              tabId: activeBrowserTabId,
              affairId: affair.id,
              attemptId: attempt.id,
              executionGeneration: attempt.executionGeneration,
              conversationId: attempt.conversationId ?? `article-publishing-${affair.id}`,
            }
          : null,
      )
    }
    void refresh()
    const offChanged = window.cclinkStudio.webAffairs.onChanged(() => void refresh())
    return () => {
      cancelled = true
      offChanged()
    }
  }, [activeBrowserTabId, activeWorkspaceRef])

  useEffect(() => {
    let cancelled = false
    const taskConversationId = activeTabConversationTask?.correlation?.conversationId
    const publishingConversationId = activePublishingAffairId
      ? `article-publishing-${activePublishingAffairId}`
      : null
    // Clearing state in the lookup effect only takes effect on the next render.
    // Do not focus the previous Tab's conversation while this Tab's lookup is pending.
    const currentPublishingBinding =
      persistedPublishingBinding?.tabId === activeBrowserTabId ? persistedPublishingBinding : null
    const conversationId =
      taskConversationId ?? currentPublishingBinding?.conversationId ?? publishingConversationId
    if (!conversationId) {
      focusedTabConversationRef.current = null
      // No binding is not a request to select the global conversation. During Tab startup the
      // mapping may still be loading; the workspace fallback below exclusively owns that case.
      // Selecting agent-default here fights that fallback (it is not in the local workspace).
      return
    }
    const bindingKey = activeTabConversationTask
      ? `browser:${activeTabConversationTask.tabId}:${activeTabConversationTask.id}:${conversationId}`
      : currentPublishingBinding
        ? `persisted-browser:${activeBrowserTabId}:${currentPublishingBinding.affairId}:${currentPublishingBinding.attemptId}:g${currentPublishingBinding.executionGeneration}:${conversationId}`
        : `article-publishing:${activePublishingAffairId}:${conversationId}`
    if (focusedTabConversationRef.current === bindingKey) return
    // Keep a feature conversation open when the user changes the workbench Tab.
    if (isOwnerConversationId(activeConversationId)) return
    const conversation = conversations[conversationId]
    if (!conversation) {
      createConversation({
        id: conversationId,
        runtime: createConversationRuntimeForWorkspace(activeWorkspaceRef),
      })
    } else if (conversation.archivedAt) {
      void restoreArchivedConversation(conversationId)
        .then(() => {
          if (cancelled) return
          focusedTabConversationRef.current = bindingKey
          switchConversation(conversationId)
        })
        .catch(() => {
          if (!cancelled) focusedTabConversationRef.current = null
        })
      return () => {
        cancelled = true
      }
    }
    focusedTabConversationRef.current = bindingKey
    switchConversation(conversationId)
    return () => {
      cancelled = true
    }
  }, [
    activePublishingAffairId,
    activeBrowserTabId,
    activeConversationId,
    activeTabConversationTask,
    activeWorkspaceRef,
    conversations,
    createConversation,
    persistedPublishingBinding,
    restoreArchivedConversation,
    switchConversation,
  ])

  useEffect(() => {
    void loadDataSources()
    void loadSavedQueries()
  }, [loadDataSources, loadSavedQueries])

  useEffect(() => {
    void loadSettings()
  }, [loadSettings])

  useEffect(() => {
    const focusComposer = (event: Event): void => {
      if (composerFocusMatches(event, activeConversationId)) inputRef.current?.focus()
    }
    window.addEventListener(AGENT_FOCUS_COMPOSER_EVENT, focusComposer)
    return () => window.removeEventListener(AGENT_FOCUS_COMPOSER_EVENT, focusComposer)
  }, [activeConversationId])

  const handleSend = useCallback(async () => {
    setPicker(null)
    if (reading && (!reading.materials || reading.conversationId !== activeConversationId)) {
      showToast('请先选择可用的资料会话。', 'error')
      return
    }
    const result = await runController.send(input, reading ?? undefined)
    if (reading && result.status === 'ignored' && result.reason !== 'empty')
      showToast('当前会话忙或不可用，请在本轮结束后重试。', 'info')
    if (result.status === 'failed') showToast(result.error, 'error')
  }, [input, runController, showToast, reading, activeConversationId])

  const handleCompactContext = useCallback(
    async (instructions: string) => {
      const result = await runController.compact(instructions)
      if (result.status === 'failed') showToast(result.error, 'error')
    },
    [runController, showToast],
  )

  const updateMentionQueryFromInput = useCallback((text: string) => {
    setPicker(candidatePickerFromInput(text))
    setMentionSelectedIndex(0)
  }, [])

  const handleInputChange = useCallback(
    (text: string) => {
      setInput(text, activeConversationId)
      updateMentionQueryFromInput(text)
    },
    [activeConversationId, setInput, updateMentionQueryFromInput],
  )
  const handleComposerHistoryKeyDown = useComposerHistory({
    conversationId: activeConversationId,
    messages,
    value: input,
    onValueChange: handleInputChange,
    textareaRef: inputRef,
  })

  const handleMountResource = useCallback(
    (resource: AgentResourceCandidate) => {
      addMountedResource(toMountedResource(resource), activeConversationId)
      const nextDraft = resourceCompletionDraft(input, picker)
      if (nextDraft !== input) setInput(nextDraft, activeConversationId)
      setPicker(null)
      setMentionSelectedIndex(0)
      requestAnimationFrame(() => inputRef.current?.focus())
    },
    [activeConversationId, addMountedResource, input, picker, setInput],
  )

  const handleRemoveMountedResource = useCallback(
    (resourceId: string) => {
      removeMountedResource(resourceId, activeConversationId)
    },
    [activeConversationId, removeMountedResource],
  )

  const handleMountSkill = useCallback(
    (skill: AgentSkillCandidate) => {
      void addMountedSkill(toMountedSkill(skill), activeConversationId).then((saved) => {
        if (!saved) showToast('Skill 挂载保存失败，原配置已保留', 'error')
      })
      setInput(stripTrailingMentionToken(input), activeConversationId)
      setPicker(null)
      setMentionSelectedIndex(0)
      requestAnimationFrame(() => inputRef.current?.focus())
    },
    [activeConversationId, addMountedSkill, input, setInput, showToast],
  )

  const handleRemoveMountedSkill = useCallback(
    (skill: AgentSkillRef) => {
      void removeMountedSkill(skill, activeConversationId).then((saved) => {
        if (!saved) showToast('Skill 移除保存失败，原配置已保留', 'error')
      })
    },
    [activeConversationId, removeMountedSkill, showToast],
  )

  const handleAbort = useCallback(async () => {
    const result = await runController.abort()
    if (result.status === 'failed') showToast(result.error, 'error')
  }, [runController, showToast])

  // 权限确认：允许
  const handleConfirmApprove = useCallback(
    async (id: string, alwaysAllow = false) => {
      await window.cclinkStudio.agent.resolveToolConfirmation(id, true, alwaysAllow)
      removePendingConfirmation(id)
    },
    [removePendingConfirmation],
  )

  // 权限确认：拒绝
  const handleConfirmReject = useCallback(
    async (id: string) => {
      await window.cclinkStudio.agent.resolveToolConfirmation(id, false)
      removePendingConfirmation(id)
    },
    [removePendingConfirmation],
  )

  const machineAccess = useMachineAccess(activeConversationId)
  // 切换权限模式：统一走 settings:set 持久化（ADR 0020），两个入口显示一致
  const handlePermissionModeChange = useCallback(
    async (nextMode: PermissionMode) => {
      if (nextMode === permissionMode) return
      const saved = await updateSettings({ permissionMode: nextMode })
      if (!saved) {
        showToast('权限模式保存失败，已保持原模式', 'error')
        return
      }
      setPermissionMode(nextMode)
    },
    [permissionMode, setPermissionMode, updateSettings, showToast],
  )

  const handleRoleChange = useCallback(
    async (role: AgentRoleSummary) => {
      const conversation = useAgentStore.getState().conversations[activeConversationId]
      if (!conversation) return
      const result = await applyAgentRoleToConversation(conversation.id, {
        roleId: role.roleId,
        version: role.version,
      })
      const failure = getApplyAgentRoleError(result)
      showToast(failure ?? `当前会话已切换为「${role.label}」`, failure ? 'error' : 'success')
    },
    [activeConversationId, showToast],
  )

  const handleOpenAgentSettings = useCallback(() => {
    openTab({ type: 'settings', title: 'Agent 设置', icon: '⚙️', settingsSection: 'agent' })
  }, [openTab])

  const handleCopyDiagnostics = useCallback(async () => {
    const conversation = useAgentStore.getState().conversations[activeConversationId] ?? null
    const diagnosticWorkspaceKey = workspaceRefKey(
      conversation?.runtime.workspaceRef ?? activeWorkspaceRef,
    )
    const currentMessages = conversation?.messages ?? messages
    const browserTab = activeBrowserTab
      ? activeBrowserTab
      : activeConversationBrowserTask
        ? tabs.find(
            (tab) => tab.id === activeConversationBrowserTask.tabId && tab.type === 'browser',
          )
        : scope.kind === 'browser'
          ? tabs.find((tab) => tab.id === scope.instanceId && tab.type === 'browser')
          : tabs.find((tab) => tab.id === activeTabId && tab.type === 'browser')
    let browserTabId =
      browserTab?.id ??
      activeConversationBrowserTask?.tabId ??
      (scope.kind === 'browser' ? scope.instanceId : null)
    let currentUrl = browserTab?.initialUrl ?? null
    let viewState = null
    let pageDiagnostics = null
    let browserRuntime = null
    let agentRuntime = null
    let capabilities: AgentCapabilityStatus[] = []

    try {
      agentRuntime = await window.cclinkStudio.agent.getStatus(activeConversationId)
    } catch {
      agentRuntime = null
    }

    try {
      capabilities = await window.cclinkStudio.agent.getCapabilities()
    } catch {
      capabilities = []
    }

    if (!browserTabId) {
      try {
        browserTabId = await window.cclinkStudio.browser.getActiveViewId(diagnosticWorkspaceKey)
      } catch {
        browserTabId = null
      }
    }

    if (browserTabId) {
      try {
        currentUrl = await window.cclinkStudio.browser.getCurrentURL(browserTabId)
      } catch {
        currentUrl = browserTab?.initialUrl ?? null
      }
      try {
        viewState = await window.cclinkStudio.browser.getViewState()
      } catch {
        viewState = null
      }
      try {
        browserRuntime = await window.cclinkStudio.browser.getRuntimeDiagnostics(browserTabId)
        pageDiagnostics = browserRuntime.page
      } catch {
        try {
          pageDiagnostics = await window.cclinkStudio.browser.getDiagnostics(browserTabId)
        } catch {
          pageDiagnostics = null
        }
      }
    }

    const diagnosticTask = selectDiagnosticBrowserTask({
      tasks: Object.values(browserTasks),
      tabId: browserTabId,
      workspaceKey: diagnosticWorkspaceKey,
      conversationId: conversation?.id ?? null,
    })
    const diagnosticDownloads = diagnosticTask
      ? diagnosticTask.downloadIds
          .map((downloadId) => browserDownloads[downloadId])
          .filter((record) => record != null)
      : []
    const agentReport = buildAgentDiagnosticMarkdown({
      appVersion: APP_VERSION,
      platform: navigator.platform,
      workspaceRef: activeWorkspaceRef,
      conversation,
      agentRuntime,
      capabilities,
      messages: currentMessages,
      backendState,
      permissionMode,
      scope,
      browser: {
        tabId: browserTabId,
        url: browserRuntime?.visibleUrl ?? currentUrl,
        title: browserRuntime?.visibleTitle || browserTab?.title || null,
        profile: browserRuntime?.profileId ?? browserTab?.browserProfile ?? null,
        viewState: browserRuntime?.viewState ?? viewState,
      },
      browserRuntime,
      pageDiagnostics,
      browserTask: diagnosticTask,
      browserActionLogs: diagnosticTask ? (browserActionLogs[diagnosticTask.id] ?? []) : [],
      browserDownloads: diagnosticDownloads,
      pendingConfirmationCount: pendingConfirmations.length,
    })

    try {
      const activeFilePath = tabs.find((tab) => tab.id === activeTabId)?.filePath ?? null
      const diagnosticReport = await collectUnifiedDiagnosticReport({
        agentReport,
        activeFilePath,
      })
      await copyTextToClipboard(diagnosticReport)
      showToast('完整诊断日志已复制', 'success')
    } catch (err) {
      showToast(`复制诊断日志失败: ${String(err)}`, 'error')
    }
  }, [
    activeConversationId,
    activeConversationBrowserTask,
    activeBrowserTab,
    activeTabId,
    activeWorkspaceRef,
    backendState,
    browserActionLogs,
    browserDownloads,
    browserTasks,
    messages,
    pendingConfirmations.length,
    permissionMode,
    scope,
    showToast,
    tabs,
  ])

  const allQuickThreads = useMemo(
    () =>
      buildQuickThreadList({
        conversations,
        conversationOrder,
        activeConversationId,
        activeWorkspaceRef,
        pendingConfirmationCount: pendingConfirmations.length,
        expanded: true,
      }),
    [
      activeConversationId,
      activeWorkspaceRef,
      conversationOrder,
      conversations,
      pendingConfirmations.length,
    ],
  )
  useEffect(() => {
    const active = conversations[activeConversationId]
    if (
      active &&
      !active.archivedAt &&
      (allQuickThreads.some((thread) => thread.id === activeConversationId) ||
        // A desk or affair opened from its own entry stays active outside the quick list.
        isOwnerConversationId(activeConversationId))
    ) {
      return
    }
    const fallback = allQuickThreads.find((thread) => !conversations[thread.id]?.archivedAt)
    if (fallback) {
      switchConversation(fallback.id)
    } else {
      createConversation({
        runtime: createConversationRuntimeForWorkspace(activeWorkspaceRef),
      })
    }
    recordConversationNavigation(
      'panel-fallback',
      activeWorkspaceRef,
      activeConversationId,
      active,
      useAgentStore.getState().activeConversationId,
    )
  }, [
    activeConversationId,
    activeWorkspaceRef,
    allQuickThreads,
    conversations,
    createConversation,
    switchConversation,
  ])

  const riskLabel: Record<string, string> = {
    read: '只读',
    write: '写入',
    destructive: '破坏性',
  }

  const activeConversation = conversations[activeConversationId]
  const dismissedBrowserTaskIds = useDismissedBrowserTaskIds()
  const activeBrowserTask = useMemo(
    () =>
      // The card lives in the conversation timeline: only BrowserTasks owned by the active
      // conversation (or uncorrelated manual ones on the visible Browser Tab) are shown here;
      // another conversation's task, running or finished, never appears in this one.
      selectVisibleBrowserTask({
        tasks: Object.values(browserTasks),
        activeBrowserTabId,
        activeConversationBrowserTask,
        activeConversationId,
        conversation: activeConversation,
        downloadsById: browserDownloads,
        dismissedTaskIds: dismissedBrowserTaskIds,
      }),
    [
      activeBrowserTabId,
      activeConversation,
      activeConversationBrowserTask,
      activeConversationId,
      browserDownloads,
      browserTasks,
      dismissedBrowserTaskIds,
    ],
  )
  const activeBrowserTaskLogs = activeBrowserTask
    ? (browserActionLogs[activeBrowserTask.id] ?? []).slice(-5)
    : []
  const activeBrowserTaskDownloads = activeBrowserTask
    ? selectDisplayedBrowserTaskDownloads(activeBrowserTask, browserDownloads, 3)
    : []
  const runBrowserDownloadAction = useCallback(
    (downloadId: string, actionId: BrowserDownloadActionId, label: string): void => {
      void invokeBrowserDownloadAction(downloadId, actionId).catch((error: unknown) => {
        showToast(
          `${label}失败: ${error instanceof Error ? error.message : String(error)}`,
          'error',
        )
      })
    },
    [showToast],
  )
  const runBrowserTaskAction = useCallback(
    (taskId: string, actionId: BrowserTaskCardActionId): void => {
      switch (actionId) {
        case 'pause':
          void window.cclinkStudio.browser.pauseTask(taskId)
          return
        case 'resume':
          void window.cclinkStudio.browser.resumeTask(taskId)
          return
        case 'cancel':
          void window.cclinkStudio.browser.cancelTask(taskId)
          return
      }
    },
    [],
  )
  const lastMessage = messages.at(-1)
  const browserFailure =
    backendState === 'error' && lastMessage?.browserFailureRunId ? lastMessage : null
  const inlineFailure =
    browserFailure &&
    browserFailure.browserFailureRunId === activeBrowserTask?.correlation?.agentRunId
      ? browserFailure
      : null
  const downloading = activeBrowserTask && hasInFlightDownload(activeBrowserTask, browserDownloads)
  const downloadFailed = activeBrowserTask?.downloadIds.some(
    (id) => browserDownloads[id]?.status === 'failed',
  )
  const inCenter = useUIStore((s) => s.agentPanelMode === 'center')
  const inHub = useAppPageStore((s) => s.page !== 'workbench')
  const backgroundTask =
    activeBrowserTask &&
    (inCenter || inHub || activeBrowserTask.tabId !== activeBrowserTabId) &&
    tabs.some((tab) => tab.type === 'browser' && tab.id === activeBrowserTask.tabId)
  const browserActivities: AgentPanelActivityModel[] = activeBrowserTask
    ? [
        {
          id: `browser-task:${activeBrowserTask.id}`,
          title: activeBrowserTask.correlation?.affairId ? activeBrowserTask.goal : '浏览器',
          status: downloading
            ? '下载中'
            : downloadFailed
              ? '下载失败'
              : backgroundTask && activeBrowserTask.status === 'running'
                ? '后台操作'
                : browserTaskStatusMeta(activeBrowserTask.status).label,
          tone:
            activeBrowserTask.status === 'failed' || downloadFailed
              ? 'error'
              : activeBrowserTask.status === 'paused' ||
                  activeBrowserTask.failureReason === 'tab_closed'
                ? 'warning'
                : activeBrowserTask.status === 'completed' && !downloading
                  ? 'success'
                  : 'info',
          detail:
            inlineFailure?.rawText ??
            activeBrowserTask.takeoverReason ??
            activeBrowserTask.errorMessage,
          onDismiss: canDismissBrowserTask(activeBrowserTask, browserDownloads)
            ? () => dismissBrowserTask(activeBrowserTask.id)
            : undefined,
          rows: [
            ...activeBrowserTaskLogs.map((log) => ({
              id: `log:${log.id}`,
              label: log.action,
              detail: browserActionStatusLabel(log),
              meta: formatBrowserTaskDuration(log.startedAt, log.endedAt),
            })),
            ...activeBrowserTaskDownloads.map((download) => ({
              id: `download:${download.id}`,
              label: download.suggestedFilename,
              detail: downloadStatusLabel(download),
              actions: getBrowserDownloadActions(download).map((action) => ({
                ...action,
                onInvoke: () => runBrowserDownloadAction(download.id, action.id, action.label),
              })),
            })),
          ],
          actions: [
            ...(backgroundTask
              ? [
                  {
                    id: 'view-page',
                    label: activeBrowserTask.takeoverReason ? '去处理' : '查看网页',
                    onInvoke: () => {
                      const tabId = activeBrowserTask.tabId
                      if (
                        !isDetachedFromMain(useWorkbenchWindowStore.getState().placements[tabId])
                      ) {
                        useAppPageStore.getState().showWorkbench()
                        if (inCenter) useUIStore.getState().setAgentPanelMode('right')
                      }
                      void activateOrFocusTab(tabId)
                    },
                  },
                ]
              : []),
            ...getBrowserTaskCardActions(activeBrowserTask)
              .filter(
                (action) =>
                  !(backgroundTask && activeBrowserTask.takeoverReason && action.id === 'resume'),
              )
              .map((action) => ({
                ...action,
                onInvoke: () => runBrowserTaskAction(activeBrowserTask.id, action.id),
              })),
            ...(inlineFailure &&
            activeBrowserTask.failureReason === 'tab_closed' &&
            !activeBrowserTask.correlation?.affairId &&
            !activeBrowserTask.correlation?.accountId &&
            !reading
              ? [
                  {
                    id: 'retry',
                    label: '重试',
                    disabled: loading || !!input || !!activeConversation?.pendingImages?.length,
                    onInvoke: async () => {
                      const result = await runController.send(
                        '请重新打开刚才关闭的网页，核实当前状态后继续上次任务，不要重复提交已执行的操作。',
                      )
                      if (result.status === 'failed') showToast(result.error, 'error')
                    },
                  },
                ]
              : []),
          ],
        },
      ]
    : []
  const workspaceName = useMemo(() => workspaceRefLabel(activeWorkspaceRef), [activeWorkspaceRef])
  const canChangeRuntime = canChangeConversationRuntime(activeConversation)
  const mountedResources = activeConversation?.mountedResources ?? []
  const pendingImages = activeConversation?.pendingImages ?? []
  const mountedSkills = activeConversation?.mountedSkills ?? []
  const activeRoleRef = activeConversation?.configuration.roleRef
  const activeRole = roles.find(
    (role) => role.roleId === activeRoleRef?.roleId && role.version === activeRoleRef.version,
  )
  const imageUnavailableReason =
    activeConversation?.runtimeBinding?.kind === 'acp'
      ? '当前 ACP 运行时暂不支持图片，请新建 Claude Code 或 Codex 会话'
      : undefined
  const imageImport = useImageImport(
    `local:${activeConversationId}`,
    pendingImages,
    () => useAgentStore.getState().conversations[activeConversationId]?.pendingImages ?? [],
    (images) => {
      if (useAgentStore.getState().conversations[activeConversationId])
        addPendingImages(images, activeConversationId)
    },
    imageUnavailableReason,
  )
  const handleAddImages = (files: File[]): void => {
    if (imageUnavailableReason) showToast(imageUnavailableReason, 'error')
    else imageImport.add(files)
  }
  const handleRemovePendingImage = useCallback(
    (imageId: string) => removePendingImage(imageId, activeConversationId),
    [activeConversationId, removePendingImage],
  )
  const savedQueries = useMemo(
    () => Object.values(savedQueriesBySourceId).flat(),
    [savedQueriesBySourceId],
  )
  const resourceCandidates = useMemo(
    () =>
      buildResourceCandidates({
        activeWorkspaceRef,
        tabs,
        editorFiles,
        selectedPath,
        dataSources,
        savedQueries,
        query: resourceQuery ?? '',
      }),
    [activeWorkspaceRef, dataSources, editorFiles, resourceQuery, savedQueries, selectedPath, tabs],
  )
  const activeRuntimeKind = (activeConversation?.runtimeBinding ?? DEFAULT_AGENT_RUNTIME_BINDING)
    .kind
  const nativeCommands = useAgentNativeCommands(
    activeConversationId,
    activeRuntimeKind,
    skillQuery !== null && slashAtStart,
  )
  const skillCandidates = useMemo(
    () =>
      buildSlashCandidates({
        studioCommands: STUDIO_AGENT_COMMANDS,
        nativeCommands,
        skills: availableSkills,
        query: skillQuery ?? '',
        includeCommands: slashAtStart,
      }),
    [availableSkills, nativeCommands, skillQuery, slashAtStart],
  )
  const compactableRuntime = supportsManualCompaction(activeConversation?.runtimeBinding)
  const canCompactConversation = compactableRuntime && Boolean(sessionId) && !loading

  const runStudioCommand = useCallback(
    (id: StudioAgentCommandId, args: string): void => {
      switch (id) {
        case 'new': {
          createConversation({
            runtime: createConversationRuntimeForWorkspace(activeWorkspaceRef),
            ...(activeConversation?.runtimeBinding
              ? { runtimeBinding: activeConversation.runtimeBinding }
              : {}),
          })
          requestAnimationFrame(() => inputRef.current?.focus())
          return
        }
        case 'compact':
          if (!canCompactConversation) {
            showToast(
              !compactableRuntime
                ? '当前运行环境暂不支持压缩上下文'
                : loading
                  ? 'Agent 正在响应中，暂时不能压缩上下文'
                  : '当前对话还没有可压缩的上下文',
              'error',
            )
            return
          }
          void handleCompactContext(args)
          return
        case 'model':
        case 'runtime':
          setToolbarMenuRequest({ menu: 'runtime', nonce: Date.now() })
          return
        case 'permission':
          setToolbarMenuRequest({ menu: 'permission', nonce: Date.now() })
          return
        case 'diagnostics':
          void handleCopyDiagnostics()
          return
      }
    },
    [
      activeConversation?.runtimeBinding,
      activeWorkspaceRef,
      canCompactConversation,
      createConversation,
      handleCompactContext,
      handleCopyDiagnostics,
      loading,
      showToast,
    ],
  )

  const handleSlashPick = useCallback(
    (candidate: AgentSlashCandidate) => {
      if (candidate.kind === 'skill') {
        handleMountSkill(candidate.skill)
        return
      }
      setPicker(null)
      setMentionSelectedIndex(0)
      const rest = stripTrailingMentionToken(input).trim()
      const studio =
        candidate.command.source === 'studio' ? findStudioCommand(candidate.command.name) : null
      if (studio && !studio.argumentHint) {
        setInput(rest, activeConversationId)
        runStudioCommand(studio.id, '')
        return
      }
      // 带参数的命令只补全命令名，由用户补参数后回车。
      setInput(`/${candidate.command.name} ${rest}`.trimEnd() + ' ', activeConversationId)
      requestAnimationFrame(() => inputRef.current?.focus())
    },
    [activeConversationId, handleMountSkill, input, runStudioCommand, setInput],
  )

  const handleSubmit = useCallback(async () => {
    const parsed = parseLeadingSlashCommand(input)
    const studio = parsed ? resolveStudioCommand(parsed.name) : null
    if (parsed && studio) {
      setPicker(null)
      setInput('', activeConversationId)
      runStudioCommand(studio.id, parsed.args)
      return
    }
    await handleSend()
  }, [activeConversationId, handleSend, input, runStudioCommand, setInput])
  const activeMentionKind = picker?.kind
  const activeMentionCount =
    activeMentionKind === 'resource'
      ? resourceCandidates.length
      : activeMentionKind === 'skill'
        ? skillCandidates.length
        : 0
  const handlePickSelectedMention = useCallback((): boolean => {
    if (activeMentionKind === 'resource') {
      const candidate = resourceCandidates[mentionSelectedIndex]
      if (!candidate) return false
      handleMountResource(candidate)
      return true
    }
    if (activeMentionKind === 'skill') {
      const candidate = skillCandidates[mentionSelectedIndex]
      if (!candidate) return false
      handleSlashPick(candidate)
      return true
    }
    return false
  }, [
    activeMentionKind,
    handleMountResource,
    handleSlashPick,
    mentionSelectedIndex,
    resourceCandidates,
    skillCandidates,
  ])

  useEffect(() => {
    if (activeMentionCount === 0) {
      setMentionSelectedIndex(0)
      return
    }
    setMentionSelectedIndex((index) => Math.min(index, activeMentionCount - 1))
  }, [activeMentionCount])

  // 候选菜单和历史导航先于通用 Composer 的 Enter 提交策略。
  const handleKeyDownBeforeSubmit = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (activeMentionKind && activeMentionCount > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault()
          setMentionSelectedIndex((index) => (index + 1) % activeMentionCount)
          return true
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault()
          setMentionSelectedIndex((index) => (index - 1 + activeMentionCount) % activeMentionCount)
          return true
        }
        if (isAgentComposerCandidateSelectionKey(e)) {
          e.preventDefault()
          handlePickSelectedMention()
          return true
        }
      }

      if (activeMentionKind && e.key === 'Escape') {
        e.preventDefault()
        setPicker(null)
        setMentionSelectedIndex(0)
        return true
      }

      return handleComposerHistoryKeyDown(e)
    },
    [
      activeMentionCount,
      activeMentionKind,
      handleComposerHistoryKeyDown,
      handlePickSelectedMention,
    ],
  )
  const isStartConversation =
    messages.every((msg) => msg.id === 'welcome') &&
    pendingConfirmations.length === 0 &&
    !loading &&
    lastCost === null

  useEffect(() => {
    if (rolesError) showToast(`角色列表加载失败: ${rolesError}`, 'error')
  }, [rolesError, showToast])

  useEffect(() => {
    if (skillsError) showToast(`Skill 列表加载失败: ${skillsError}`, 'error')
  }, [showToast, skillsError])

  const labelRole = (roleId: string, version: number): string =>
    roles.find((role) => role.roleId === roleId && role.version === version)?.label ??
    `${roleId}@${version}`
  const timeline: AgentPanelTimelineItem[] = isStartConversation
    ? []
    : buildAgentConversationTimeline(
        messages.filter(
          (message) =>
            message !== inlineFailure && (variant !== 'side' || message.id !== 'welcome'),
        ),
        activeConversation?.configurationEvents ?? [],
      ).map((item) =>
        item.kind === 'message'
          ? {
              kind: 'message' as const,
              id: item.value.id,
              message: item.value,
              conversationId: activeConversationId,
              workspaceKey: activeConversation?.runtime.workspaceRef
                ? workspaceRefKey(activeConversation.runtime.workspaceRef)
                : null,
            }
          : {
              kind: 'status' as const,
              timestamp: item.timestamp,
              id: item.value.id,
              label: `角色已从「${labelRole(
                item.value.fromRoleRef.roleId,
                item.value.fromRoleRef.version,
              )}」切换为「${labelRole(
                item.value.toRoleRef.roleId,
                item.value.toRoleRef.version,
              )}」`,
              detail: `配置 #${item.value.configurationRevision}`,
            },
      )

  const permissionModels: AgentPanelPermissionModel[] = pendingConfirmations.map((request) => ({
    id: request.id,
    title: 'Agent 请求执行操作',
    rows: [
      { label: '操作', value: request.toolName },
      ...request.summary,
      { label: '风险', value: riskLabel[request.riskLevel] },
      ...(request.guard ? [{ label: '原因', value: request.guard }] : []),
    ],
    actions: [
      {
        id: 'approve',
        label: '允许',
        tone: 'approve' as const,
        onInvoke: () => void handleConfirmApprove(request.id, false),
      },
      ...(request.allowAlways !== false
        ? [
            {
              id: 'always',
              label: '始终允许',
              tone: 'always' as const,
              onInvoke: () => void handleConfirmApprove(request.id, true),
            },
          ]
        : []),
      {
        id: 'reject',
        label: '拒绝',
        tone: 'reject' as const,
        onInvoke: () => void handleConfirmReject(request.id),
      },
    ],
  }))

  const activeTab = tabs.find((tab) => tab.id === activeTabId)
  const contextChips = buildActiveContextChips({
    activeWorkspaceRef,
    scope,
    activeTab,
    tabs,
    editorFiles,
  })
  const canSubmit =
    !(reading && (loading || contextCompacting || !reading.materials)) &&
    (Boolean(input.trim()) || pendingImages.length > 0) &&
    Boolean(activeRole) &&
    !imageImport.blocked &&
    !(pendingImages.length && imageUnavailableReason)

  return (
    <AgentPanelView
      model={{
        runtime: 'local',
        variant,
        timelineKey: `local:${workspaceRefKey(activeWorkspaceRef)}:${activeConversationId}`,
        header: {
          editTitle: {
            id: activeConversationId,
            annotation: conversations[activeConversationId]?.annotation,
            save: (title, note) =>
              useAgentStore.getState().renameConversation(activeConversationId, title, note),
          },
          title: conversations[activeConversationId]?.title ?? 'Agent',
          runtimeLabel: `本地 · ${activeRole?.label ?? activeRoleRef?.roleId ?? '角色加载中'}`,
          status: localAgentStatus(
            backendState,
            activeConversation?.lastRunTerminalReason,
            contextCompaction.status === 'failed',
          ),
          diagnostics: {
            state: 'enabled',
            label: '复制完整诊断日志',
            onInvoke: () => void handleCopyDiagnostics(),
          },
        },
        contextChips: contextChips.filter((chip) => chip.kind !== 'workspace'),
        notices: [
          ...(contextCompaction.status === 'failed'
            ? [
                {
                  id: 'context-compaction-failed',
                  tone: 'error' as const,
                  title: '上下文压缩失败',
                  detail: `${agentFailurePresentation(contextCompaction.errorCode ?? 'context_compaction_failed').detail} 旧会话和消息已保留。可新建对话，补充简短背景后继续；历史和附件不会自动带入。`,
                  diagnostic: contextCompaction.error ?? undefined,
                  actions: [
                    {
                      id: 'new-conversation-after-compaction',
                      label: '保留旧会话，新建对话继续',
                      disabled: loading || Boolean(activeConversation?.activeRunId),
                      onInvoke: () => {
                        const id = createCompactionRecoveryConversation(
                          activeConversationId,
                          activeWorkspaceRef,
                        )
                        if (id) requestAnimationFrame(() => inputRef.current?.focus())
                      },
                    },
                  ],
                },
              ]
            : []),
          ...(!activeRole
            ? [
                {
                  id: 'role-unavailable',
                  tone: 'error' as const,
                  title: '当前角色不可用',
                  detail: '请选择可用角色后再发送消息。',
                },
              ]
            : []),
          ...(backendState === 'error' && !browserFailure && contextCompaction.status !== 'failed'
            ? [
                {
                  id: 'backend-error',
                  tone: 'error' as const,
                  title: '本地 Agent 运行失败',
                  detail: '可复制诊断日志检查本地 Runtime。',
                  actions: [
                    {
                      id: 'copy-diagnostics',
                      label: '复制诊断日志',
                      onInvoke: handleCopyDiagnostics,
                    },
                  ],
                },
              ]
            : []),
        ],
        activities: browserActivities,
        permissions: [...permissionModels, ...terminalConfirmationModels],
        timeline,
        empty: {
          title: isStartConversation ? `我们应该在 ${workspaceName} 中构建什么？` : '开始工作',
          description: 'Agent 会以当前工作空间和上下文栏中的目标作为操作边界。',
          suggestions: ['打开网页并整理资料', '新建 Markdown 草稿', '继续当前工作空间任务'],
        },
        costLabel: lastCost === null ? null : `费用 $${lastCost.toFixed(4)}`,
        composer: {
          commandTarget: {
            conversationId: activeConversationId,
            runId: activeConversation.activeRunId ?? null,
            workspaceKey: workspaceRefKey(
              activeConversation.runtime.workspaceRef ?? activeWorkspaceRef,
            ),
          },
          allowQueueWhileRunning: true,
          hint:
            loading && activeConversation.supplementViaRestart && steerKey
              ? steerKey + ' 停止本轮后继续，原队列暂停'
              : undefined,
          followUps: Object.entries(AGENT_FOLLOW_UP).map(([action, definition]) => {
            const reason = followUpUnavailableReason(
              activeConversation,
              action as keyof typeof AGENT_FOLLOW_UP,
            )
            return {
              ...definition,
              description:
                action === 'supplement' && !activeConversation.supplementViaRestart
                  ? '补充当前任务，已有队列保持不变'
                  : '确认停止后执行这条，原队列暂停',
              capability: reason
                ? { state: 'disabled' as const, reason }
                : { state: 'enabled' as const },
              onExecute: async () => {
                const result = await useCommandStore.getState().executeCommand(definition.id, {
                  source: 'toolbar',
                  target: {
                    kind: 'thread',
                    conversationId: activeConversationId,
                    activeRunId: activeConversation.activeRunId,
                    workspaceKey: workspaceRefKey(
                      activeConversation.runtime.workspaceRef ?? activeWorkspaceRef,
                    ),
                  },
                })
                if (!result.ok) showToast(result.message ?? '操作未执行，请检查当前任务', 'error')
              },
            }
          }),
          submitLabel: reading
            ? '发送'
            : loading ||
                contextCompacting ||
                activeConversation.queuedMessages?.length ||
                activeConversation.messageQueuePauseReason
              ? '加入队列'
              : '发送',
          queue: localMessageQueueModel(activeConversation, inputRef),
          textareaRef: inputRef,
          value: input,
          onChange: handleInputChange,
          onSubmit: handleSubmit,
          onStop: handleAbort,
          canSubmit,
          submitting: loading || contextCompacting,
          stopLabel: activeConversation.runStatus === 'cancelling' ? '正在停止' : '停止',
          stopCapability:
            activeConversation.runStatus === 'cancelling'
              ? { state: 'disabled', reason: '正在等待 Runtime 确认停止' }
              : loading
                ? { state: 'enabled' }
                : contextCompacting
                  ? { state: 'hidden', reason: '上下文压缩期间不能停止 Agent' }
                  : { state: 'hidden' },
          placeholder: reading
            ? loading
              ? '本轮结束后可继续提问'
              : '根据所选资料提问，仅发送文字…'
            : loading || contextCompacting
              ? [
                  'Enter 加入队列',
                  activeConversation.supplementSupported && steerKey && steerKey + ' 改变方向',
                  'Shift+Enter 换行',
                ]
                  .filter(Boolean)
                  .join(' · ')
              : variant === 'side'
                ? '继续提问，或用 @ 引用资源…'
                : '输入消息，@ 挂资源，/ 挂技能；Shift+Enter 换行',
          onKeyDownBeforeSubmit: handleKeyDownBeforeSubmit,
          onPaste: (event) => {
            const files = Array.from(event.clipboardData.files).filter((file) =>
              file.type.startsWith('image/'),
            )
            if (files.length === 0) return
            event.preventDefault()
            void handleAddImages(files)
          },
          onDragOver: (event) => {
            if (Array.from(event.dataTransfer.items).some((item) => item.kind === 'file')) {
              event.preventDefault()
            }
          },
          onDrop: (event) => {
            const files = Array.from(event.dataTransfer.files).filter((file) =>
              file.type.startsWith('image/'),
            )
            if (files.length === 0) return
            event.preventDefault()
            void handleAddImages(files)
          },
          enhancements: {
            resourceCandidates: {
              open: resourceQuery !== null,
              items: resourceCandidates,
              selectedIndex: mentionSelectedIndex,
              onActiveIndexChange: setMentionSelectedIndex,
              onPick: handleMountResource,
              onRequestClose: () =>
                setPicker((current) => (current?.kind === 'resource' ? null : current)),
            },
            skillCandidates: {
              open: skillQuery !== null,
              items: skillCandidates,
              selectedIndex: mentionSelectedIndex,
              onActiveIndexChange: setMentionSelectedIndex,
              onPick: handleSlashPick,
              onRequestClose: () =>
                setPicker((current) => (current?.kind === 'skill' ? null : current)),
            },
            mountedResources: {
              items: mountedResources,
              onRemove: handleRemoveMountedResource,
              onOpen: openMountedResource,
            },
            mountedSkills: {
              items: mountedSkills,
              availableSkills,
              onRemove: handleRemoveMountedSkill,
            },
            images: {
              items: pendingImages,
              onRemove: handleRemovePendingImage,
              onApprove: (image) => addPendingImages([image], activeConversationId),
              preparation: imageImport,
            },
          },
          actionBar: {
            kind: 'local',
            toolbar: {
              compact: variant === 'side',
              roleRef: activeRoleRef,
              roles,
              onRoleChange: (role) => void handleRoleChange(role),
              permissionMode,
              machineAccess,
              settings,
              runtimeBinding: activeConversation.runtimeBinding ?? DEFAULT_AGENT_RUNTIME_BINDING,
              conversationId: activeConversationId,
              canChangeRuntime,
              onRuntimeChange: (binding) => setRuntimeBinding(binding, activeConversationId),
              loading: loading || contextCompacting,
              contextUsage,
              contextCompaction,
              canCompact: canCompactConversation,
              onCompactContext: handleCompactContext,
              onPermissionModeChange: handlePermissionModeChange,
              onOpenResourceMenu: () => {
                setPicker(RESOURCE_BUTTON_PICKER)
                setMentionSelectedIndex(0)
              },
              onOpenSkillMenu: () => {
                setPicker({ kind: 'skill', query: '', includeCommands: slashAtStart })
                setMentionSelectedIndex(0)
              },
              onAddImages: (files) => void handleAddImages(files),
              onOpenSettings: handleOpenAgentSettings,
              menuRequest: toolbarMenuRequest,
            },
          },
        },
      }}
    />
  )
}
async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text)
    return
  }
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', 'true')
  textarea.style.position = 'fixed'
  textarea.style.left = '-9999px'
  document.body.appendChild(textarea)
  textarea.select()
  const ok = document.execCommand('copy')
  document.body.removeChild(textarea)
  if (!ok) throw new Error('clipboard unavailable')
}

function browserTaskStatusMeta(status: BrowserTaskRun['status']): { label: string; color: string } {
  switch (status) {
    case 'running':
      return { label: '运行中', color: '#3b82f6' }
    case 'paused':
      return { label: '已暂停', color: '#eab308' }
    case 'completed':
      return { label: '已完成', color: '#22c55e' }
    case 'failed':
      return { label: '失败', color: '#ef4444' }
    case 'cancelled':
      return { label: '已终止', color: '#9ca3af' }
  }
}

function browserActionStatusLabel(log: BrowserActionLog): string {
  switch (log.status) {
    case 'started':
      return '进行中'
    case 'succeeded':
      return '完成'
    case 'failed':
      return '失败'
    case 'skipped':
      return '跳过'
  }
}

function formatBrowserTaskDuration(startedAt: number, endedAt?: number): string {
  const duration = Math.max(0, (endedAt ?? Date.now()) - startedAt)
  if (duration < 1_000) return `${duration}ms`
  return `${(duration / 1_000).toFixed(duration < 10_000 ? 1 : 0)}s`
}
