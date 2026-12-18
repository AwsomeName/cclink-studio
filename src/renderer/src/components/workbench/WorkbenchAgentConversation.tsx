import { localMessageQueueModel } from '../../features/agent-conversations/local-message-queue-model'
import { QueuedMessageList } from '../../features/agent-conversations/queued-message-list'
import { AGENT_FOLLOW_UP } from '../../features/agent-conversations/follow-up-actions'
import { useCommandShortcutLabel } from '../../features/shortcuts/use-command-shortcut-label'
import { useMachineAccess } from '../../features/agent-composer/use-machine-access'
import { canChangeConversationRuntime } from '../../features/agent-conversations/conversation-state'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import {
  useAgentStore,
  useDataSourceStore,
  useFsStore,
  useSettingsStore,
  useTabStore,
  useWorkspaceStore,
} from '../../stores'
import { useEditorFileStatus } from '../../features/agent-conversations/use-editor-file-status'
import type { ConversationRuntimeRef, PermissionMode } from '../../types'
import type { ToolConfirmationRequest } from '../../types'
import type { AgentSkillRef } from '@shared/agent-role'
import {
  workspaceRefKey,
  workspaceRefLabel,
  workspaceRefSourceLabel,
} from '../../../../shared/workspace-ref'
import { IconCheck, IconError, IconSend, IconStop, IconTool } from '../common/Icons'
import { ConversationShell, type ConversationShellBadgeKind } from './ConversationShell'
import { AiReviews } from '../AiReviews'
import { AgentComposerToolbar } from '../../features/agent-composer/AgentComposerToolbar'
import { DEFAULT_AGENT_RUNTIME_BINDING, supportsManualCompaction } from '@shared/agent-runtime'
import {
  STUDIO_AGENT_COMMANDS,
  findStudioCommand,
  parseLeadingSlashCommand,
  resolveStudioCommand,
  type StudioAgentCommandId,
} from '@shared/agent-command'
import { useAgentNativeCommands } from '../../features/agent-conversations/use-agent-commands'
import { openConversationInWorkbench } from '../../features/agent-conversations/conversation-workbench'
import { copyConversationDiagnostics } from '../../features/diagnostics/conversation-diagnostics'
import { useComposerHistory } from '../../features/agent-composer/use-composer-history'
import { MountedResourceBar } from '../../features/agent-conversations/mounted-resource-bar'
import { MountedSkillStrip } from '../../features/agent-conversations/mounted-skill-strip'
import { getConversationActivity } from '../../features/agent-conversations/activity'
import {
  ResourceCandidateMenu,
  SlashCandidateMenu,
} from '../../features/agent-conversations/context-candidate-menu'
import {
  buildResourceCandidates,
  buildSlashCandidates,
  type AgentResourceCandidate,
  type AgentSkillCandidate,
  type AgentSlashCandidate,
} from '../../features/agent-conversations/view-model'
import {
  stripTrailingMentionToken,
  toMountedResource,
  toMountedSkill,
} from '../../features/agent-conversations/payload'
import {
  getLocalAgentConversationMeta,
  type ConversationRuntimeAdapterStatus,
} from '../../utils/conversation-runtime-adapter'
import { createConversationRunController } from '../../features/agent-conversations/conversation-run-controller'
import {
  AGENT_FOCUS_COMPOSER_EVENT,
  composerFocusMatches,
} from '../../features/markdown/markdown-navigation'
import { openMountedResource } from '../../features/agent-conversations/open-mounted-resource'
import { useConversationScroll } from '../../features/agent-conversations/use-conversation-scroll'
import { useToastStore } from '../common/Toast'
import { ImageAttachmentStrip } from '../../features/agent-conversations/image-attachment-strip'
import { useImageImport } from '../../features/agent-conversations/use-image-import'
import { useAgentRoles } from '../../features/agent-profiles/use-agent-profiles'
import { useAgentSkills } from '../../features/agent-skills/use-agent-skills'
import type { AgentRoleSummary } from '@shared/agent-role'
import {
  applyAgentRoleToConversation,
  getApplyAgentRoleError,
} from '../../features/agent-roles/agent-role-actions'
import { AgentConversationTimeline } from '../../features/agent-roles/AgentConversationTimeline'

export function WorkbenchAgentConversation({
  tabId,
  conversationId,
}: {
  tabId: string
  conversationId: string
}): React.ReactElement {
  const steerKey = useCommandShortcutLabel(AGENT_FOLLOW_UP.supplement.id)
  const composerRef = useRef<HTMLDivElement>(null)
  const conversation = useAgentStore((state) => state.conversations[conversationId])
  const setInput = useAgentStore((state) => state.setInput)
  const setContextUsage = useAgentStore((state) => state.setContextUsage)
  const restoreArchivedConversation = useAgentStore((state) => state.restoreArchivedConversation)
  const pendingConfirmations = useAgentStore((state) => state.pendingConfirmations)
  const permissionMode = useAgentStore((state) => state.permissionMode)
  const removePendingConfirmation = useAgentStore((state) => state.removePendingConfirmation)
  const setPermissionMode = useAgentStore((state) => state.setPermissionMode)
  const addMountedResource = useAgentStore((state) => state.addMountedResource)
  const removeMountedResource = useAgentStore((state) => state.removeMountedResource)
  const addPendingImages = useAgentStore((state) => state.addPendingImages)
  const removePendingImage = useAgentStore((state) => state.removePendingImage)
  const addMountedSkill = useAgentStore((state) => state.addMountedSkill)
  const removeMountedSkill = useAgentStore((state) => state.removeMountedSkill)
  const setRuntimeBinding = useAgentStore((state) => state.setRuntimeBinding)
  const createConversation = useAgentStore((state) => state.createConversation)
  const setConversationScope = useAgentStore((state) => state.setScope)
  const tabs = useTabStore((state) => state.tabs)
  const openTab = useTabStore((state) => state.openTab)
  const updateTabTitle = useTabStore((state) => state.updateTabTitle)
  const settings = useSettingsStore((state) => state.settings)
  const loadSettings = useSettingsStore((state) => state.loadSettings)
  const updateSettings = useSettingsStore((state) => state.updateSettings)
  const editorFiles = useEditorFileStatus()
  const selectedPath = useFsStore((state) => state.selectedPath)
  const activeWorkspaceRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const dataSources = useDataSourceStore((state) => state.sources)
  const savedQueriesBySourceId = useDataSourceStore((state) => state.savedQueriesBySourceId)
  const loadDataSources = useDataSourceStore((state) => state.loadSources)
  const loadSavedQueries = useDataSourceStore((state) => state.loadSavedQueries)
  const showToast = useToastStore((state) => state.show)
  const { roles, error: rolesError } = useAgentRoles()
  const { skills: availableSkills, error: skillsError } = useAgentSkills()
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const [resourceQuery, setResourceQuery] = useState<string | null>(null)
  const [skillQuery, setSkillQuery] = useState<string | null>(null)
  /** “/” 出现在输入框开头时才列命令；正文中间的 “/” 只列 Skill（与 Agent 面板一致）。 */
  const [slashAtStart, setSlashAtStart] = useState(false)
  const [toolbarMenuRequest, setToolbarMenuRequest] = useState<{
    menu: 'runtime' | 'permission' | 'context'
    nonce: number
  } | null>(null)
  const [mentionSelectedIndex, setMentionSelectedIndex] = useState(0)

  const scrollWorkspaceRef = conversation?.runtime.workspaceRef ?? activeWorkspaceRef
  const conversationScroll = useConversationScroll(
    `${workspaceRefKey(scrollWorkspaceRef) ?? '__global__'}::${conversationId}`,
    conversation?.messages,
  )
  const runController = useMemo(
    () => createConversationRunController({ conversationId }),
    [conversationId],
  )

  useEffect(() => {
    const focusComposer = (event: Event): void => {
      if (composerFocusMatches(event, conversationId)) inputRef.current?.focus()
    }
    window.addEventListener(AGENT_FOCUS_COMPOSER_EVENT, focusComposer)
    return () => window.removeEventListener(AGENT_FOCUS_COMPOSER_EVENT, focusComposer)
  }, [conversationId])

  useEffect(() => {
    if (!conversation) return
    updateTabTitle(tabId, conversation.title === '新会话' ? '新工作会话' : conversation.title)
  }, [conversation, tabId, updateTabTitle])

  useEffect(() => {
    void loadSettings()
  }, [loadSettings])

  useEffect(() => {
    void loadDataSources()
    void loadSavedQueries()
  }, [loadDataSources, loadSavedQueries])

  useEffect(() => {
    if (rolesError) showToast(`角色列表加载失败: ${rolesError}`, 'error')
  }, [rolesError, showToast])

  useEffect(() => {
    if (skillsError) showToast(`Skill 列表加载失败: ${skillsError}`, 'error')
  }, [showToast, skillsError])

  useEffect(() => {
    let cancelled = false
    void window.cclinkStudio.agent.getContextUsage(conversationId).then((usage) => {
      if (!cancelled && usage) setContextUsage(usage, conversationId)
    })
    return () => {
      cancelled = true
    }
  }, [conversationId, setContextUsage])

  const conversationInput = conversation?.input ?? ''
  const mountedResources = conversation?.mountedResources ?? []
  const pendingImages = conversation?.pendingImages ?? []
  const mountedSkills = conversation?.mountedSkills ?? []
  const contextCompacting = conversation?.contextCompaction.status === 'compacting'
  const canChangeRuntime = canChangeConversationRuntime(conversation)
  const activeRoleAvailable = roles.some(
    (role) =>
      role.roleId === conversation?.configuration.roleRef.roleId &&
      role.version === conversation.configuration.roleRef.version,
  )
  const composerWorkspaceRef = conversation?.runtime.workspaceRef ?? activeWorkspaceRef
  const savedQueries = useMemo(
    () => Object.values(savedQueriesBySourceId).flat(),
    [savedQueriesBySourceId],
  )
  const conversationConfirmations = useMemo(
    () => pendingConfirmations.filter((request) => request.conversationId === conversationId),
    [conversationId, pendingConfirmations],
  )
  const resourceCandidates = useMemo(
    () =>
      buildResourceCandidates({
        activeWorkspaceRef: composerWorkspaceRef,
        tabs,
        editorFiles,
        selectedPath,
        dataSources,
        savedQueries,
        query: resourceQuery ?? '',
      }),
    [
      composerWorkspaceRef,
      dataSources,
      editorFiles,
      resourceQuery,
      savedQueries,
      selectedPath,
      tabs,
    ],
  )
  const runtimeBinding = conversation?.runtimeBinding ?? DEFAULT_AGENT_RUNTIME_BINDING
  const nativeCommands = useAgentNativeCommands(
    conversationId,
    runtimeBinding.kind,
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
  const canCompact =
    supportsManualCompaction(runtimeBinding) &&
    Boolean(conversation?.sessionId) &&
    !conversation?.loading
  const activeMentionKind =
    resourceQuery !== null ? 'resource' : skillQuery !== null ? 'skill' : null
  const activeMentionCount =
    activeMentionKind === 'resource'
      ? resourceCandidates.length
      : activeMentionKind === 'skill'
        ? skillCandidates.length
        : 0

  useEffect(() => {
    if (activeMentionCount === 0) {
      setMentionSelectedIndex(0)
      return
    }
    setMentionSelectedIndex((index) => Math.min(index, activeMentionCount - 1))
  }, [activeMentionCount])

  const updateMentionQueryFromInput = useCallback((text: string) => {
    const match = /(?:^|\s)([@/])([^\s@/]*)$/.exec(text)
    setResourceQuery(match?.[1] === '@' ? match[2] : null)
    setSkillQuery(match?.[1] === '/' ? match[2] : null)
    setSlashAtStart(match?.[1] === '/' && /^\s*\/[^\s@/]*$/.test(text))
    setMentionSelectedIndex(0)
  }, [])
  const handleInputChange = useCallback(
    (text: string) => {
      setInput(text, conversationId)
      updateMentionQueryFromInput(text)
    },
    [conversationId, setInput, updateMentionQueryFromInput],
  )
  const handleComposerHistoryKeyDown = useComposerHistory({
    conversationId,
    messages: conversation?.messages ?? [],
    value: conversationInput,
    onValueChange: handleInputChange,
    textareaRef: inputRef,
  })
  const handleMountResource = useCallback(
    (resource: AgentResourceCandidate) => {
      addMountedResource(toMountedResource(resource), conversationId)
      setInput(stripTrailingMentionToken(conversationInput), conversationId)
      setResourceQuery(null)
      setSkillQuery(null)
      setMentionSelectedIndex(0)
      requestAnimationFrame(() => inputRef.current?.focus())
    },
    [addMountedResource, conversationId, conversationInput, setInput],
  )
  const handleRemoveMountedResource = useCallback(
    (resourceId: string) => {
      removeMountedResource(resourceId, conversationId)
    },
    [conversationId, removeMountedResource],
  )
  const imageUnavailableReason =
    conversation?.runtimeBinding?.kind === 'acp'
      ? '当前 ACP 运行时暂不支持图片，请新建 Claude Code 或 Codex 会话'
      : undefined
  const imageImport = useImageImport(
    `local:${conversationId}`,
    pendingImages,
    () => useAgentStore.getState().conversations[conversationId]?.pendingImages ?? [],
    (images) => {
      if (useAgentStore.getState().conversations[conversationId])
        addPendingImages(images, conversationId)
    },
    imageUnavailableReason,
  )
  const handleAddImages = (files: File[]): void => {
    if (imageUnavailableReason) showToast(imageUnavailableReason, 'error')
    else imageImport.add(files)
  }
  const handleRemovePendingImage = useCallback(
    (imageId: string) => removePendingImage(imageId, conversationId),
    [conversationId, removePendingImage],
  )
  const handleMountSkill = useCallback(
    (skill: AgentSkillCandidate) => {
      void addMountedSkill(toMountedSkill(skill), conversationId).then((saved) => {
        if (!saved) showToast('Skill 挂载保存失败，原配置已保留', 'error')
      })
      setInput(stripTrailingMentionToken(conversationInput), conversationId)
      setResourceQuery(null)
      setSkillQuery(null)
      setMentionSelectedIndex(0)
      requestAnimationFrame(() => inputRef.current?.focus())
    },
    [addMountedSkill, conversationId, conversationInput, setInput, showToast],
  )
  const handleRemoveMountedSkill = useCallback(
    (skill: AgentSkillRef) => {
      void removeMountedSkill(skill, conversationId).then((saved) => {
        if (!saved) showToast('Skill 移除保存失败，原配置已保留', 'error')
      })
    },
    [conversationId, removeMountedSkill, showToast],
  )
  const machineAccess = useMachineAccess(conversationId)
  const handlePermissionModeChange = useCallback(
    async (nextMode: PermissionMode) => {
      if (nextMode === permissionMode) return
      // 统一走 settings:set 持久化（ADR 0020），两个入口显示一致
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
      if (!conversation) return
      const result = await applyAgentRoleToConversation(conversationId, {
        roleId: role.roleId,
        version: role.version,
      })
      const failure = getApplyAgentRoleError(result)
      showToast(failure ?? `当前会话已切换为「${role.label}」`, failure ? 'error' : 'success')
    },
    [conversation, conversationId, showToast],
  )

  const handleCompactContext = useCallback(
    async (instructions: string) => {
      const result = await runController.compact(instructions)
      if (result.status === 'failed') showToast(result.error, 'error')
    },
    [runController, showToast],
  )
  const runStudioCommand = useCallback(
    (id: StudioAgentCommandId, args: string): void => {
      const current = useAgentStore.getState().conversations[conversationId]
      if (!current) return
      switch (id) {
        case 'new': {
          const nextId = createConversation({
            activate: false,
            runtime: { ...current.runtime },
            ...(current.runtimeBinding ? { runtimeBinding: current.runtimeBinding } : {}),
            roleRef: { ...current.configuration.roleRef },
          })
          setConversationScope({ ...current.scope }, nextId)
          if (!openConversationInWorkbench(nextId)) showToast('新会话创建失败', 'error')
          return
        }
        case 'compact':
          if (!canCompact) {
            showToast(
              !supportsManualCompaction(current.runtimeBinding)
                ? '当前运行环境暂不支持压缩上下文'
                : current.loading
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
        case 'diagnostics': {
          const activeFilePath =
            tabs.find((tab) => tab.id === useTabStore.getState().activeTabId)?.filePath ?? null
          void copyConversationDiagnostics(conversationId, activeFilePath).then(
            () => showToast('完整诊断日志已复制', 'success'),
            (error: unknown) => showToast(`复制诊断日志失败: ${String(error)}`, 'error'),
          )
          return
        }
      }
    },
    [
      canCompact,
      conversationId,
      createConversation,
      handleCompactContext,
      setConversationScope,
      showToast,
      tabs,
    ],
  )
  const handleSlashPick = useCallback(
    (candidate: AgentSlashCandidate) => {
      if (candidate.kind === 'skill') {
        handleMountSkill(candidate.skill)
        return
      }
      setResourceQuery(null)
      setSkillQuery(null)
      setMentionSelectedIndex(0)
      const rest = stripTrailingMentionToken(conversationInput).trim()
      const studio =
        candidate.command.source === 'studio' ? findStudioCommand(candidate.command.name) : null
      if (studio && !studio.argumentHint) {
        setInput(rest, conversationId)
        runStudioCommand(studio.id, '')
        return
      }
      // 带参数的命令只补全命令名，由用户补参数后发送。
      setInput(`/${candidate.command.name} ${rest}`.trimEnd() + ' ', conversationId)
      requestAnimationFrame(() => inputRef.current?.focus())
    },
    [conversationId, conversationInput, handleMountSkill, runStudioCommand, setInput],
  )
  const handleSubmit = useCallback(() => {
    setResourceQuery(null)
    setSkillQuery(null)
    const parsed = parseLeadingSlashCommand(conversationInput)
    const studio = parsed ? resolveStudioCommand(parsed.name) : null
    if (parsed && studio) {
      setInput('', conversationId)
      runStudioCommand(studio.id, parsed.args)
      return
    }
    conversationScroll.followLatest()
    void runController.send(conversationInput).then((result) => {
      if (result.status === 'failed') showToast(result.error, 'error')
    })
  }, [
    conversationId,
    conversationInput,
    conversationScroll,
    runController,
    runStudioCommand,
    setInput,
    showToast,
  ])
  const handleOpenAgentSettings = useCallback(() => {
    openTab({ type: 'settings', title: 'Agent 设置', icon: '⚙️', settingsSection: 'agent' })
  }, [openTab])
  const handleConfirmApprove = useCallback(
    async (id: string, alwaysAllow = false) => {
      await window.cclinkStudio.agent.resolveToolConfirmation(id, true, alwaysAllow)
      removePendingConfirmation(id)
    },
    [removePendingConfirmation],
  )
  const handleConfirmReject = useCallback(
    async (id: string) => {
      await window.cclinkStudio.agent.resolveToolConfirmation(id, false)
      removePendingConfirmation(id)
    },
    [removePendingConfirmation],
  )

  if (!conversation) {
    return (
      <div className="workbench-agent-conversation">
        <div className="workbench-agent-empty">这个工作会话不存在，可能已经被关闭或迁移。</div>
      </div>
    )
  }

  const runtimeMeta = getRuntimeMeta(conversation.runtime)
  const adapterMeta = getLocalAgentConversationMeta(
    conversation,
    runtimeMeta.subtitle,
    runtimeMeta.chips,
  )
  const isArchived = Boolean(conversation.archivedAt)
  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    // While running, modified Enter belongs exclusively to the shared command router.
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && conversation.loading) {
      event.preventDefault()
      return
    }

    if (activeMentionKind && activeMentionCount > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setMentionSelectedIndex((index) => (index + 1) % activeMentionCount)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setMentionSelectedIndex((index) => (index - 1 + activeMentionCount) % activeMentionCount)
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        if (activeMentionKind === 'resource') {
          const candidate = resourceCandidates[mentionSelectedIndex]
          if (candidate) handleMountResource(candidate)
        } else {
          const candidate = skillCandidates[mentionSelectedIndex]
          if (candidate) handleSlashPick(candidate)
        }
        return
      }
    }

    if (activeMentionKind && event.key === 'Escape') {
      event.preventDefault()
      setResourceQuery(null)
      setSkillQuery(null)
      setMentionSelectedIndex(0)
      return
    }

    if (handleComposerHistoryKeyDown(event)) return
    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.altKey &&
      (conversation.loading || event.metaKey || event.ctrlKey) &&
      !contextCompacting
    ) {
      event.preventDefault()
      handleSubmit()
    }
  }

  return (
    <ConversationShell
      title={adapterMeta.title}
      subtitle={adapterMeta.subtitle}
      chips={adapterMeta.chips}
      badge={adapterMeta.badge}
      badgeKind={toShellBadgeKind(adapterMeta.status)}
      variant="local"
      listRef={conversationScroll.listRef}
      listProps={{
        onScroll: conversationScroll.onScroll,
        onWheel: conversationScroll.onWheel,
        onPointerDown: conversationScroll.onPointerDown,
        onTouchStart: conversationScroll.onTouchStart,
      }}
      composerRef={composerRef}
      context={
        <>
          <MountedResourceBar
            resources={mountedResources}
            onRemove={handleRemoveMountedResource}
            onOpen={openMountedResource}
          />
          <ConversationActivityPanel
            conversation={conversation}
            pendingConfirmations={conversationConfirmations}
            onApprove={handleConfirmApprove}
            onReject={handleConfirmReject}
          />
        </>
      }
      composer={
        isArchived ? (
          <ConversationComposer>
            <div className="conversation-archive-composer">
              <span>这个工作会话已归档。恢复后才能继续发送消息。</span>
              <button
                onClick={() => void restoreArchivedConversation(conversationId).catch(() => {})}
                title="恢复会话"
              >
                恢复会话
              </button>
            </div>
          </ConversationComposer>
        ) : (
          <ConversationComposer>
            {resourceQuery !== null && (
              <ResourceCandidateMenu
                candidates={resourceCandidates}
                selectedIndex={mentionSelectedIndex}
                onActiveIndexChange={setMentionSelectedIndex}
                onPick={handleMountResource}
                anchorRef={composerRef}
                onRequestClose={() => setResourceQuery(null)}
              />
            )}
            {skillQuery !== null && (
              <SlashCandidateMenu
                candidates={skillCandidates}
                selectedIndex={mentionSelectedIndex}
                onActiveIndexChange={setMentionSelectedIndex}
                onPick={handleSlashPick}
                anchorRef={composerRef}
                onRequestClose={() => setSkillQuery(null)}
              />
            )}
            <MountedSkillStrip
              skills={mountedSkills}
              availableSkills={availableSkills}
              onRemove={handleRemoveMountedSkill}
            />
            <QueuedMessageList model={localMessageQueueModel(conversation, inputRef)} />
            <AiReviews conversationId={conversationId} />
            <div className="conversation-input-card">
              <ImageAttachmentStrip
                images={pendingImages}
                onRemove={handleRemovePendingImage}
                onApprove={(image) => addPendingImages([image], conversationId)}
                preparation={imageImport}
              />
              {conversation.loading && conversation.supplementViaRestart && steerKey && (
                <small>{steerKey} 停止本轮后继续，原队列暂停</small>
              )}
              <textarea
                data-agent-landmark={conversation.loading ? 'composer' : undefined}
                data-agent-command-conversation={conversationId}
                data-agent-command-run={conversation.activeRunId ?? undefined}
                data-agent-command-workspace={workspaceRefKey(scrollWorkspaceRef) ?? undefined}
                ref={inputRef}
                value={conversation.input}
                onChange={(event) => handleInputChange(event.target.value)}
                onKeyDown={handleComposerKeyDown}
                onPaste={(event) => {
                  const files = Array.from(event.clipboardData.files).filter((file) =>
                    file.type.startsWith('image/'),
                  )
                  if (files.length === 0) return
                  event.preventDefault()
                  void handleAddImages(files)
                }}
                onDragOver={(event) => {
                  if (Array.from(event.dataTransfer.items).some((item) => item.kind === 'file')) {
                    event.preventDefault()
                  }
                }}
                onDrop={(event) => {
                  const files = Array.from(event.dataTransfer.files).filter((file) =>
                    file.type.startsWith('image/'),
                  )
                  if (files.length === 0) return
                  event.preventDefault()
                  void handleAddImages(files)
                }}
                placeholder={
                  conversation.loading
                    ? ['Enter 加入队列', steerKey && steerKey + ' 改变方向', 'Shift+Enter 换行']
                        .filter(Boolean)
                        .join(' · ')
                    : '发送到这个工作会话，@ 挂资源，/ 命令或技能。Cmd/Ctrl + Enter 发送。'
                }
              />
              <AgentComposerToolbar
                roleRef={conversation.configuration.roleRef}
                roles={roles}
                onRoleChange={(role) => void handleRoleChange(role)}
                permissionMode={permissionMode}
                machineAccess={machineAccess}
                settings={settings}
                runtimeBinding={runtimeBinding}
                conversationId={conversationId}
                canChangeRuntime={canChangeRuntime}
                onRuntimeChange={(binding) => setRuntimeBinding(binding, conversationId)}
                loading={conversation.loading || contextCompacting}
                canSend={
                  (Boolean(conversation.input.trim()) || pendingImages.length > 0) &&
                  !contextCompacting &&
                  !imageImport.blocked &&
                  !(pendingImages.length && imageUnavailableReason) &&
                  activeRoleAvailable
                }
                contextUsage={conversation.contextUsage}
                contextCompaction={conversation.contextCompaction}
                canCompact={canCompact}
                onCompactContext={handleCompactContext}
                menuRequest={toolbarMenuRequest}
                onPermissionModeChange={handlePermissionModeChange}
                onOpenResourceMenu={() => setResourceQuery('')}
                onOpenSkillMenu={() => setSkillQuery('')}
                onAddImages={(files) => void handleAddImages(files)}
                onOpenSettings={handleOpenAgentSettings}
                sendButton={
                  conversation.loading ? (
                    <button onClick={() => void runController.abort()} title="中止当前任务">
                      <IconStop size={16} />
                    </button>
                  ) : (
                    <button
                      disabled={
                        (!conversation.input.trim() && pendingImages.length === 0) ||
                        contextCompacting ||
                        imageImport.blocked ||
                        Boolean(pendingImages.length && imageUnavailableReason) ||
                        !activeRoleAvailable
                      }
                      onClick={handleSubmit}
                      title="发送"
                    >
                      <IconSend size={16} />
                    </button>
                  )
                }
              />
            </div>
          </ConversationComposer>
        )
      }
    >
      <AgentConversationTimeline
        messages={conversation.messages}
        configurationEvents={conversation.configurationEvents}
        roles={roles}
        conversationId={conversationId}
        workspaceKey={
          conversation.runtime.workspaceRef
            ? workspaceRefKey(conversation.runtime.workspaceRef)
            : null
        }
      />
    </ConversationShell>
  )
}

function ConversationComposer({ children }: { children: ReactNode }): React.ReactElement {
  return <>{children}</>
}

function ConversationActivityPanel({
  conversation,
  pendingConfirmations,
  onApprove,
  onReject,
}: {
  conversation: NonNullable<ReturnType<typeof useAgentStore.getState>['conversations'][string]>
  pendingConfirmations: ToolConfirmationRequest[]
  onApprove: (id: string, alwaysAllow?: boolean) => Promise<void>
  onReject: (id: string) => Promise<void>
}): React.ReactElement | null {
  const activity = getConversationActivity(conversation)
  const visibleConfirmations = pendingConfirmations.slice(0, 2)
  const showActivity = activity.kind !== 'idle' || visibleConfirmations.length > 0

  if (!showActivity) return null

  return (
    <div className={`conversation-activity-panel ${activity.kind}`}>
      <div className="conversation-activity-summary">
        <span className={`conversation-activity-dot ${activity.kind}`} />
        <span className="conversation-activity-label">{activity.label}</span>
        <span className="conversation-activity-detail" title={activity.detail}>
          {activity.detail}
        </span>
        {activity.toolCount > 0 && (
          <span className="conversation-activity-chip">
            <IconTool size={11} />
            {activity.toolCount} 次工具
          </span>
        )}
        {activity.errorCount > 0 && (
          <span className="conversation-activity-chip error">
            <IconError size={11} />
            {activity.errorCount} 个错误
          </span>
        )}
      </div>

      {visibleConfirmations.length > 0 && (
        <div className="conversation-confirmation-list">
          {visibleConfirmations.map((request) => (
            <div key={request.id} className="conversation-confirmation-item">
              <div className="conversation-confirmation-main">
                <IconTool size={12} />
                <span title={request.toolName}>{request.toolName}</span>
                <em title={request.guard ?? riskLabel(request.riskLevel)}>
                  {request.guard ?? riskLabel(request.riskLevel)}
                </em>
              </div>
              <div className="conversation-confirmation-actions">
                <button onClick={() => void onApprove(request.id, false)} title="允许这次操作">
                  <IconCheck size={11} />
                  允许
                </button>
                <button onClick={() => void onReject(request.id)} title="拒绝这次操作">
                  <IconError size={11} />
                  拒绝
                </button>
              </div>
            </div>
          ))}
          {pendingConfirmations.length > visibleConfirmations.length && (
            <div className="conversation-confirmation-more">
              还有 {pendingConfirmations.length - visibleConfirmations.length} 个操作待确认
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function riskLabel(risk: ToolConfirmationRequest['riskLevel']): string {
  switch (risk) {
    case 'read':
      return '只读'
    case 'write':
      return '写入'
    case 'destructive':
      return '高风险'
  }
}

function getRuntimeMeta(runtime: ConversationRuntimeRef): {
  subtitle: string
  chips: string[]
} {
  const workspace = runtime.workspaceRef
  const workspaceLabel = workspace ? workspaceRefLabel(workspace) : '未绑定工作空间'
  const sourceLabel = workspace ? workspaceRefSourceLabel(workspace) : '系统'
  const locationLabel = '本地'
  const transportLabel = 'Local'

  return {
    subtitle: `${sourceLabel} · ${workspaceLabel}`,
    chips: [`${locationLabel}`, transportLabel],
  }
}

function toShellBadgeKind(status: ConversationRuntimeAdapterStatus): ConversationShellBadgeKind {
  switch (status) {
    case 'busy':
      return 'busy'
    case 'error':
      return 'error'
    case 'offline':
      return 'offline'
    case 'cached':
      return 'remote'
    case 'archived':
      return 'archived'
    case 'ready':
    default:
      return 'idle'
  }
}
