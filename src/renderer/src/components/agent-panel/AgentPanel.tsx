import { publishingTabConversation } from '../../features/article-publishing/article-publishing-tab'
import { publishingConversationId as affairConversationId } from '@shared/article-publishing/submission'
import { observeConversationBrowserTasks } from '../../features/agent-conversations/browser-task-subscription'
import { studioToolPermissions } from './studio-tool-permissions'
import { useBoardActivity } from '../../features/eda/board-activity'
import { belongsToWorkspace } from '../../stores/tab-store'
import {
  createProjectConversation,
  ensureProjectConversation,
} from '../../features/agent-conversations/project-conversations'
import { commandNotice } from './command-notice'
import { ProjectConversation } from './project-conversation'
import { DelegationRestartNotice } from '../../features/agent-conversations/delegation-restart-notice'
import { LocalSessionRelations } from '../../features/agent-conversations/local-session-sidebar'
import { describeManagedRuntime } from '../../features/agent-composer/managed-runtime-options'
import { openConversationInWorkbench } from '../../features/agent-conversations/conversation-workbench'
import { localMessageQueueModel } from '../../features/agent-conversations/local-message-queue-model'
import { useMachineAccess } from '../../features/agent-composer/use-machine-access'
import {
  JournalEditContext,
  ReadingContext,
} from '../../features/agent-conversations/reading-context'
import { useContext, useEffect, useRef, useCallback, useState, useMemo } from 'react'
import {
  canChangeConversationRuntime,
  conversationQueueContextKey,
  unseenCompletionAt,
} from '../../features/agent-conversations/conversation-state'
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
import { MAX_AGENT_MESSAGE_LENGTH } from '@shared/agent-protocol'
import { useProductComposerHints } from '../../features/app-development/product-workspace'
import { parsePastedText } from '../../features/agent-conversations/pasted-text'
import { useEditorFileStatus } from '../../features/agent-conversations/use-editor-file-status'
import { isOwnerConversationId } from '../../../../shared/owner/profile'
import { useAppPageStore } from '../../stores/app-page-store'
import { isDetachedFromMain, useWorkbenchWindowStore } from '../../stores/workbench-window-store'
import { activateOrFocusTab, revealTabFromConversation } from '../../utils/activate-or-focus-tab'
import { findClosedTabBatch } from '../../features/tab-recovery/recently-closed-model'
import { useRecentlyClosedStore } from '../../features/tab-recovery/recently-closed-store'
import { canRestoreBatch, restoreClosedTab } from '../../features/tab-recovery/tab-recovery'
import { workspaceRefKey } from '../../../../shared/workspace-ref'
import {
  localSuggestionSource,
  resolveAgentMessageText,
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
  createConversationRuntimeForWorkspace,
  type AgentResourceCandidate,
  type AgentSkillCandidate,
} from '../../features/agent-conversations/view-model'
import { useClaudeComponentStatusStore } from '../../stores/claude-component-status-store'
import { useStudioPermission } from '../../features/agent-composer/use-studio-permission'
import { saveLocalModelDefault } from '../../features/agent-composer/runtime-model-store'
import { buildLocalModelControl } from '../../features/agent-composer/agent-model-picker'
import { useRuntimeQuotaStore } from '../../features/runtime-quota/runtime-quota-store'
import { localModelRuntimeKeyOf, type LocalModelRuntimeKey } from '@shared/agent-model'
import type { BrowserActionLog, BrowserTaskRun } from '@shared/ipc/browser'
import type { AgentCapabilityStatus } from '@shared/agent-protocol'
import type { AgentRoleSummary, AgentSkillRef } from '@shared/agent-role'
import {
  DEFAULT_AGENT_RUNTIME_BINDING,
  supportsAgentImages,
  supportsContextUsageReporting,
  supportsManualCompaction,
} from '@shared/agent-runtime'
import { handoffKindOf, ordinaryAgentChat } from '@shared/agent-handoff'
import { followUpUnavailableReason } from '../../features/agent-conversations/follow-up-actions'
import { isAgentConfirmationVisible } from '../../utils/workspace-resource-visibility'
import {
  buildAgentDiagnosticMarkdown,
  selectDiagnosticBrowserTask,
} from '../../features/diagnostics/agent-diagnostic-report'
import { useConversationDiagnostics } from './use-conversation-diagnostics'
import { recordConversationNavigation } from '../../features/diagnostics/conversation-context-diagnostics'
import { APP_VERSION } from '../../app-metadata'
import { useToastStore } from '../common/Toast'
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
import { type AgentPanelActivityModel, type AgentPanelTimelineItem } from './agent-panel-view'
import { localAgentStatus } from './local-agent-status'
import { RemoteAgentController } from '../../features/cclink-remote/remote-agent-controller'
import { CodexHostAgentPanel } from '../../features/codexhost-workspace/CodexHostAgentPanel'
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

import {
  type CandidatePicker,
  candidatePickerFromInput,
  resourceCompletionDraft,
  RESOURCE_BUTTON_PICKER,
} from '../../features/agent-conversations/candidate-picker'
export {
  candidatePickerFromInput,
  resourceCompletionDraft,
  RESOURCE_BUTTON_PICKER,
} from '../../features/agent-conversations/candidate-picker'
import { mountTerminal } from '../../features/agent-conversations/mount-terminal'
interface AgentPanelProps {
  variant?: 'center' | 'side'
}

export function AgentPanel({ variant = 'side' }: AgentPanelProps): React.ReactElement {
  const activeWorkspaceRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const workspaceGeneration = useWorkspaceStore((state) => state.generation)
  const reading = useContext(ReadingContext)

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

  if (reading)
    return <LocalAgentPanelController variant={variant} pinnedId={reading.conversationId} />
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

export function LocalAgentPanelController({
  variant = 'side',
  pinnedId,
}: AgentPanelProps & { pinnedId?: string }): React.ReactElement {
  const activeConversationId = useAgentStore((s) => pinnedId ?? s.activeConversationId)
  const activeConversation = useAgentStore((s) => s.conversations[activeConversationId])
  const completedAt = unseenCompletionAt(activeConversation)
  const markViewed = useCallback(() => {
    if (completedAt)
      useAgentStore.getState().markCompletionViewed(activeConversationId, completedAt)
  }, [activeConversationId, completedAt])
  const {
    messages,
    input,
    loading,
    backendState,
    sessionId,
    lastCost,
    contextUsage,
    contextCompaction,
    scope,
  } = activeConversation
  const allPendingConfirmations = useAgentStore((s) => s.pendingConfirmations)
  const quotaBoard = useRuntimeQuotaStore((s) => s.board)
  const permission = useStudioPermission()
  const { permissionMode } = permission
  const setInput = useAgentStore((s) => s.setInput)
  const setContextUsage = useAgentStore((s) => s.setContextUsage)
  const addMountedResource = useAgentStore((s) => s.addMountedResource)
  const removeMountedResource = useAgentStore((s) => s.removeMountedResource)
  const addPendingImages = useAgentStore((s) => s.addPendingImages)
  const removePendingImage = useAgentStore((s) => s.removePendingImage)
  const addMountedSkill = useAgentStore((s) => s.addMountedSkill)
  const removeMountedSkill = useAgentStore((s) => s.removeMountedSkill)
  const createConversation = useAgentStore((s) => s.createConversation)
  const switchConversation = useAgentStore((s) => s.switchConversation)
  const restoreArchivedConversation = useAgentStore((s) => s.restoreArchivedConversation)
  const setRuntimeBinding = useAgentStore((s) => s.setRuntimeBinding)
  const setConversationModel = useAgentStore((s) => s.setConversationModel)
  const tabs = useTabStore((s) => s.tabs)
  const reading = useContext(ReadingContext)
  const journalEdit = useContext(JournalEditContext)
  const selectedTabId = useTabStore((s) => s.activeTabId)
  const activeTabId =
    reading ||
    pinnedId ||
    tabs.some(
      (tab) => tab.id === selectedTabId && (tab.localExternal || tab.type === 'folder-browser'),
    )
      ? null
      : selectedTabId
  const openTab = useTabStore((s) => s.openTab)
  const settings = useSettingsStore((s) => s.settings)
  const loadSettings = useSettingsStore((s) => s.loadSettings)
  const editorFiles = useEditorFileStatus()
  const selectedPath = useFsStore((s) => s.selectedPath)
  const visibleWorkspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const activeWorkspaceRef = pinnedId
    ? (activeConversation.runtime.workspaceRef ?? visibleWorkspace)
    : visibleWorkspace
  const browserTasks = useBrowserTaskStore((s) => s.tasks)
  const browserActionLogs = useBrowserTaskStore((s) => s.actionLogs)
  const browserDownloads = useBrowserDownloadStore((s) => s.downloads)
  const dataSources = useDataSourceStore((s) => s.sources)
  const savedQueriesBySourceId = useDataSourceStore((s) => s.savedQueriesBySourceId)
  const loadDataSources = useDataSourceStore((s) => s.loadSources)
  const loadSavedQueries = useDataSourceStore((s) => s.loadSavedQueries)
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
  useEffect(() => {
    setPicker(null)
    setMentionSelectedIndex(0)
    setToolbarMenuRequest(null)
  }, [activeConversationId])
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
    if (!reading) return observeConversationBrowserTasks()
  }, [reading])

  const activeBrowserTab = useMemo(
    () => tabs.find((tab) => tab.id === activeTabId && tab.type === 'browser') ?? null,
    [activeTabId, tabs],
  )
  const activeBrowserTabId = activeBrowserTab?.id ?? null
  const publishingTab = tabs.find(
    (tab) =>
      tab.id === activeTabId &&
      tab.type === 'article-publishing' &&
      workspaceRefKey(tab.workspaceRef ?? activeWorkspaceRef) ===
        workspaceRefKey(activeWorkspaceRef),
  )
  const publication = publishingTab?.articlePublishing
  const projectSubmission = !!publication?.submission || publication?.fromPromotion
  const activePublishingAffairId = publication?.affairId
  const publishingConversationId = publication ? publishingTabConversation(publication) : null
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
              conversationId: attempt.conversationId ?? affairConversationId(affair),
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
    // Clearing state in the lookup effect only takes effect on the next render.
    // Do not focus the previous Tab's conversation while this Tab's lookup is pending.
    const currentPublishingBinding =
      persistedPublishingBinding?.tabId === activeBrowserTabId ? persistedPublishingBinding : null
    const conversationId =
      taskConversationId ??
      currentPublishingBinding?.conversationId ??
      (projectSubmission ? null : publishingConversationId)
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
    const conversation = useAgentStore.getState().conversations[conversationId]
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
    publishingConversationId,
    publishingTab,
    projectSubmission,
    activeBrowserTabId,
    activeConversationId,
    activeTabConversationTask,
    activeWorkspaceRef,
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

  const subjectHints = useProductComposerHints(activeConversationId)
  const handleSend = useCallback(async () => {
    setPicker(null)
    if (reading && (!reading.materials || reading.conversationId !== activeConversationId)) {
      showToast('请先选择可用的资料会话。', 'error')
      return
    }
    const result = await runController.send(input, reading ?? journalEdit ?? undefined)
    if (reading && result.status === 'ignored' && result.reason !== 'empty')
      showToast('当前会话忙或不可用，请在本轮结束后重试。', 'info')
    if (result.status === 'failed') showToast(result.error, 'error')
  }, [input, runController, showToast, reading, journalEdit, activeConversationId])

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
      if (!reading) updateMentionQueryFromInput(text)
    },
    [activeConversationId, reading, setInput, updateMentionQueryFromInput],
  )
  const handleMountResource = useCallback(
    (resource: AgentResourceCandidate) => {
      if (resource.kind === 'terminal') {
        void mountTerminal(resource, activeConversationId).then((item) => {
          if (item) addMountedResource(item, activeConversationId)
        })
      } else addMountedResource(toMountedResource(resource), activeConversationId)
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

  const machineAccess = useMachineAccess(
    activeConversationId,
    activeWorkspaceRef,
    !reading &&
      ['codex', 'claude-local', 'claude-code', 'agy'].includes(
        handoffKindOf(activeConversation?.runtimeBinding ?? DEFAULT_AGENT_RUNTIME_BINDING) ?? '',
      ) &&
      scope.kind === 'all' &&
      !activeTabConversationTask,
  )
  const settingsLoading = useSettingsStore((s) => s.loading)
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

  const handleOpenComponentsSettings = useCallback(() => {
    openTab({ type: 'settings', title: '组件管理', icon: '🧩', settingsSection: 'components' })
  }, [openTab])

  const claudeSdkStatus = useClaudeComponentStatusStore((s) => s.claudeSdk)
  const managedClaudeStatus = useClaudeComponentStatusStore((s) => s.managedClaude)
  const claudeSdkBusy = useClaudeComponentStatusStore((s) => s.sdkBusy)
  const claudeRuntimeBusy = useClaudeComponentStatusStore((s) => s.runtimeBusy)
  const refreshClaudeComponents = useClaudeComponentStatusStore((s) => s.refresh)
  const installClaudeSdk = useClaudeComponentStatusStore((s) => s.installSdk)
  const installManagedClaude = useClaudeComponentStatusStore((s) => s.installOrRepairManagedClaude)
  const activeRuntimeForClaude = (
    activeConversation?.runtimeBinding ?? DEFAULT_AGENT_RUNTIME_BINDING
  ).kind
  const isClaudeRuntimeSelected =
    activeRuntimeForClaude === 'claude-local' || activeRuntimeForClaude === 'claude-code'

  useEffect(() => {
    if (isClaudeRuntimeSelected) void refreshClaudeComponents()
  }, [isClaudeRuntimeSelected, refreshClaudeComponents])

  const timelineKey = `local:${workspaceRefKey(activeWorkspaceRef)}:${activeConversationId}`
  const diagnostics = useConversationDiagnostics(timelineKey, async () => {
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

    return {
      agentReport,
      activeFilePath: tabs.find((tab) => tab.id === activeTabId)?.filePath ?? null,
    }
  })
  const handleCopyDiagnostics = diagnostics.onInvoke

  useEffect(() => {
    if (pinnedId) return
    const active = activeConversation
    // Bot desks and affairs are selected by their own entry, outside the project list.
    if (active && !active.archivedAt && isOwnerConversationId(activeConversationId)) return
    const id = ensureProjectConversation(activeWorkspaceRef)
    if (id !== activeConversationId)
      recordConversationNavigation(
        'panel-fallback',
        activeWorkspaceRef,
        activeConversationId,
        active,
        id,
      )
  }, [pinnedId, activeConversationId, activeWorkspaceRef, activeConversation])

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
  const showTaskTab = (tabId: string) => {
    if (!isDetachedFromMain(useWorkbenchWindowStore.getState().placements[tabId])) {
      useAppPageStore.getState().showWorkbench()
      revealTabFromConversation()
    }
    void activateOrFocusTab(tabId)
  }
  // 误关网页后可在卡片里直接找回；只有“最近关闭”仍保留该页时才提供。
  const closedTaskTabId =
    !reading && activeBrowserTask?.failureReason === 'tab_closed' ? activeBrowserTask.tabId : null
  const tabScope = useTabStore((s) => s.tabScope)
  const canRestoreTaskTab = useRecentlyClosedStore(
    (s) =>
      closedTaskTabId !== null &&
      activeBrowserTask?.correlation?.workspaceKey === s.workspaceKey &&
      canRestoreBatch(
        findClosedTabBatch(s.batches, closedTaskTabId),
        visibleWorkspace,
        s.workspaceKey,
        tabScope,
      ),
  )
  const restoringTaskTab = useRecentlyClosedStore(
    (s) => !!closedTaskTabId && s.restoring.has(closedTaskTabId),
  )
  const restoredTask = useBrowserTaskStore(
    (s) => !!activeBrowserTask && s.restoredTaskIds.has(activeBrowserTask.id),
  )
  const restoreTaskTab = async (task: BrowserTaskRun): Promise<void> => {
    const { tabId } = await restoreClosedTab(task.tabId, !!pinnedId)
    if (
      tabId &&
      useTabStore.getState().activeTabId === tabId &&
      !pinnedId &&
      useAgentStore.getState().activeConversationId === activeConversationId
    ) {
      useAppPageStore.getState().showWorkbench()
      revealTabFromConversation()
    }
  }
  const boardActivities: AgentPanelActivityModel[] = useBoardActivity((s) => s.entries).flatMap(
    (entry) => {
      if (
        entry.dismissed ||
        entry.workspaceKey !== workspaceRefKey(activeWorkspaceRef) ||
        entry.conversationId !== activeConversationId
      )
        return []
      const tab = tabs.find(
        (t) => t.filePath === entry.path && belongsToWorkspace(t, entry.workspaceKey),
      )
      if (!tab) return []
      const { phase, label } = entry.board
      return [
        {
          id: 'board:' + tab.id,
          title: 'PCB · ' + entry.path.split(/[\\/]/).at(-1),
          status: phase === 'waiting' ? '等待开始' : phase === 'failed' ? '未完成' : '查看现场',
          tone: phase === 'waiting' ? 'warning' : phase === 'failed' ? 'error' : 'info',
          detail: label,
          rows: [],
          onDismiss:
            phase === 'waiting' ? undefined : () => useBoardActivity.getState().dismiss(entry),
          actions: [{ id: 'view-pcb', label: '查看 PCB', onInvoke: () => showTaskTab(tab.id) }],
        },
      ]
    },
  )
  const showActivity = activeBrowserTask && (!restoredTask || inlineFailure || downloading)
  const browserActivities: AgentPanelActivityModel[] = showActivity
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
                    onInvoke: () => showTaskTab(activeBrowserTask.tabId),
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
            ...(canRestoreTaskTab
              ? [
                  {
                    id: 'restore-page',
                    label: '恢复网页',
                    disabled: restoringTaskTab,
                    onInvoke: () => void restoreTaskTab(activeBrowserTask),
                  },
                ]
              : []),
            ...(inlineFailure &&
            activeBrowserTask.failureReason === 'tab_closed' &&
            !activeBrowserTask.correlation?.affairId &&
            !activeBrowserTask.correlation?.accountId &&
            !reading
              ? [
                  {
                    id: 'retry',
                    label: '重试',
                    disabled:
                      restoringTaskTab ||
                      loading ||
                      !!input ||
                      !!activeConversation?.pendingImages?.length,
                    onInvoke: async () => {
                      const result = await runController.send(
                        '请回到刚才关闭的网页（已恢复就直接使用，没有则重新打开），核实当前状态后继续上次任务，不要重复提交已执行的操作。',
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
  const canChangeRuntime = canChangeConversationRuntime(activeConversation)
  const mountedResources = activeConversation?.mountedResources ?? []
  const pendingImages = activeConversation?.pendingImages ?? []
  const mountedSkills = activeConversation?.mountedSkills ?? []
  const activeRoleRef = activeConversation?.configuration.roleRef
  const activeRole = roles.find(
    (role) => role.roleId === activeRoleRef?.roleId && role.version === activeRoleRef.version,
  )
  const imageUnavailableReason = !supportsAgentImages(
    activeConversation?.runtimeBinding ?? DEFAULT_AGENT_RUNTIME_BINDING,
    // Bot steps on agy are text-only.
    !!reading || (!!activeConversation && !ordinaryAgentChat(activeConversation.id)),
  )
    ? '当前运行时不支持图片，请使用 Claude Code 或 Codex 会话'
    : undefined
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
          const openInTab = Boolean(pinnedId && !activeConversation.hubSource)
          const nextId = createProjectConversation(
            activeWorkspaceRef,
            activeConversation.hubSource ?? undefined,
            activeConversation.runtimeBinding,
            undefined,
            { activate: !openInTab },
          )
          // A new thread must not broaden the current target (e.g. a specific browser).
          if (activeConversation.scope.kind !== 'all')
            useAgentStore.getState().setScope({ ...activeConversation.scope }, nextId)
          if (openInTab) {
            if (!openConversationInWorkbench(nextId)) showToast('新会话创建失败', 'error')
            return
          }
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
      activeConversation,
      pinnedId,
      activeWorkspaceRef,
      canCompactConversation,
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
    const parsed = parsePastedText(input).files.length ? null : parseLeadingSlashCommand(input)
    const studio = parsed ? resolveStudioCommand(parsed.name) : null
    if (parsed && studio) {
      setPicker(null)
      setInput('', activeConversationId)
      runStudioCommand(studio.id, parsed.args)
      return
    }
    await handleSend()
  }, [activeConversationId, handleSend, input, runStudioCommand, setInput])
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
        messages.filter((message) => message !== inlineFailure && message.id !== 'welcome'),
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

  const permissionModels = studioToolPermissions(pendingConfirmations)

  const binding = activeConversation.runtimeBinding ?? DEFAULT_AGENT_RUNTIME_BINDING
  const activities = [...browserActivities, ...boardActivities]
  // Never show or submit the previous draft while restoring an archived submission.
  if (
    projectSubmission &&
    publishingConversationId &&
    activeConversationId !== publishingConversationId
  )
    return <p role="status">正在恢复投稿会话…</p>
  return (
    <ProjectConversation
      session={{
        runtime: 'local',
        fileWorkspace: activeConversation.hubSource
          ? undefined
          : activeConversation.runtime.workspaceRef,
        pinned: Boolean(pinnedId),
        relations: activeWorkspaceRef.kind === 'local' && (
          <>
            <LocalSessionRelations sessionId={activeConversationId} pinned={Boolean(pinnedId)} />
            {ordinaryAgentChat(activeConversationId) &&
              !activeConversation.hubSource &&
              !activeConversation.archivedAt && (
                <DelegationRestartNotice
                  sessionId={activeConversationId}
                  workspaceKey={activeWorkspaceRef.path}
                  send={runController.send}
                />
              )}
          </>
        ),
        workbenchSessionId:
          !pinnedId && !activeConversation.hubSource && !activeConversation.archivedAt
            ? activeConversationId
            : undefined,
        variant,
        timelineKey,
        onCompletionViewed: completedAt && timeline.length ? markViewed : undefined,
        editTitle: {
          id: activeConversationId,
          annotation: activeConversation.annotation,
          save: (title, note) =>
            useAgentStore.getState().renameConversation(activeConversationId, title, note),
        },
        title: activeConversation.title,
        status: localAgentStatus(
          backendState,
          activeConversation?.lastRunTerminalReason,
          contextCompaction.status === 'failed',
        ),
        diagnostics,
        restoreArchived:
          pinnedId && activeConversation.archivedAt
            ? () =>
                void restoreArchivedConversation(pinnedId).catch(() =>
                  showToast('恢复会话失败', 'error'),
                )
            : undefined,
        context: { activeWorkspaceRef },
        notices: [
          ...(!settingsLoading &&
          settings.autoProjectAccess === 'migrated' &&
          permissionMode === 'strict'
            ? [
                {
                  id: 'permission-migrated',
                  tone: 'info' as const,
                  title: '权限已迁移至严格模式',
                  detail:
                    '原「分类」和「除删除/终止外自动」已移除。你可以在输入框权限菜单切换到自动审批。',
                  actions: [
                    {
                      id: 'ack-permission',
                      label: '知道了',
                      disabled: loading,
                      onInvoke: () =>
                        void useSettingsStore
                          .getState()
                          .updateSettings({ autoProjectAccess: 'workspace' }),
                    },
                  ],
                },
              ]
            : []),
          ...(!settingsLoading &&
          !loading &&
          !activeConversation.archivedAt &&
          machineAccess?.project &&
          settings.autoProjectAccess === 'pending'
            ? [
                {
                  id: 'auto-project-scope',
                  tone: 'info' as const,
                  title: '允许自动模式访问全机？',
                  detail:
                    '普通本机对话将可跨项目读写、删除、执行命令并联网。风险操作由独立 AI 审批，高危操作由你决定。AI 可能误判，无法看到脚本内部的全部行为。Bot 和远端不扩权。',
                  actions: [
                    {
                      id: 'enable',
                      label: '启用全机自动审批',
                      onInvoke: () => machineAccess.onChange(true),
                    },
                    {
                      id: 'keep',
                      label: '保留原范围',
                      onInvoke: () => machineAccess.onChange(false),
                    },
                  ],
                },
              ]
            : []),
          ...(!loading && !input && !activeConversation.archivedAt
            ? commandNotice(messages, (text) => {
                setInput(text, activeConversationId)
                requestAnimationFrame(() => inputRef.current?.focus())
              })
            : []),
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
          ...(!reading &&
          isClaudeRuntimeSelected &&
          claudeSdkStatus &&
          (activeRuntimeForClaude === 'claude-local'
            ? claudeSdkStatus.health !== 'healthy'
            : claudeSdkStatus.health !== 'healthy' ||
              (settings.claudeRuntimeSource === 'managed' &&
                managedClaudeStatus?.supported &&
                managedClaudeStatus.health !== 'healthy'))
            ? (() => {
                const busy = claudeSdkBusy || claudeRuntimeBusy
                const percent =
                  claudeSdkStatus.progress?.percent ?? managedClaudeStatus?.progress?.percent
                const runtimeReady = managedClaudeStatus?.health === 'healthy'
                const sdkDamaged = claudeSdkStatus.health === 'damaged'
                const needsBundle =
                  activeRuntimeForClaude === 'claude-code' &&
                  settings.claudeRuntimeSource === 'managed' &&
                  Boolean(managedClaudeStatus?.supported) &&
                  !runtimeReady
                const title =
                  activeRuntimeForClaude === 'claude-local'
                    ? sdkDamaged
                      ? 'Claude 连接组件已损坏，需重新下载（约 1 MB）'
                      : '使用本机 Claude 前需下载 1 MB 组件'
                    : needsBundle
                      ? '内置 Claude 尚未安装'
                      : runtimeReady
                        ? '需补充下载 1 MB Claude 组件'
                        : '使用 Claude 前需下载 1 MB 组件'
                const detail =
                  activeRuntimeForClaude === 'claude-local'
                    ? '用于连接你电脑上的 Claude Code，不会下载 240 MB 内置主程序。'
                    : needsBundle
                      ? '将下载并启用独立版 Claude Code（约 241 MB），与 Claude 桌面版完全隔离。'
                      : runtimeReady
                        ? '已有 Claude 主程序，只需补充约 1 MB 连接组件，无需重新下载 240 MB。'
                        : '用于连接当前配置的 Claude Code，不会下载 240 MB 内置主程序。'
                const actionLabel = busy
                  ? percent !== null && percent !== undefined
                    ? `正在下载 ${percent}%`
                    : '正在下载…'
                  : needsBundle
                    ? '安装并启用'
                    : runtimeReady
                      ? '补充下载 (1MB)'
                      : '立即下载 (1MB)'
                return [
                  {
                    id: 'claude-component-missing',
                    tone: 'warning' as const,
                    title,
                    detail,
                    actions: [
                      {
                        id: 'install-claude-component',
                        label: actionLabel,
                        disabled: busy || loading,
                        onInvoke: () => {
                          void (async () => {
                            const result = needsBundle
                              ? await installManagedClaude(
                                  managedClaudeStatus?.health === 'damaged',
                                )
                              : await installClaudeSdk(sdkDamaged)
                            if (result?.success) {
                              if (needsBundle) {
                                await useSettingsStore.getState().loadSettings()
                              }
                              showToast(
                                needsBundle
                                  ? '内置 Claude 已安装并启用'
                                  : 'Claude 连接组件已安装，可直接发送消息',
                                'success',
                              )
                            } else if (result?.error) {
                              showToast(result.error, 'error')
                            }
                          })()
                        },
                      },
                      {
                        id: 'open-component-management',
                        label: '查看组件管理',
                        disabled: false,
                        onInvoke: handleOpenComponentsSettings,
                      },
                    ],
                  },
                ]
              })()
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
                      disabled: diagnostics.state !== 'enabled',
                      onInvoke: handleCopyDiagnostics,
                    },
                  ],
                },
              ]
            : []),
        ],
        activities: activities,
        permissions: permissionModels,
        timeline,
        cost: lastCost,
        input: {
          reviewConversationId: activeConversationId,
          localAttachmentConversationId: activeConversationId,
          suggestionSource:
            !reading && activeWorkspaceRef.kind === 'local'
              ? localSuggestionSource(activeConversation)
              : undefined,
          reading: Boolean(reading),
          imageContext: () =>
            JSON.stringify([
              conversationQueueContextKey(activeConversation),
              mountedResources.map((item) => item.id),
              activeTabId,
              reading,
            ]),
          followUp: reading
            ? undefined
            : {
                target: {
                  kind: 'thread',
                  conversationId: activeConversationId,
                  activeRunId: activeConversation.activeRunId,
                  workspaceKey: workspaceRefKey(
                    activeConversation.runtime.workspaceRef ?? activeWorkspaceRef,
                  ),
                },
                unavailable: (action) => followUpUnavailableReason(activeConversation, action),
                onError: (message) => showToast(message, 'error'),
                steerSupported: Boolean(
                  activeConversation.supplementSupported || activeConversation.supplementViaRestart,
                ),
                restart: activeConversation.supplementViaRestart ? 'required' : undefined,
              },
          queue: localMessageQueueModel(activeConversation, runController, (error) =>
            showToast(error, 'error'),
          ),
          textareaRef: inputRef,
          subject: activeConversation.productContext?.name,
          subjectHints,
          value: input,
          maxLength: MAX_AGENT_MESSAGE_LENGTH,
          onChange: handleInputChange,
          onSubmit: reading ? handleSend : handleSubmit,
          onStop: handleAbort,
          available: Boolean(activeRole && (!reading || reading.materials)),
          hasContent: Boolean(
            resolveAgentMessageText(input, reading ? [] : mountedResources, pendingImages),
          ),
          running: loading,
          compacting: contextCompacting,
          stopping: activeConversation.runStatus === 'cancelling',
          stopCapability: loading
            ? { state: 'enabled' }
            : contextCompacting
              ? { state: 'hidden', reason: '上下文压缩期间不能停止 Agent' }
              : { state: 'hidden' },
          enhancements: {
            resourceCandidates: {
              open: !reading && resourceQuery !== null,
              items: resourceCandidates,
              selectedIndex: mentionSelectedIndex,
              onActiveIndexChange: setMentionSelectedIndex,
              onPick: handleMountResource,
              onRequestClose: () =>
                setPicker((current) => (current?.kind === 'resource' ? null : current)),
            },
            skillCandidates: {
              open: !reading && skillQuery !== null,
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
          },
          images: {
            scope: `local:${activeConversationId}`,
            items: pendingImages,
            unavailableReason: imageUnavailableReason,
            getImages: () =>
              useAgentStore.getState().conversations[activeConversationId]?.pendingImages ?? [],
            accept: (images) => {
              if (useAgentStore.getState().conversations[activeConversationId])
                addPendingImages(images, activeConversationId)
            },
            onRemove: (id) => removePendingImage(id, activeConversationId),
          },
          toolbar: {
            runtime: {
              ...describeManagedRuntime(activeConversation, binding, settings),
              management: {
                settings,
                runtimeBinding: binding,
                conversationId: activeConversationId,
                canChangeRuntime,
                onRuntimeChange: (runtime) => setRuntimeBinding(runtime, activeConversationId),
                onOpenSettings: handleOpenAgentSettings,
              },
            },
            ...(() => {
              const runtimeKey =
                reading || activeConversation.runtime.location !== 'local'
                  ? null
                  : localModelRuntimeKeyOf(binding)
              if (!runtimeKey) return {}
              return {
                model: buildLocalModelControl({
                  targetKey: activeConversationId,
                  runtimeKey,
                  modelOverride: activeConversation.modelOverride,
                  defaultRuntimeModels: settings.defaultRuntimeModels,
                  catalogVersion:
                    runtimeKey === 'claude-code'
                      ? `${settings.provider}\0${settings.modelName}\0${settings.apiBaseUrl}`
                      : undefined,
                  activeRunModelId:
                    activeConversation.runModel &&
                    activeConversation.runModel.runId === activeConversation.activeRunId
                      ? activeConversation.runModel.modelId
                      : undefined,
                  running: Boolean(activeConversation.loading || activeConversation.activeRunId),
                  quotaBoard,
                  onSelectConversationModel: (modelId: string | null) => {
                    setConversationModel(modelId, activeConversationId)
                  },
                  onSetDefaultModel: async (key: LocalModelRuntimeKey, modelId: string | null) => {
                    if (!(await saveLocalModelDefault(key, modelId))) {
                      showToast('默认模型保存失败，已保留当前会话选择', 'error')
                      return
                    }
                    const current = useAgentStore.getState().conversations[activeConversationId]
                    if (
                      activeConversation.modelOverride === modelId &&
                      current?.modelOverride === modelId &&
                      localModelRuntimeKeyOf(
                        current.runtimeBinding ?? DEFAULT_AGENT_RUNTIME_BINDING,
                      ) === key
                    ) {
                      setConversationModel(undefined, activeConversationId)
                    }
                  },
                }),
              }
            })(),
            roleRef: activeRoleRef,
            roles,
            onRoleChange: (role) => void handleRoleChange(role),
            ...permission,
            readOnly: Boolean(reading),
            activePermissionMode:
              activeConversation.runPermission?.runId === activeConversation.activeRunId
                ? activeConversation.runPermission?.mode
                : undefined,
            machineAccess,

            contextUsage,
            contextUsageSupported: !reading && supportsContextUsageReporting(binding),
            contextCompaction,
            canCompact: canCompactConversation,
            onCompactContext: handleCompactContext,
            onOpenResourceMenu: reading
              ? undefined
              : () => {
                  setPicker(RESOURCE_BUTTON_PICKER)
                  setMentionSelectedIndex(0)
                },
            onOpenSkillMenu: reading
              ? undefined
              : () => {
                  setPicker({ kind: 'skill', query: '', includeCommands: slashAtStart })
                  setMentionSelectedIndex(0)
                },
            menuRequest: toolbarMenuRequest,
          },
        },
      }}
    />
  )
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
