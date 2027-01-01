import {
  attachmentWarning,
  queueBlock,
  recoveryNotice,
} from '../agent-conversations/remote-draft-recovery'
import { parseMessageParts } from '@shared/message-parts'
import { SKIP_QUESTION_REPLY } from '../agent-conversations/question-skip'
import { remoteReferenceError } from '../agent-conversations/payload'
import type { ComposerEditorHandle as ComposerHandle } from '../../features/agent-composer/composer-handle'
import { hostDraftSelection } from './draft-harness'
import {
  useBoundTab,
  boundMessage,
  remoteSendBlocked,
} from '../agent-conversations/bound-tab-context'
import { RemoteBoundPanel } from '../agent-conversations/use-bound-tab-agent'
import { remoteScopes, remoteTitle } from '../remote-session/project-session-bindings'
import { BranchProvider } from '../agent-conversations/conversation-branch'
import { hostBlock, hostBranches } from './codexhost-branches'
import { trackConversationEntry } from '../agent-conversations/conversation-entry'
import { useToastStore } from '../../components/common/Toast'
import { useHandoffTimeline } from './HostHandoff'
import { codexHostNodes, projectCodexHostSessions } from './codexhost-session-nodes'
import { useUIStore } from '../../stores/ui-store'
import { SessionRelationStrip } from '../agent-conversations/session-relation-strip'
import { CodexHostSlotMenu, sameProposal, type HostHandoffProposal } from './CodexHostSlotMenu'
import { openRemoteConversationInWorkbench } from '../agent-conversations/conversation-workbench'
import type { CodexHostHandoffInput } from '@shared/ipc/codexhost-workspace'
import { ChatConsentDialog } from './ChatConsentDialog'
import {
  ACTIVE_CODEXHOST_TURN_STATES as ACTIVE_STATES,
  projectTurns,
  type TurnReplies,
} from './codexhost-turn-projection'
import { messageSummary, userCopyText } from '@shared/message-parts'
import { checkHostNow } from './host-connection'
import { hostTerminalTarget } from './codexhost-terminal-target'
import { useRemoteTerminalMounts } from '../agent-conversations/remote-terminal-mounts'
import { shouldEnqueue, queueGate } from '../agent-conversations/conversation-queue'
import {
  ProjectConversation,
  type ProjectSession,
} from '../../components/agent-panel/project-conversation'
import { codexHostSteerReason, queuedSendMayStop, steerCodexHost } from './codexhost-steer'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  CODEXHOST_HARNESS_LABEL,
  MAX_CODEXHOST_MESSAGE_LENGTH,
  CODEXHOST_IMAGE_HARNESSES,
  type CodexHostHarnessOption,
  type CodexHostInteractionView,
  hasCodexHostStream,
  type CodexHostLinkState,
  type CodexHostSessionHarness,
} from '@shared/codexhost-session'
import {
  sameWorkspaceIdentity,
  workspaceRefKey,
  type RemoteWorkspaceRef,
} from '@shared/workspace-ref'
import type { TransientImageAttachment } from '@shared/image-attachment'
import { imageImportBlockReason } from '../agent-conversations/image-import-jobs'
import {
  type AgentPanelVariant,
  type AgentPanelTimelineItem,
  type AgentPanelPermissionModel,
} from '../../components/agent-panel/agent-panel-view'
import type { AgentMountedResource } from '../../types'
import { useAppPageStore } from '../../stores/app-page-store'
import { useStudioPermission } from '../agent-composer/use-studio-permission'
import {
  codexHostModelCatalogKey,
  loadCodexHostRuntimeModels,
  useRuntimeModelStore,
} from '../agent-composer/runtime-model-store'
import { PERMISSION_MODE_OPTIONS } from '../agent-composer/composer-view-model'
import {
  captureActiveWorkspaceTarget,
  useWorkspaceStore,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import { scheduleAgentComposerFocus } from '../markdown/markdown-navigation'
import { useSettingsStore } from '../../stores/settings-store'
import { useCapabilities, rememberSession } from '../custom-capability/custom-capability-store'
import { attachHostFiles } from './attach-host-files'
import { codexHostComposerDraft } from './codexhost-composer-draft'
import { currentTabWorkspace, isConversationTab, useTabStore } from '../../stores/tab-store'
import { useConversationDiagnostics } from '../../components/agent-panel/use-conversation-diagnostics'
import {
  hostDraftText,
  withHostTerminals,
  HostReceiptMissing,
  cancelHostSwitch,
  canStartNewHostSession,
  clearPendingHostHarness,
  pruneSupersededUnfinishedSession,
  requestHostSwitch,
  reconcileHostSwitch,
  resolveHandoffPivot,
  returnToHandoffSource,
  selectHostSessionModel,
  stagePendingHostHarness,
  switchBlock,
  codexHostTabSession,
  codexHostWorkspaceEntry,
  codexHostActivityBadge,
  EMPTY_DRAFT,
  enqueueCodexHostMessage,
  waitForBusyTurn,
  stopCodexHost,
  sendToCodexHostSession,
  settleHere,
  hostInteractionKey,
  startCodexHostSessionSync,
  useCodexHostSessionStore,
} from './codexhost-session-store'

/**
 * Right-hand panel of a CodexHost remote workspace (ADR 0045). Sessions are projected by the
 * main process (CodexHostSessionService); they never enter the local agent store, and this
 * panel never starts the CCLink remote controller.
 */

const NO_MOUNTS: AgentMountedResource[] = []

const LINK_TEXT: Record<CodexHostLinkState, string> = {
  idle: '未连接',
  connecting: '连接中',
  checking: '检查连接中',
  online: '已连接',
  reconnecting: '重连中',
  offline: '离线',
  'auth-failed': '令牌失效',
  'identity-mismatch': '身份不符',
  incompatible: '版本不兼容',
}

export { projectTurns }

export function useWorkspaceEntry(workspaceRef: RemoteWorkspaceRef, pinned = false) {
  const entry = useCodexHostSessionStore((state) => codexHostWorkspaceEntry(state, workspaceRef))
  const link = useCodexHostSessionStore((state) => state.links[workspaceRef.endpointId])
  useEffect(() => {
    startCodexHostSessionSync()
    const store = useCodexHostSessionStore.getState()
    if (!pinned || !codexHostWorkspaceEntry(store, workspaceRef)?.data)
      void trackConversationEntry(
        workspaceRefKey(workspaceRef),
        null,
        store.loadWorkspace(workspaceRef, pinned),
      )
  }, [workspaceRef, pinned])
  return { entry, link: link ?? entry?.data?.link ?? 'idle' }
}

/** Subscribes on its own: another session's progress must not redraw the whole conversation. */
export function CodexHostSessionRelations({
  workspaceRef,
  sessionId,
  onOpen,
}: {
  workspaceRef: RemoteWorkspaceRef
  sessionId: string
  onOpen: (id: string) => void
}) {
  const entry = useCodexHostSessionStore((state) => codexHostWorkspaceEntry(state, workspaceRef))
  const link = useCodexHostSessionStore((state) => state.links[workspaceRef.endpointId])
  const activities = useCodexHostSessionStore((state) => state.activities)
  const seenTurns = useCodexHostSessionStore((state) => state.seenTurns)
  const marks = useUIStore((state) => state.independentSessions)
  const projection = useMemo(
    () =>
      projectCodexHostSessions(
        workspaceRef,
        codexHostNodes(
          entry?.data?.sessions ?? [],
          { activities, seenTurns },
          link ?? entry?.data?.link ?? 'idle',
          sessionId,
          undefined,
          workspaceRef,
        ),
        marks,
      ),
    [entry, link, activities, seenTurns, sessionId, workspaceRef, marks],
  )
  return (
    <SessionRelationStrip
      target={{ kind: 'codexhost-thread', workspaceKey: workspaceRefKey(workspaceRef)!, sessionId }}
      projection={projection}
      sessionId={sessionId}
      onOpen={onOpen}
    />
  )
}

export function CodexHostAgentPanel({
  workspaceRef,
  variant = 'side',
  pinnedSessionId,
  tabId,
}: {
  workspaceRef: RemoteWorkspaceRef
  variant?: AgentPanelVariant
  pinnedSessionId?: string | null
  tabId?: string
}): React.ReactElement {
  const { entry, link } = useWorkspaceEntry(workspaceRef, pinnedSessionId !== undefined)
  const pinned = useCodexHostSessionStore((state) =>
    pinnedSessionId ? codexHostTabSession(state, workspaceRef, pinnedSessionId) : undefined,
  )
  const id = pinned?.id
  const pinnedTitle =
    pinned && (remoteTitle(workspaceRef, remoteScopes(workspaceRef).get(pinned.id)) ?? pinned.title)
  useEffect(() => {
    if (id && hasCodexHostStream(link)) {
      const store = useCodexHostSessionStore.getState()
      if (!store.awaitingRead[id] && !store.restoring[id])
        void trackConversationEntry(
          workspaceRefKey(workspaceRef),
          id,
          store.loadSession(id, !!store.views[id]),
        )
    }
  }, [id, link])
  useEffect(() => {
    if (tabId && pinnedTitle) useTabStore.getState().updateTabTitle(tabId, pinnedTitle)
  }, [tabId, pinnedTitle])
  if (pinnedSessionId !== undefined && pinnedSessionId !== null && !pinned)
    return (
      <div className="workbench-agent-empty">
        {entry?.error || (entry?.data ? '此会话已不可用，请在项目会话中核对。' : '正在读取会话…')}
      </div>
    )
  return (
    <CodexHostController
      key={JSON.stringify([workspaceRefKey(workspaceRef), workspaceRef.path, pinnedSessionId])}
      tabId={tabId}
      pinnedSessionId={pinnedSessionId}
      entry={entry}
      link={link}
      workspaceRef={workspaceRef}
      variant={variant}
    />
  )
}

function CodexHostController({
  workspaceRef,
  variant,
  tabId,
  pinnedSessionId,
  entry,
  link,
}: {
  workspaceRef: RemoteWorkspaceRef
  variant: AgentPanelVariant
  tabId?: string
  pinnedSessionId?: string | null
} & ReturnType<typeof useWorkspaceEntry>): React.ReactElement {
  const sessionId =
    pinnedSessionId === undefined ? (entry?.selectedSessionId ?? null) : pinnedSessionId
  const generation = useWorkspaceStore((state) => state.generation)
  const binding = useBoundTab((s) =>
    pinnedSessionId === undefined && s?.remote && s.phase !== 'left' ? s : null,
  )
  const dedicated =
    binding?.phase === 'ready' && binding.conversationId === (sessionId ?? '') && binding.current()
      ? binding.remote
      : undefined
  const scope = useMemo(
    () => (sessionId ? remoteScopes(workspaceRef).get(sessionId) : undefined),
    [workspaceRef, sessionId],
  )
  // A late receipt may settle its own draft, but must never navigate a newer view.
  const selection = useMemo(
    () => ({ ref: workspaceRef, generation, sessionId, binding }),
    [workspaceRef, generation, sessionId, binding],
  )
  const live = useRef<typeof selection | null>(null)
  useLayoutEffect(() => {
    live.current = selection
    return () => {
      live.current = null
    }
  }, [selection])
  const stillBound = () =>
    !tabId ||
    useTabStore
      .getState()
      .tabs.some((tab) => tab.id === tabId && isConversationTab(tab, workspaceRef, sessionId))
  const isCurrent = () =>
    live.current === selection &&
    isWorkspaceTargetCurrent(selection) &&
    stillBound() &&
    (pinnedSessionId !== undefined ||
      (!remoteSendBlocked(workspaceRef, sessionId) &&
        (!binding || binding === useBoundTab.getState()))) &&
    (pinnedSessionId === undefined
      ? codexHostWorkspaceEntry(useCodexHostSessionStore.getState(), workspaceRef)
          ?.selectedSessionId === sessionId
      : pinnedSessionId === null ||
        Boolean(
          codexHostTabSession(useCodexHostSessionStore.getState(), workspaceRef, pinnedSessionId),
        ))
  const view = useCodexHostSessionStore((state) => (sessionId ? state.views[sessionId] : undefined))
  const notice = useCodexHostSessionStore((state) =>
    sessionId ? state.syncNotices?.[sessionId] : undefined,
  )
  const viewError = useCodexHostSessionStore((state) =>
    sessionId ? state.viewErrors[sessionId] : undefined,
  )
  const unreadTurn = useCodexHostSessionStore((state) => {
    if (!sessionId) return
    const activity = state.activities[sessionId]
    if (codexHostActivityBadge(activity, state.seenTurns[sessionId], link) === '新完成')
      return activity?.turnId
  })
  const markViewed = useCallback(() => {
    if (sessionId && unreadTurn) useCodexHostSessionStore.getState().markSeen(sessionId, unreadTurn)
  }, [sessionId, unreadTurn])
  const workspaceKey = workspaceRefKey(workspaceRef)!
  const choice = useCodexHostSessionStore((state) => state.draftHarness[workspaceKey])
  const orders = useSettingsStore((s) => s.settings.runtimeOrders)
  const pendingChoice = useCodexHostSessionStore((state) =>
    sessionId ? state.pendingHarnesses[sessionId] : undefined,
  )
  const [supported, setSupported] = useState(false)
  const handoff = useCodexHostSessionStore((s) => (sessionId ? s.handoffs[sessionId] : undefined))
  const [probeRequest, setProbeRequest] = useState({ refresh: false })
  const lastProbeRequest = useRef(probeRequest)
  const [probing, setProbing] = useState(false)
  // Asked while the link was only being checked: a "no" then says nothing about the Host.
  const [handoffUnsettled, setHandoffUnsettled] = useState(false)
  const [external, setExternal] = useState<CodexHostHarnessOption[] | null>(null)
  const permission = useStudioPermission()
  const fullAccess = permission.permissionMode === 'full'
  const [probeError, setProbeError] = useState('')
  const hasStream = hasCodexHostStream(link)
  const liveLink = useRef(link)
  useLayoutEffect(() => {
    liveLink.current = link
  }, [link])
  useEffect(() => {
    let current = true
    const again = probeRequest !== lastProbeRequest.current
    lastProbeRequest.current = probeRequest
    const forget = () => {
      setExternal(null)
      setSupported(false)
    }
    // Asking the same Host again keeps the last answer on screen; nothing can be picked meanwhile.
    if (!again || !hasStream) forget()
    setProbeError('')
    setHandoffUnsettled(false)
    setProbing(hasStream)
    if (hasStream) {
      const online = liveLink.current === 'online'
      void window.cclinkStudio.codexHostWorkspace
        .listSessions({
          ref: workspaceRef,
          probeHarnesses: again && probeRequest.refresh ? 'refresh' : true,
          ...(sessionId && { handoffSessionId: sessionId }),
        })
        .then((result) => {
          if (!current) return
          setProbing(false)
          if (!result.success) {
            forget()
            setProbeError(result.error.message)
            return
          }
          setSupported(result.value.canHandoff === true)
          // A previous invalidation may have landed while this view was disconnected.
          if (again && probeRequest.refresh && sessionId && result.value.canHandoff) {
            const store = useCodexHostSessionStore.getState()
            const listed = codexHostWorkspaceEntry(store, workspaceRef)?.data?.sessions.find(
              (row) => row.id === sessionId,
            )
            if (listed?.handoffUnavailable) void store.loadWorkspace(workspaceRef, true)
            if (store.views[sessionId]?.session.handoffUnavailable)
              void store.loadSession(sessionId)
          }
          setHandoffUnsettled(
            result.value.canHandoff === false && !(online && liveLink.current === 'online'),
          )
          const available = result.value.harnesses ?? []
          setExternal(available)
        })
        .catch(() => {
          if (!current) return
          setProbing(false)
          forget()
          setProbeError('无法读取远端 AI 状态')
        })
    }
    return () => {
      current = false
    }
  }, [workspaceRef, sessionId, hasStream, probeRequest, view?.epoch])
  useEffect(() => {
    if (link === 'online' && handoffUnsettled) setProbeRequest({ refresh: false })
  }, [link, handoffUnsettled])
  const inputRef = useRef<ComposerHandle>(null)
  const activeCapability = useTabStore((s) =>
    !tabId ? s.tabs.find((t) => t.id === s.activeTabId)?.capabilityId : undefined,
  )
  const page = useCapabilities((s) => (activeCapability ? s.pages[activeCapability] : undefined))
  const { capability, draftKey } = codexHostComposerDraft(
    workspaceRef,
    sessionId,
    page,
    pinnedSessionId !== undefined,
  )
  const sourceDraft = useCodexHostSessionStore((state) => state.drafts[draftKey]) ?? EMPTY_DRAFT
  const { text: draft, images } = sourceDraft
  const updateDraft = useCodexHostSessionStore((state) => state.updateDraft)
  const setDraft = useCallback(
    (text: string) =>
      updateDraft(draftKey, (current) => ({ ...current, text }), workspaceRef.endpointId),
    [updateDraft, draftKey, workspaceRef.endpointId],
  )
  const setImages = useCallback(
    (change: (images: TransientImageAttachment[]) => TransientImageAttachment[]) =>
      updateDraft(
        draftKey,
        (current) => ({ ...current, images: change(current.images) }),
        workspaceRef.endpointId,
      ),
    [updateDraft, draftKey, workspaceRef.endpointId],
  )

  const pendingAction = useCodexHostSessionStore((state) => state.pendingActions[draftKey])
  const localSends = useCodexHostSessionStore((state) => state.localSends[draftKey])
  const busy = Boolean(pendingAction)
  const [error, setError] = useState<string | { questionKey: string; message: string } | null>(null)
  const questionError = typeof error === 'string' ? null : error
  const [consent, setConsent] = useState<null | {
    draft: typeof sourceDraft
    mounted: AgentMountedResource[]
    harness: CodexHostSessionHarness
    pending: typeof pendingChoice
    choice: typeof choice
  }>(null)
  useEffect(() => {
    setConsent(null)
    setError(null)
  }, [selection])
  const machineName = entry?.data?.machineName ?? workspaceRef.endpointName ?? 'CodexHost'
  const session = entry?.data?.sessions.find((item) => item.id === sessionId) ?? view?.session
  const handoffSourceId = session?.handoff?.sourceId
  // Subscribe to the predecessor snapshot so an unfinished handed-off segment can re-handoff or return.
  const handoffSourceView = useCodexHostSessionStore((state) =>
    handoffSourceId ? state.views[handoffSourceId] : undefined,
  )
  const handoffSourceError = useCodexHostSessionStore((state) =>
    handoffSourceId ? state.viewErrors[handoffSourceId] : undefined,
  )
  const handoffSourceRestoring = useCodexHostSessionStore((state) =>
    handoffSourceId ? state.restoring[handoffSourceId] : undefined,
  )
  // Re-render when predecessor busy flags clear so consecutive switching unlocks immediately.
  useCodexHostSessionStore((state) =>
    handoffSourceId
      ? Boolean(
          state.pendingActions[handoffSourceId] ||
          state.handoffs[handoffSourceId] ||
          state.held[handoffSourceId] ||
          state.awaitingRead[handoffSourceId] ||
          state.outboxes[handoffSourceId]?.dispatchId ||
          state.outboxes[handoffSourceId]?.replacement ||
          ['pending', 'unknown'].includes(state.steering[handoffSourceId]?.status ?? ''),
        )
      : false,
  )
  const loadedPivotSource = useRef<string | null>(null)
  const needsPivotSource = Boolean(
    sessionId &&
    handoffSourceId &&
    link === 'online' &&
    view &&
    !view.turns.some((turn) => turn.state === 'completed') &&
    (!handoffSourceView || handoffSourceView.historyIncomplete) &&
    !handoffSourceError &&
    !handoffSourceRestoring,
  )
  useEffect(() => {
    if (!needsPivotSource || !handoffSourceId) {
      loadedPivotSource.current = null
      return
    }
    const key = JSON.stringify([sessionId, handoffSourceId])
    if (loadedPivotSource.current === key) return
    loadedPivotSource.current = key
    void useCodexHostSessionStore.getState().loadSession(handoffSourceId, false)
  }, [needsPivotSource, sessionId, handoffSourceId])
  const lastTurn = view?.turns.at(-1)
  // A fast Host may already be done in the first snapshot. The receipt binds
  // the composer to its exact turn before that read, including a new session.
  const acceptedTurn = localSends?.findLast((send) => send.turnId)?.turnId
  const suggestionTurn = view?.activeTurnId ?? acceptedTurn ?? lastTurn?.id
  const stopping = lastTurn?.state === 'stopping' || pendingAction?.kind === 'stop'
  const active =
    Boolean(view?.activeTurnId) || (lastTurn ? ACTIVE_STATES.has(lastTurn.state) : false)
  const awaitingRead = useCodexHostSessionStore((state) => state.awaitingRead[draftKey])
  const held = useCodexHostSessionStore((state) => state.held[draftKey])
  // The stream may connect before loadWorkspace establishes the selection.
  // Until then isCurrent() would silently discard the first submit.
  const restoring =
    useCodexHostSessionStore((state) => sessionId && state.restoring[sessionId]) ||
    (link === 'online' && !entry)
  const schedule = useCodexHostSessionStore((state) => state.retries[workspaceRef.endpointId])
  const localOffline = useCodexHostSessionStore(
    (state) => state.localOffline[workspaceRef.endpointId],
  )
  const connected = link === 'online' && !restoring
  const probe = probeError
    ? 'failed'
    : connected && (probing || !external)
      ? 'loading'
      : external
        ? 'done'
        : 'idle'
  const { draftChoice, harness, acknowledged, options, defaults } = hostDraftSelection(
    workspaceRef,
    choice,
    generation,
    external,
    { orders, connected, probe },
  )
  const queue = useCodexHostSessionStore((state) =>
    sessionId ? state.outboxes[sessionId] : undefined,
  )
  const updateQueue = useCodexHostSessionStore((state) => state.updateOutbox)
  const canStartNew = sessionId ? canStartNewHostSession(sessionId, workspaceRef) : false
  const activePendingHarness =
    sessionId &&
    pendingChoice &&
    pendingChoice.path === workspaceRef.path &&
    pendingChoice.id !== session?.harness
      ? pendingChoice
      : undefined
  const pendingAcknowledged = activePendingHarness?.acknowledgedGeneration === generation
  const targetCreateHarness = activePendingHarness ? activePendingHarness.id : harness
  const targetCreateAcknowledged = activePendingHarness ? pendingAcknowledged : acknowledged
  const enqueue = Boolean(
    sessionId && !activePendingHarness && shouldEnqueue(active, queue?.items, queue?.pauseReason),
  )
  const changeQueuedMessage = useCodexHostSessionStore((state) => state.changeQueuedMessage)
  const canSend =
    !attachmentWarning(sourceDraft) &&
    (!activePendingHarness ||
      canStartNew ||
      canStartNewHostSession(sessionId!, workspaceRef, { beforeConsent: true })) &&
    ((sessionId && !activePendingHarness) ||
      options.some(
        (option) =>
          option.id === targetCreateHarness &&
          option.ready &&
          (option.id === 'codex' || !probing) &&
          (option.verified || targetCreateAcknowledged),
      )) &&
    connected &&
    (!handoff || (handoff.phase === 'reserved' && active && enqueue)) &&
    !held &&
    !viewError &&
    (!enqueue || (entry?.data?.chatEnabled && !viewError && !stopping)) &&
    !busy &&
    !session?.archivedAt &&
    !view?.session.archivedAt &&
    !view?.removed
  const imageHarness = activePendingHarness?.id ?? (sessionId ? session?.harness : harness)
  const imagesUnavailable =
    imageHarness && !CODEXHOST_IMAGE_HARNESSES.includes(imageHarness)
      ? '这个远端 AI 暂不支持发送图片'
      : undefined
  const imageScope =
    'codexhost:' + workspaceRefKey(workspaceRef) + ':' + (sessionId ?? dedicated?.key ?? 'new')

  const mounted = useCodexHostSessionStore((state) => state.terminalMounts[draftKey]) ?? NO_MOUNTS
  const terminals = useRemoteTerminalMounts({
    ...hostTerminalTarget(workspaceRef, sessionId, isCurrent, draftKey),
    mounted,
    draft,
    getDraft: () => useCodexHostSessionStore.getState().drafts[draftKey]?.text ?? '',
    setDraft,
    inputRef,
  })

  const send = async (chatConfirmed = false): Promise<void> => {
    const store = useCodexHostSessionStore.getState()
    if (!isCurrent() || store.links[workspaceRef.endpointId] !== 'online') return
    if (
      (store.handoffs[draftKey] &&
        !(store.handoffs[draftKey]?.phase === 'reserved' && active && enqueue)) ||
      store.viewErrors[draftKey] ||
      store.held[draftKey] ||
      store.restoring[draftKey] ||
      store.pendingActions[draftKey] ||
      (!sessionId && store.draftHarness[workspaceKey] !== choice) ||
      (sessionId && store.pendingHarnesses[sessionId] !== pendingChoice) ||
      (activePendingHarness &&
        !canStartNewHostSession(sessionId!, workspaceRef, { beforeConsent: true })) ||
      useSettingsStore.getState().settings.permissionMode !== permission.permissionMode ||
      (store.drafts[draftKey] ?? EMPTY_DRAFT) !== sourceDraft ||
      (store.terminalMounts[draftKey] ?? NO_MOUNTS) !== mounted
    )
      return
    const original = hostDraftText(sourceDraft, mounted)
    const message = dedicated ? boundMessage(original, sessionId ?? '', workspaceRef) : original
    const problem = remoteReferenceError(message, mounted, workspaceKey, 'codexhost')
    if (problem) {
      setError(problem)
      return
    }
    const attached = images
    if ((!message && attached.length === 0) || !canSend) return
    if (imageImportBlockReason(imageScope) || (attached.length && imagesUnavailable)) return
    if (activeCapability && !entry?.data?.chatEnabled) {
      setError('请在右栏开启远程对话后再发送')
      return
    }
    if (page?.pending) return
    if (!fullAccess && !chatConfirmed && !entry?.data?.chatEnabled) {
      setConsent({
        draft: sourceDraft,
        mounted,
        harness: targetCreateHarness,
        pending: pendingChoice,
        choice,
      })
      return
    }
    if (sessionId && enqueue) {
      try {
        enqueueCodexHostMessage(
          sessionId,
          original,
          attached,
          view,
          sourceDraft,
          undefined,
          message,
        )
        setError(null)
      } catch (error) {
        setError(error instanceof Error ? error.message : String(error))
      }
      return
    }
    const withImages = attached.length > 0 ? { images: attached } : {}
    const finish = store.beginAction(draftKey)
    if (!finish) return
    const submitting = useCodexHostSessionStore.getState().pendingActions[draftKey]
    const initialSelection = codexHostWorkspaceEntry(store, workspaceRef)?.selectedSessionId
    const submission = store.submitDraft(draftKey, sourceDraft, imageScope, message)
    setError(null)
    let pruneSourceId: string | undefined
    try {
      const api = window.cclinkStudio.codexHostWorkspace
      // Sending the first message is the explicit user action. Merely viewing a machine never starts chat.
      if ((fullAccess || chatConfirmed) && !entry?.data?.chatEnabled) {
        const result = await api.setChatEnabled({
          machineId: workspaceRef.endpointId,
          enabled: true,
        })
        if (!result.success) throw new Error(result.error.message)
        if (!isCurrent()) return
        await store.loadWorkspace(workspaceRef)
        const latest = useCodexHostSessionStore.getState()
        if (
          !isCurrent() ||
          (!sessionId && latest.draftHarness[workspaceKey] !== choice) ||
          (sessionId && latest.pendingHarnesses[sessionId] !== pendingChoice) ||
          latest.pendingActions[draftKey] !== submitting ||
          latest.held[draftKey] ||
          latest.viewErrors[draftKey] ||
          latest.restoring[draftKey] ||
          latest.handoffs[draftKey] ||
          (latest.terminalMounts[draftKey] ?? NO_MOUNTS) !== mounted ||
          useSettingsStore.getState().settings.permissionMode !== permission.permissionMode ||
          (sessionId &&
            (latest.views[sessionId]?.epoch !== view?.epoch ||
              latest.views[sessionId]?.removed ||
              latest.views[sessionId]?.session.archivedAt)) ||
          (activePendingHarness &&
            !canStartNewHostSession(sessionId!, workspaceRef, { submitting })) ||
          latest.drafts[draftKey] !== undefined ||
          imageImportBlockReason(imageScope)
        )
          return
        if (
          latest.links[workspaceRef.endpointId] !== 'online' ||
          !codexHostWorkspaceEntry(latest, workspaceRef)?.data?.chatEnabled
        )
          throw new Error('对话授权尚未确认，草稿已保留')
      }
      if (sessionId && !activePendingHarness) {
        const canConfirm = () => {
          const latest = useCodexHostSessionStore.getState()
          return (
            isCurrent() &&
            !imageImportBlockReason(imageScope) &&
            !latest.drafts[draftKey] &&
            latest.links[workspaceRef.endpointId] === 'online' &&
            Boolean(latest.workspaces[workspaceRefKey(workspaceRef)!]?.data?.chatEnabled) &&
            latest.views[sessionId]?.epoch === view?.epoch &&
            !latest.views[sessionId]?.removed &&
            !latest.views[sessionId]?.session.archivedAt
          )
        }
        const result = await sendToCodexHostSession(
          sessionId,
          message,
          attached,
          canConfirm,
          undefined,
          submission.terminalMounts,
        )
        if (!result.success && result.error.code === 'BUSY' && !result.error.pendingMessageId) {
          // Another client started a turn meanwhile: send after it, not into it.
          await store.loadSession(sessionId, true)
          if (!isCurrent()) return
          const current = useCodexHostSessionStore.getState()
          const latest = current.views[sessionId]
          const competing = latest?.activeTurnId ?? latest?.turns.at(-1)?.id
          const unconfirmed =
            !latest ||
            current.viewErrors[sessionId] ||
            current.restoring[sessionId] ||
            !competing ||
            competing === lastTurn?.id
          enqueueCodexHostMessage(
            sessionId,
            original,
            attached,
            unconfirmed ? view : latest,
            undefined,
            submission.terminalMounts,
            message,
          )
          submission.cancel()
          if (
            current.held[sessionId] ||
            (latest?.epoch !== view?.epoch &&
              !latest?.turns.some((t) => t.id === lastTurn?.id && t.state === 'completed'))
          ) {
            store.updateOutbox(sessionId, (box) => ({
              ...box,
              pauseReason: box.pauseReason ?? '未确认远端新轮次，请刷新会话并核对后继续',
            }))
            return
          }
          if (unconfirmed) return waitForBusyTurn(sessionId)
          // Changing the side selection does not cancel the original queue. A workspace
          // switch, on the other hand, must wait for a fresh read on return.
          const head = useCodexHostSessionStore.getState().outboxes[sessionId]?.items[0]
          queueMicrotask(() => {
            const state = useCodexHostSessionStore.getState()
            if (
              head &&
              state.outboxes[sessionId]?.items[0] === head &&
              isWorkspaceTargetCurrent(selection)
            )
              void state.advance(sessionId)
          })
          return
        }
        if (!result.success && result.error.pendingMessageId) {
          submission.cancel()
          store.hold(sessionId, {
            messageId: result.error.pendingMessageId,
            submitted: sourceDraft,
          })
          await store.loadSession(sessionId, true)
          return
        }
        if (!result.success) throw new Error(result.error.message)
        submission.accept(
          sessionId,
          result.value.turnId,
          workspaceRefKey(workspaceRef) ?? undefined,
        )
        await store.readAfterSend(sessionId)
      } else {
        const draftModel = (activePendingHarness ?? draftChoice)?.model
        const result = await withHostTerminals(
          draftKey,
          workspaceKey,
          message,
          submission.terminalMounts,
          isCurrent,
          (terminals) =>
            api.createSession({
              ref: workspaceRef,
              harness: targetCreateHarness,
              ...(capability ? { capability } : {}),
              ...(draftModel ? { model: draftModel } : {}),
              text: message,
              ...withImages,
              ...terminals,
            }),
        )
        if (
          capability &&
          result.success &&
          isWorkspaceTargetCurrent(selection) &&
          useCapabilities.getState().pages[capability.capabilityId]?.instance === page?.instance
        )
          rememberSession(capability.capabilityId, capability.mode, result.value.id)
        // Bind the workspace draft independently of the side selection. A late receipt
        // cannot switch a newer selection or take over subsequent unsent input.
        const createdId = result.success ? result.value.id : result.error.createdSessionId
        const current = useCodexHostSessionStore.getState()
        const stillOwnsDraft =
          current.pendingActions[draftKey] === submitting &&
          (sessionId
            ? current.pendingHarnesses[sessionId] === activePendingHarness &&
              canStartNewHostSession(sessionId, workspaceRef, { submitting })
            : current.draftHarness[workspaceKey] === choice)
        const consumed =
          createdId &&
          createdId !== sessionId &&
          stillOwnsDraft &&
          !current.drafts[draftKey] &&
          !imageImportBlockReason(imageScope)
        const bind = !dedicated && consumed && isWorkspaceTargetCurrent(selection) && stillBound()
        const selectCreated =
          (!capability ||
            useCapabilities.getState().pages[capability.capabilityId]?.mode === capability.mode) &&
          bind &&
          isCurrent() &&
          initialSelection === sessionId &&
          codexHostWorkspaceEntry(current, workspaceRef)?.selectedSessionId === sessionId
        if (createdId && stillOwnsDraft) {
          useCodexHostSessionStore.setState((s) => ({
            draftMachines: { ...s.draftMachines, [createdId]: workspaceRef.endpointId },
          }))
        }
        if (createdId && dedicated) {
          if (
            result.success &&
            (result.value.workspacePath !== workspaceRef.path ||
              result.value.machineId !== workspaceRef.endpointId)
          )
            throw Error('远程会话不属于当前项目，请核对发送结果')
          const mapped = localStorage.getItem(dedicated.key)
          if (mapped === sessionId) {
            localStorage.setItem(dedicated.key, createdId)
            const nextDraft = current.drafts[draftKey]
            if (nextDraft && !current.drafts[createdId]) {
              store.updateDraft(createdId, () => nextDraft)
              store.updateDraft(draftKey, () => EMPTY_DRAFT)
            }
            if (binding?.promotion)
              void store
                .updateSession({ sessionId: createdId, title: dedicated.title })
                .catch((error) => {
                  if (isCurrent()) setError(String(error))
                })
            // Re-entry may own a different mount. Only its own verification can select the receipt.
            const activeBinding = useBoundTab.getState()
            if (
              activeBinding?.remote?.key === dedicated.key &&
              activeBinding.phase !== 'left' &&
              activeBinding.current()
            )
              activeBinding.retry()
          }
        }
        if (createdId) store.moveTerminalMounts(draftKey, createdId, submission.terminalMounts)
        // A receipt can consume the submitted choice even if its tab is no longer active.
        if (consumed) {
          if (sessionId) {
            clearPendingHostHarness(sessionId)
          } else if (draftChoice) {
            const draftHarness = { ...current.draftHarness }
            delete draftHarness[workspaceKey]
            useCodexHostSessionStore.setState({ draftHarness })
          }
        }
        if (bind)
          useTabStore.getState().rebindRemoteSession(workspaceRef, sessionId, createdId, tabId)
        if (!result.success) {
          const created = result.error.createdSessionId
          if (created) {
            if (result.error.pendingMessageId) {
              submission.cancel()
              store.hold(created, {
                messageId: result.error.pendingMessageId,
                submitted: sourceDraft,
              })
            } else submission.restore(created)
            if (selectCreated) store.select(workspaceRef, created)
            await store.loadWorkspace(workspaceRef, true)
            return
          }
          if (result.error.code === 'THREAD_UNKNOWN') {
            store.hold(draftKey, { messageId: '', submitted: sourceDraft })
            submission.cancel()
            await store.loadWorkspace(workspaceRef)
            return
          }
          throw new Error(result.error.message)
        }
        submission.accept(
          result.value.id,
          result.value.turnId,
          workspaceRefKey(workspaceRef) ?? undefined,
        )
        if (sessionId && stillOwnsDraft && !consumed && isCurrent())
          useToastStore
            .getState()
            .show('新会话已发送，原会话仍有草稿或图片，已保留在列表中', 'info')
        if (selectCreated) store.select(workspaceRef, result.value.id, true)
        else if (bind) void store.readAfterSend(result.value.id)
        await store.loadWorkspace(workspaceRef, true)
        if (bind && sessionId && isWorkspaceTargetCurrent(selection)) {
          const latest = useCodexHostSessionStore.getState().views[sessionId]
          if (latest?.epoch === view?.epoch && latest?.turns.at(-1)?.id === view?.turns.at(-1)?.id)
            pruneSourceId = sessionId
        }
      }
    } catch (sendError) {
      if (
        sendError instanceof HostReceiptMissing &&
        useCodexHostSessionStore.getState().pendingActions[draftKey] === submitting
      ) {
        submission.cancel()
        store.hold(draftKey, { messageId: '', submitted: sourceDraft })
      }
      if (isCurrent()) setError(sendError instanceof Error ? sendError.message : String(sendError))
    } finally {
      submission.restore()
      finish()
      if (pruneSourceId) pruneSupersededUnfinishedSession(pruneSourceId, workspaceRef)
    }
  }

  const stop = async (): Promise<void> => {
    if (!sessionId || !isCurrent()) return
    setError(null)
    if (!view?.activeTurnId || !view.epoch) return setError('原任务状态待核对，请刷新会话')
    try {
      await stopCodexHost({
        ref: workspaceRef,
        sessionId,
        turnId: view.activeTurnId,
        epoch: view.epoch,
      })
    } catch (error) {
      if (isCurrent()) setError(error instanceof Error ? error.message : String(error))
    }
  }

  // Facts only, as ADR 0045 §8 allows: no titles, messages, commands, paths or tokens.
  const diagnostics = useConversationDiagnostics(draftKey, () => {
    const agentReport = [
      '# CCLink Studio CodexHost 对话诊断日志',
      '',
      '- 连接状态：' + link,
      '- 对话授权：' + (entry?.data?.chatEnabled ? '已开启' : '未开启'),
      '- 权限模式：' + (view?.approval?.mode ?? '未读取'),
      '- 当前轮由本端发起：' + (view?.approval?.owned ? '是' : '未确认'),
      '- 审批处理：' + (view?.approval?.outcome ?? '无记录'),
      '- AI：' + (session?.harness ?? (sessionId ? '未知' : harness + '（新会话）')),
      '- 已读取轮次：' + (view?.turns.length ?? 0),
      '- 最后一轮状态：' + (lastTurn?.state ?? '无'),
      '- 待处理交互：' + (view?.interactions.length ?? 0),
      '- 排队消息：' + (queue?.items.length ?? 0),
      '- 会话读取：' + (viewError ? '失败' : view ? '正常' : '未读取'),
    ].join('\n')
    return { agentReport }
  })

  const select = (id: string) =>
    useCodexHostSessionStore.getState().select(workspaceRef, id || null)
  const currentName =
    session?.harnessName ??
    (session &&
      (Object.hasOwn(CODEXHOST_HARNESS_LABEL, session.harness)
        ? CODEXHOST_HARNESS_LABEL[session.harness]
        : session.harness))
  const notices: ProjectSession['notices'] = recoveryNotice(sourceDraft, () =>
    updateDraft(draftKey, ({ text, images }) => ({ text, images })),
  )
  if (!sessionId && !draftChoice && defaults.notice)
    notices.push({
      id: 'runtime-default',
      tone: probe === 'loading' ? 'info' : 'warning',
      title: defaults.notice,
    })
  const currentSwitchView = () =>
    isCurrent() && (!tabId || useTabStore.getState().activeTabId === tabId)
  const openSegment = (id: string) => {
    if (!currentSwitchView()) return
    if (pinnedSessionId !== undefined) openRemoteConversationInWorkbench(id, workspaceRef)
    else {
      const target = captureActiveWorkspaceTarget()
      select(id)
      scheduleAgentComposerFocus({
        shouldFocus: () =>
          isWorkspaceTargetCurrent(target) &&
          codexHostWorkspaceEntry(useCodexHostSessionStore.getState(), workspaceRef)
            ?.selectedSessionId === id,
      })
    }
  }
  const selectedAI = activePendingHarness?.id ?? session?.harness ?? harness
  const rawSwitchReason = sessionId ? switchBlock(sessionId, workspaceRef) : undefined
  const handoffPivot = sessionId ? resolveHandoffPivot(sessionId, workspaceRef) : undefined
  const switchReason =
    handoffPivot?.kind === 'ready'
      ? undefined
      : handoffPivot?.kind === 'loading'
        ? '正在核对前段会话状态…'
        : handoffPivot?.kind === 'blocked'
          ? handoffPivot.reason
          : rawSwitchReason
  const returnTarget = handoffPivot?.kind === 'ready' ? handoffPivot.sourceHarness : undefined
  const allowSwitch = sessionId && supported && Object.hasOwn(CODEXHOST_HARNESS_LABEL, selectedAI)
  const selectedName =
    options.find((option) => option.id === selectedAI)?.name ??
    (activePendingHarness
      ? activePendingHarness.name
      : Object.hasOwn(CODEXHOST_HARNESS_LABEL, selectedAI)
        ? CODEXHOST_HARNESS_LABEL[selectedAI]!
        : selectedAI)
  const proposeHandoff = (
    target: CodexHostHandoffInput['target'],
  ): HostHandoffProposal | undefined => {
    if (
      !sessionId ||
      !connected ||
      probing ||
      !allowSwitch ||
      target === selectedAI ||
      !options.some((option) => option.id === target && option.ready)
    )
      return
    const currentPivot = resolveHandoffPivot(sessionId, workspaceRef)
    if (currentPivot?.kind === 'ready') {
      if (target === currentPivot.sourceHarness) {
        return {
          kind: 'return',
          sessionId,
          sourceId: currentPivot.sourceId,
          target,
        }
      }
      return {
        kind: 'handoff',
        schedule: false,
        reusedSource: { harness: currentPivot.sourceHarness },
        input: {
          ref: workspaceRef,
          sessionId: currentPivot.sourceId,
          turnId: currentPivot.sourceTurnId,
          epoch: currentPivot.sourceEpoch,
          completedTurnId: currentPivot.completedTurnId,
          target,
        },
      }
    }
    if (currentPivot || switchBlock(sessionId, workspaceRef)) return
    if (!view?.epoch || !lastTurn) return
    const completedTurnId = active
      ? lastTurn.id
      : view.turns.findLast((turn) => turn.state === 'completed')?.id
    if (!completedTurnId) return
    return {
      kind: 'handoff',
      schedule: active,
      input: {
        ref: workspaceRef,
        sessionId,
        turnId: lastTurn.id,
        epoch: view.epoch,
        completedTurnId,
        target,
      },
    }
  }
  const confirmHandoff = (proposal: HostHandoffProposal) => {
    const target = proposal.kind === 'return' ? proposal.target : proposal.input.target
    const latest = proposeHandoff(target)
    if (!latest || !sameProposal(proposal, latest)) {
      setError(switchReason ?? '轮次已变化，请重新选择交接点')
      return
    }
    if (proposal.kind === 'return') {
      const ok = returnToHandoffSource({
        ref: workspaceRef,
        sessionId: proposal.sessionId,
        sourceId: proposal.sourceId,
        current: currentSwitchView,
        open: openSegment,
      })
      if (!ok) setError(switchReason ?? '前段会话状态已变化，请重新核对')
      return
    }
    void requestHostSwitch(proposal.input, currentSwitchView, openSegment, sessionId!)
  }
  const selectNewSessionAI = (chosen: CodexHostHarnessOption, confirmed: boolean) => {
    const option = options.find((item) => item.id === chosen.id && item.ready)
    if (
      !option ||
      sessionId ||
      !isCurrent() ||
      useCodexHostSessionStore.getState().pendingActions[draftKey]
    )
      return
    useCodexHostSessionStore.setState((state) => ({
      draftHarness: {
        ...state.draftHarness,
        [workspaceKey]: {
          id: option.id,
          ...(option.id === draftChoice?.id ? { model: draftChoice.model } : {}),
          path: workspaceRef.path,
          acknowledgedGeneration: confirmed ? generation : undefined,
        },
      },
    }))
  }
  const startNewWithAI = (chosen: CodexHostHarnessOption, confirmed: boolean) => {
    const option = options.find((item) => item.id === chosen.id && item.ready)
    if (!option || !sessionId || !connected || probing || !currentSwitchView()) return
    const keepAck =
      confirmed ||
      (activePendingHarness && option.id === activePendingHarness.id && pendingAcknowledged) ||
      (option.id === harness && acknowledged)
    const staged = stagePendingHostHarness({
      ref: workspaceRef,
      sessionId,
      option,
      acknowledgedGeneration: keepAck ? generation : undefined,
      canSwitch: () =>
        currentSwitchView() &&
        (pinnedSessionId === undefined ||
          sameWorkspaceIdentity(workspaceRef, currentTabWorkspace())),
    })
    if (staged) {
      const target = captureActiveWorkspaceTarget()
      scheduleAgentComposerFocus({
        shouldFocus: () =>
          isWorkspaceTargetCurrent(target) &&
          (pinnedSessionId !== undefined
            ? useTabStore.getState().activeTabId === tabId
            : codexHostWorkspaceEntry(useCodexHostSessionStore.getState(), workspaceRef)
                ?.selectedSessionId === sessionId),
      })
      return
    }
    if (!canStartNewHostSession(sessionId, workspaceRef))
      setError(switchBlock(sessionId, workspaceRef) ?? '会话状态已变化，请重新选择')
  }
  if (
    (!sessionId || activePendingHarness) &&
    connected &&
    !targetCreateAcknowledged &&
    options.some((option) => option.id === targetCreateHarness && option.ready && !option.verified)
  )
    notices.push({
      id: 'unverified-ai',
      tone: 'warning',
      title: selectedName + ' 未经 Studio 验证，请在算力位中重新确认后再发送。',
    })
  if (activePendingHarness && sessionId)
    notices.push({
      id: 'pending-harness',
      tone: 'info',
      title:
        '已切至 ' + selectedName + '，下次发送将由 ' + selectedName + ' 执行并收起当前中断记录',
      actions: [
        {
          id: 'cancel-pending-harness',
          label: '恢复 ' + (currentName || '原 AI'),
          onInvoke: () => {
            const latest = useCodexHostSessionStore.getState()
            if (
              !latest.pendingActions[sessionId] &&
              latest.pendingHarnesses[sessionId] === activePendingHarness
            )
              clearPendingHostHarness(sessionId)
          },
        },
      ],
    })
  if (session?.handoffUnavailable)
    notices.push({
      id: 'missing-segment',
      tone: 'info',
      title: session.handoffSourceDeleted
        ? '原段已删除，只能从当前段已完成的轮次交接。'
        : '原段不可见或尚未加载，可刷新远端算力位或在项目会话中加载更早记录。',
    })
  if (handoff && sessionId) {
    const name = CODEXHOST_HARNESS_LABEL[handoff.input.target]
    notices.push(
      handoff.phase === 'reserved'
        ? {
            id: 'handoff',
            tone: 'info',
            title: '已预约本轮成功结束后切换至 ' + name + '，队列暂停在原段',
            actions: [
              {
                id: 'cancel-switch',
                label: '取消预约',
                onInvoke: () => cancelHostSwitch(sessionId),
              },
            ],
          }
        : handoff.phase === 'sending'
          ? { id: 'handoff', tone: 'info', title: '正在交接至 ' + name + '，草稿不会发出' }
          : {
              id: 'handoff',
              tone: 'warning',
              title: '交接回执未知，原稿已保留，请核对结果',
              actions: [
                {
                  id: 'reconcile',
                  label: '核对交接结果',
                  disabled: !connected || busy,
                  onInvoke: () =>
                    void reconcileHostSwitch(sessionId, currentSwitchView, openSegment),
                },
              ],
            },
    )
  }
  const steering = useCodexHostSessionStore((state) =>
    sessionId ? state.steering[sessionId] : undefined,
  )
  const target = sessionId
    ? {
        kind: 'codexhost-thread' as const,
        workspaceKey: workspaceRefKey(workspaceRef)!,
        sessionId,
        turnId: view?.activeTurnId,
        epoch: view?.epoch,
      }
    : undefined
  const externalAgent = session?.harness !== 'codex'
  if (
    steering &&
    (steering.status !== 'received' ||
      view?.activeTurnId === (steering.replacementTurnId ?? steering.turnId))
  )
    notices.push({
      id: 'steer',
      tone: steering.error ? 'warning' : 'info',
      title:
        steering.error ??
        (steering.status === 'pending'
          ? '改变方向 · 等待远端接收'
          : steering.replacementTurnId
            ? '已停止原任务，正在按新指令执行'
            : '补充当前任务 · 已接收'),
      ...(steering.status === 'pending' || (steering.error && draft.trim() !== steering.content)
        ? {
            // After a failure this notice can be the only copy of the text, so keep all of it.
            detail:
              steering.status === 'pending'
                ? messageSummary(steering.content)
                : userCopyText(steering.content),
          }
        : {}),
    })
  if (held) {
    const resolve = (retry: boolean) => {
      if (
        !isCurrent() ||
        (retry &&
          !held.unsent &&
          !window.confirm(
            held.submitted
              ? '原消息可能已送达。再次发送可能导致重复执行，仍要恢复为待发送内容吗？'
              : '原消息可能已送达。再次发送可能导致重复执行，仍要解除暂停吗？',
          ))
      )
        return
      void useCodexHostSessionStore
        .getState()
        .resolveHeld(draftKey, held, retry)
        .catch((e) => {
          if (isCurrent()) setError(String(e))
        })
    }
    notices.push({
      id: 'delivery',
      tone: 'warning',
      title: held.unsent
        ? '首句未发送，请移走当前草稿后取回原稿'
        : sessionId
          ? '送达待核对，后续发送已暂停'
          : '创建会话或首句送达待核对，请先查看会话列表。',
      detail: [
        messageSummary(held.submitted?.text ?? '').slice(0, 300),
        attachmentWarning(held.submitted),
        held.submitted?.images.length ? held.submitted.images.length + ' 张图片' : '',
      ]
        .filter(Boolean)
        .join(' · '),
      actions: [
        {
          id: 'check',
          label: sessionId ? '核对原会话' : '刷新列表',
          disabled: !connected,
          onInvoke: () =>
            void (sessionId
              ? useCodexHostSessionStore.getState().loadSession(sessionId, true)
              : useCodexHostSessionStore.getState().loadWorkspace(workspaceRef)),
        },
        ...(held.unsent
          ? [{ id: 'discard', label: '放弃原稿', onInvoke: () => resolve(false) }]
          : [{ id: 'seen', label: '已在远端看到', onInvoke: () => resolve(false) }]),
        {
          id: 'restore',
          label: held.queueId ? '恢复待发队列' : held.submitted ? '取回原稿' : '确认解除暂停',
          onInvoke: () => resolve(true),
        },
      ],
    })
  }
  if (viewError && sessionId && connected && !held)
    notices.push({
      id: 'retry-read',
      tone: 'warning',
      title: awaitingRead
        ? '远端已接收，正在同步回复。请只刷新会话。'
        : '暂时无法核对会话，草稿已保留。',
      actions: [
        {
          id: 'read',
          label: '刷新会话',
          onInvoke: () => void useCodexHostSessionStore.getState().loadSession(sessionId, true),
        },
      ],
    })
  const olderHistoryLoads = useRef(new Map<string, { inFlight: boolean; cooldownUntil: number }>())
  const canLoadOlderHistory = Boolean(
    view?.historyIncomplete && connected && !awaitingRead && !viewError && sessionId,
  )
  const loadOlderHistory = useCallback(() => {
    if (!canLoadOlderHistory || !sessionId) return
    const store = useCodexHostSessionStore.getState()
    if (
      !store.views[sessionId]?.historyIncomplete ||
      store.awaitingRead[sessionId] ||
      store.restoring[sessionId] ||
      store.links[workspaceRef.endpointId] !== 'online'
    )
      return
    const current = olderHistoryLoads.current.get(sessionId)
    if (current && (current.inFlight || Date.now() < current.cooldownUntil)) return
    olderHistoryLoads.current.set(sessionId, { inFlight: true, cooldownUntil: 0 })
    void store.loadSession(sessionId).finally(() => {
      const stillIncomplete =
        useCodexHostSessionStore.getState().views[sessionId]?.historyIncomplete === true
      olderHistoryLoads.current.set(sessionId, {
        inFlight: false,
        cooldownUntil: stillIncomplete ? Date.now() + 2000 : 0,
      })
    })
  }, [canLoadOlderHistory, sessionId, workspaceRef.endpointId])
  if (lastTurn?.state === 'running-elsewhere')
    notices.push({
      id: 'elsewhere',
      tone: 'info',
      title:
        '这一轮可能正在 ' +
        machineName +
        ' 的另一个程序里执行，内容会自动更新。结束后可以在这里继续。',
    })
  if (link === 'auth-failed' || link === 'identity-mismatch' || link === 'incompatible')
    notices.push({
      id: 'auth',
      tone: 'error',
      title:
        link === 'incompatible'
          ? '该入口不支持当前协议，请核对连接地址和 CodexHost 版本。'
          : link === 'identity-mismatch'
            ? machineName + ' 的身份已变化，已停止连接。'
            : machineName + ' 的登录凭据已失效。',
      actions: [
        {
          id: 'update',
          label: '前往 CodexHost 更新连接 ↗',
          onInvoke: () =>
            useAppPageStore.getState().openSettings('codexhost:' + workspaceRef.endpointId),
        },
      ],
    })
  if (link === 'offline' || link === 'reconnecting')
    notices.push({
      id: 'offline',
      tone: 'warning',
      title: localOffline
        ? '本机已断网，联网后自动恢复。草稿已保留。'
        : machineName +
          ' 的 CodexHost ' +
          LINK_TEXT[link] +
          '，草稿已保留。' +
          (schedule
            ? (schedule.limited ? '主机限流，' : '') +
              '下次检查 ' +
              new Date(schedule.at).toLocaleTimeString()
            : '正在检查连接。'),
      actions: [
        ...(!localOffline && !schedule?.limited
          ? [
              {
                id: 'retry',
                label: '立即检查',
                onInvoke: () =>
                  void checkHostNow(workspaceRef.endpointId).then((message) => {
                    if (message && isCurrent()) setError(message)
                  }),
              },
            ]
          : []),
        {
          id: 'manage',
          label: '排查连接 ↗',
          onInvoke: () =>
            useAppPageStore.getState().openSettings('codexhost:' + workspaceRef.endpointId),
        },
      ],
    })
  if (connected && entry?.data?.chatEnabled === false)
    notices.push({
      id: 'gate',
      tone: 'info',
      title: activeCapability
        ? '远程对话已关闭，请在主机设置中开启。'
        : fullAccess
          ? '完全访问已开启。发送消息将开启这台电脑的对话，命令和修改自动执行。'
          : '当前只能查看文件。发送第一句话时会请你确认开启这台电脑的对话。',
    })
  if (view?.removed)
    notices.push({
      id: 'removed',
      tone: 'warning',
      title: '该会话已在 CodexHost 端被删除',
      actions: [
        {
          id: 'forget',
          label: '清理 Studio 本地索引',
          onInvoke: async () => {
            const result = await window.cclinkStudio.codexHostWorkspace.forgetRemoved({
              sessionId: view.session.id,
            })
            if (!result.success) return setError(result.error.message)
            const store = useCodexHostSessionStore.getState()
            store.forgetView(view.session.id)
            if (
              store.workspaces[workspaceRefKey(workspaceRef)!]?.selectedSessionId ===
              view.session.id
            )
              select('')
            await store.loadWorkspace(workspaceRef)
          },
        },
      ],
    })
  if (view?.approval?.notice)
    notices.push({
      id: 'review',
      tone: view.approval.outcome === '审核通过' ? 'info' : 'warning',
      title: view.approval.notice,
    })
  if (notice?.closedApproval)
    notices.push({
      id: 'closed',
      tone: 'info',
      title: notice.closedApproval + ' · 远端已结束此审批，无需再次应答。',
    })
  for (const [id, message] of [
    ['workspace', entry?.error],
    ['view', viewError],
    ['send', typeof error === 'string' ? error : questionError?.message],
    ['probe', probeError],
  ])
    if (message) notices.push({ id: id!, tone: 'error', title: message })
  const turns = view?.turns
  const syncedIds = notice?.messageIds
  // Typing re-renders this panel; the messages only change with the session.
  const { projected, replies } = useMemo(() => {
    const replies = new Map<string, TurnReplies>()
    return {
      projected: projectTurns(
        turns ?? [],
        sessionId ?? '',
        workspaceRefKey(workspaceRef),
        syncedIds,
        replies,
        scope,
      ),
      replies,
    }
  }, [turns, sessionId, workspaceRef, syncedIds, scope])
  const previous = useHandoffTimeline(
    entry?.data?.sessions,
    sessionId,
    hasStream,
    openSegment,
    (items, id) =>
      projectTurns(
        items,
        id,
        workspaceKey,
        undefined,
        undefined,
        remoteScopes(workspaceRef).get(id),
      ),
  )
  const fork = options.find((o) => o.id === session?.harness)?.fork
  const blocked = useCodexHostSessionStore(() => view && hostBlock(workspaceRef, view, fork))
  // Avoid invalidating every rendered message when the composer changes. The
  // navigation callbacks capture this selection and check it against the live stores.
  const branches = useMemo(
    () =>
      hostBranches(
        workspaceRef,
        view,
        replies,
        projected.find((item) => item.kind === 'message')?.id,
        fork,
        currentSwitchView,
        openSegment,
      ),
    [
      workspaceRef,
      view,
      replies,
      projected,
      blocked,
      fork,
      selection,
      tabId,
      entry?.data?.sessions,
    ],
  )
  const timeline = [...previous, ...projected]
  const permissions: AgentPanelPermissionModel[] = []
  for (const interaction of view?.interactions ?? []) {
    const respond = async (
      actionId: string,
      answers?: Record<string, string[]>,
      kind: 'submit' | 'skip' = 'submit',
    ) => {
      if (!sessionId || busy || !isCurrent()) return
      if (
        answers &&
        Object.values(answers)
          .flat()
          .some((text) => parseMessageParts(text).refs.length)
      ) {
        setError('回答提问不支持引用，请先移除引用')
        return
      }
      const questionKey = answers ? card.question?.id : undefined
      const state = useCodexHostSessionStore.getState()
      if (questionKey && state.syncNotices[sessionId]?.questionReceipts?.[questionKey]) return
      const finish = state.beginAction(draftKey, kind, questionKey)
      if (!finish) return
      setError(null)
      const unsettle = questionKey ? undefined : settleHere(sessionId, [interaction])
      const reject = (message: string) => {
        unsettle?.()
        if (isCurrent()) setError(questionKey ? { questionKey, message } : message)
      }
      try {
        const result = await window.cclinkStudio.codexHostWorkspace.respond({
          sessionId,
          requestId: interaction.requestId,
          epoch: interaction.epoch,
          ...(questionKey && interaction.turnId ? { questionTurnId: interaction.turnId } : {}),
          actionId,
          answers,
        })
        if (!result.success) reject(result.error.message)
        else if (questionKey) {
          state.acknowledgeQuestion(sessionId, questionKey, kind)
          if (kind === 'skip' && isCurrent())
            useToastStore.getState().show('已跳过本次提问', 'info')
        }
        await state.loadSession(sessionId)
      } catch {
        reject('无法提交，请刷新会话后重试')
      } finally {
        finish()
      }
    }
    const card = projectInteraction(
      interaction,
      sessionId!,
      busy || !connected || !entry?.data?.chatEnabled,
      respond,
      {
        pendingKey: pendingAction?.questionKey,
        skipping: pendingAction?.kind === 'skip',
        receipts: notice?.questionReceipts,
        error: questionError,
        approval: view?.approval,
      },
    )
    if (card.question) timeline.push(card.question)
    if (card.permission) permissions.push(card.permission)
  }
  const facts: ProjectSession = {
    fileWorkspace: workspaceRef,
    terminalUnavailable: localOffline
      ? '本机断网'
      : restoring
        ? '核对会话中'
        : link !== 'online'
          ? '远程设备未在线'
          : viewError
            ? '会话加载失败，请刷新后重试'
            : view?.removed || session?.archivedAt
              ? '当前会话不可运行命令'
              : undefined,
    runtime: 'remote',
    context: { activeWorkspaceRef: workspaceRef },
    variant,
    timelineKey: JSON.stringify([workspaceRefKey(workspaceRef), sessionId ?? dedicated?.key]),
    onCompletionViewed:
      !restoring &&
      !viewError &&
      !view?.removed &&
      lastTurn?.state === 'completed' &&
      lastTurn.id === unreadTurn &&
      lastTurn.items.length &&
      projected.length
        ? markViewed
        : undefined,
    onReachTop: canLoadOlderHistory ? loadOlderHistory : undefined,
    title:
      remoteTitle(workspaceRef, scope) ??
      (binding?.promotion ? dedicated?.title : undefined) ??
      session?.title ??
      '新会话',
    relations: sessionId && (
      <CodexHostSessionRelations
        workspaceRef={workspaceRef}
        sessionId={sessionId}
        onOpen={openSegment}
      />
    ),
    workbenchSessionId: entry && !session?.archivedAt && !view?.removed ? sessionId : undefined,
    pinned: pinnedSessionId !== undefined,
    editTitle: session && {
      id: session.id,
      annotation: session.annotation,
      save: (title, annotation) =>
        void useCodexHostSessionStore
          .getState()
          .updateSession({ sessionId: session.id, title, annotation })
          .catch((saveError) =>
            setError(saveError instanceof Error ? saveError.message : String(saveError)),
          ),
    },
    status: {
      tone: connected
        ? held || viewError
          ? 'unavailable'
          : 'ready'
        : restoring || link === 'connecting' || link === 'checking'
          ? 'connecting'
          : 'unavailable',
      label: localOffline
        ? '本机断网'
        : restoring
          ? '核对会话中'
          : connected && held
            ? '待核对'
            : connected && viewError
              ? '会话读取失败'
              : LINK_TEXT[link],
      detail: '退出 Studio 不会停止远程任务。',
    },
    diagnostics,
    notices,
    permissions,
    timeline,
    submissions: localSends && {
      conversationId: draftKey,
      workspaceKey: workspaceRefKey(workspaceRef),
      items: localSends.flatMap((entry) =>
        entry.images === undefined || entry.projected ? [] : [entry],
      ),
    },
    input: {
      suggestionSource:
        sessionId &&
        suggestionTurn &&
        connected &&
        !held &&
        !viewError &&
        (active || acceptedTurn || lastTurn?.state === 'completed')
          ? {
              conversationId: sessionId,
              runId: suggestionTurn,
              runtime: 'codexhost',
              completed:
                !active &&
                !busy &&
                lastTurn?.id === suggestionTurn &&
                lastTurn.state === 'completed',
            }
          : undefined,
      textareaRef: inputRef,
      attachRemoteFiles: (paths, imageNames, current, onProgress) =>
        attachHostFiles(
          { ref: workspaceRef, machineName, draftKey, editor: () => inputRef.current },
          paths,
          imageNames,
          () => current() && isCurrent(),
          onProgress,
        ),
      draftKey,
      maxLength: MAX_CODEXHOST_MESSAGE_LENGTH,
      value: draft,
      hasContent: Boolean(
        draft.trim() || images.length || mounted.some((item) => item.ref.selectedText),
      ),
      onChange: (text) => {
        setDraft(text)
        terminals.onInput(text)
      },
      enhancements: terminals.enhancements,
      followUp: target
        ? {
            target,
            unavailable: (action) => codexHostSteerReason(target, action),
            onError: setError,
            steerSupported: true,
            restart: externalAgent ? 'possible' : undefined,
          }
        : undefined,
      queue:
        queue && sessionId
          ? {
              ...queue,
              items: held?.queueId
                ? queue.items.map((item) =>
                    item.id === held.queueId ? { ...item, needsReview: true } : item,
                  )
                : queue.items,
              ...queueGate({
                pauseReason: queue.pauseReason,
                offline: !hasStream,
                checking: !!(
                  restoring ||
                  awaitingRead ||
                  !entry?.data ||
                  !view ||
                  link === 'checking' ||
                  queue.busy ||
                  (queue.previousTurn && queue.previousTurn === lastTurn?.id)
                ),
                readFailed: !!viewError,
                running: active,
              }),
              sendNow: {
                mayStop: (id) => active && !!target && queuedSendMayStop(target, id),
                reason: (id) => {
                  const blocked = queueBlock(
                    queue.items,
                    queue.items.find((i) => i.id === id),
                  )
                  if (blocked) return blocked
                  if (
                    !connected ||
                    held ||
                    viewError ||
                    !target ||
                    !view ||
                    queue.epoch !== view.epoch
                  )
                    return '请先核对远端会话状态'
                  if (queue.items.some((item) => item.afterCancellation))
                    return '请先处理停止后执行的消息'
                  if (active) return codexHostSteerReason(target, 'supplement', id)
                  if (
                    steering?.status === 'pending' ||
                    (queue.previousTurn && queue.previousTurn === lastTurn?.id)
                  )
                    return '等待远端任务确认'
                  return null
                },
                send: (id) => {
                  if (!target || !isCurrent()) return
                  const store = useCodexHostSessionStore.getState()
                  if (active)
                    void steerCodexHost(target, 'supplement', id).catch((error) =>
                      setError(String(error)),
                    )
                  else void store.advance(sessionId, isCurrent, id)
                },
              },
              onEdit: (id) => changeQueuedMessage(sessionId, id, 'edit'),
              onRemove: (id) => changeQueuedMessage(sessionId, id, 'remove'),
              onPause: (pauseReason) => updateQueue(sessionId, (b) => ({ ...b, pauseReason })),
              onResume: () =>
                void useCodexHostSessionStore.getState().advance(sessionId, isCurrent),
            }
          : undefined,
      unavailable: held
        ? '先核对上一条消息，可以编辑下一条草稿'
        : restoring
          ? '正在核对原会话'
          : connected
            ? undefined
            : machineName + ' 的 CodexHost ' + LINK_TEXT[link] + '，暂不能发送',
      available: Boolean(
        canSend && !(steering?.status === 'pending' && steering.content === draft.trim()),
      ),
      running: active,
      stopping,
      imageContext: () => JSON.stringify([imageHarness, view?.epoch]),
      onSubmit: () => send(),
      images: {
        scope: imageScope,
        items: images,
        unavailableReason: imagesUnavailable ?? (!connected ? '设备未连接' : undefined),
        getImages: () =>
          (useCodexHostSessionStore.getState().drafts[draftKey] ?? EMPTY_DRAFT).images,
        accept: (added) => setImages((current) => [...current, ...added]),
        onRemove: (id) => setImages((current) => current.filter((image) => image.id !== id)),
      },
      onStop: stop,
      stopCapability: {
        state:
          connected &&
          view?.activeTurnId &&
          view.epoch &&
          !queue?.replacement &&
          !busy &&
          !queue?.dispatchId
            ? 'enabled'
            : 'disabled',
        reason: !connected
          ? '设备未连接'
          : queue?.replacement
            ? '正在等待原任务停止确认'
            : busy || queue?.dispatchId
              ? '正在等待上一条操作确认'
              : '尚未获得当前任务的停止标识',
      },
      toolbar: {
        ...permission,
        // A pending switch to another AI starts a new window; the old one no longer applies.
        contextUsage: activePendingHarness ? null : view?.contextUsage,
        onOpenResourceMenu: terminals.openMenu,
        activePermissionMode:
          active && view?.approval?.owned
            ? PERMISSION_MODE_OPTIONS.find((m) => m.value === view.approval?.mode)?.value
            : undefined,
        ...(() => {
          if (!selectedAI) return {}
          const modelCatalogKey = codexHostModelCatalogKey(workspaceRef, selectedAI)
          const isExistingModelTarget = Boolean(sessionId && !activePendingHarness)
          const switchingModel = pendingAction?.kind === 'model'
          const effectiveModelId = isExistingModelTarget
            ? (view?.effectiveModel ?? null)
            : ((activePendingHarness ?? draftChoice)?.model ?? null)
          const modelDisabledReason = !connected
            ? `${machineName} 未连接，暂不能切换模型`
            : busy && !switchingModel
              ? '正在等待上一条操作确认'
              : session?.archivedAt ||
                  view?.removed ||
                  (isExistingModelTarget && (!view || viewError))
                ? '当前会话不可切换模型'
                : isExistingModelTarget && !entry?.data?.chatEnabled
                  ? '请先允许在此主机对话后再切换模型'
                  : undefined
          const canFollowToolDefault: boolean | 'when-default-known' = isExistingModelTarget
            ? 'when-default-known'
            : true
          return {
            model: {
              catalogKey: modelCatalogKey,
              targetKey: draftKey,
              runtimeLabel: `${machineName} · ${activePendingHarness ? selectedName : currentName || selectedName}`,
              loadCatalog: (force?: boolean) =>
                loadCodexHostRuntimeModels(workspaceRef, selectedAI, force),
              effectiveModelId,
              effectiveModelLabel: isExistingModelTarget ? view?.resolvedModelLabel : undefined,
              running: active,
              canFollowToolDefault,
              isExistingSession: isExistingModelTarget,
              switching: switchingModel,
              disabled: Boolean(modelDisabledReason),
              disabledReason: modelDisabledReason,
              footerNote: '不修改远端 CLI 默认配置',
              onSelectConversationModel: async (modelId: string | null) => {
                const store = useCodexHostSessionStore.getState()
                if (
                  !isCurrent() ||
                  store.links[workspaceRef.endpointId] !== 'online' ||
                  store.pendingActions[draftKey] ||
                  modelDisabledReason
                )
                  return false
                if (!sessionId) {
                  if (store.draftHarness[workspaceKey] !== choice) return false
                  useCodexHostSessionStore.setState({
                    draftHarness: {
                      ...store.draftHarness,
                      [workspaceKey]: {
                        ...draftChoice,
                        id: selectedAI,
                        path: workspaceRef.path,
                        model: modelId ?? undefined,
                      },
                    },
                  })
                  return true
                }
                if (store.pendingHarnesses[sessionId] !== pendingChoice) return false
                if (activePendingHarness) {
                  useCodexHostSessionStore.setState({
                    pendingHarnesses: {
                      ...store.pendingHarnesses,
                      [sessionId]: { ...activePendingHarness, model: modelId ?? undefined },
                    },
                  })
                  return true
                }
                if (!modelId) return false
                return selectHostSessionModel(workspaceRef, sessionId, modelId, isCurrent)
              },
            },
          }
        })(),
        runtime: {
          label: activePendingHarness
            ? selectedName
            : currentName || (sessionId ? 'CodexHost' : selectedName),
          renderMenu: (close) => (
            <CodexHostSlotMenu
              key={JSON.stringify([
                sessionId,
                generation,
                permission.permissionMode,
                session?.handoff && [
                  view?.epoch,
                  lastTurn?.id,
                  handoffSourceView?.epoch,
                  handoffSourceView?.turns.at(-1)?.id,
                ],
              ])}
              mode={sessionId ? 'session' : 'new'}
              machineName={machineName}
              connected={connected}
              linkText={restoring ? '正在核对原会话' : LINK_TEXT[link]}
              options={options}
              machineId={workspaceRef.endpointId}
              probe={probe}
              probeError={probeError}
              selected={{
                id: selectedAI,
                name: activePendingHarness ? selectedName : currentName || selectedName,
              }}
              hostSupportsHandoff={supported}
              canSwitch={Boolean(allowSwitch)}
              canStartNew={canStartNew}
              originalHarness={activePendingHarness ? session?.harness : undefined}
              hasPreviousSegment={Boolean(session?.handoff)}
              returnTarget={returnTarget}
              blockReason={switchReason}
              running={active}
              fallback={
                handoffPivot?.kind === 'ready'
                  ? handoffPivot.sourceTurnId !== handoffPivot.completedTurnId
                  : !active && (lastTurn?.state === 'interrupted' || lastTurn?.state === 'failed')
              }
              handoff={handoff && { target: handoff.input.target, phase: handoff.phase }}
              needsAcknowledgement={(option) =>
                !option.verified &&
                !(
                  (activePendingHarness &&
                    option.id === activePendingHarness.id &&
                    pendingAcknowledged) ||
                  (option.id === harness && acknowledged)
                )
              }
              propose={proposeHandoff}
              onSelect={selectNewSessionAI}
              onStartNewSession={startNewWithAI}
              onHandoff={confirmHandoff}
              onCancelReservation={() => sessionId && cancelHostSwitch(sessionId)}
              onRefresh={() => {
                setProbeRequest({ refresh: true })
                if (selectedAI) {
                  useRuntimeModelStore
                    .getState()
                    .invalidate(codexHostModelCatalogKey(workspaceRef, selectedAI))
                }
                if (
                  handoffSourceId &&
                  view &&
                  !view.turns.some((turn) => turn.state === 'completed')
                ) {
                  loadedPivotSource.current = null
                  void useCodexHostSessionStore.getState().loadSession(handoffSourceId, false)
                }
              }}
              onOpenSettings={() =>
                useAppPageStore.getState().openSettings('codexhost:' + workspaceRef.endpointId)
              }
              close={close}
            />
          ),
        },
      },
    },
  }
  const panel = (
    <div className="chs-panel" data-codexhost-agent-panel={workspaceRef.endpointId}>
      <BranchProvider adapter={branches}>
        <ProjectConversation session={facts} />
      </BranchProvider>
      {consent &&
        consent.draft === sourceDraft &&
        consent.mounted === mounted &&
        consent.pending === pendingChoice &&
        consent.choice === choice &&
        consent.harness === targetCreateHarness && (
          <ChatConsentDialog
            machineName={machineName}
            onCancel={() => setConsent(null)}
            onConfirmed={() => {
              setConsent(null)
              return send(true)
            }}
          />
        )}
    </div>
  )
  return pinnedSessionId !== undefined ? (
    panel
  ) : (
    <RemoteBoundPanel sessionId={sessionId}>{panel}</RemoteBoundPanel>
  )
}

export function projectInteraction(
  interaction: CodexHostInteractionView,
  sessionId: string,
  disabled: boolean,
  respond: (actionId: string, answers?: Record<string, string[]>, kind?: 'submit' | 'skip') => void,
  feedback?: {
    pendingKey?: string
    skipping?: boolean
    receipts?: Record<string, 'skip' | 'submit'>
    error: { questionKey: string; message: string } | null
    approval?: { mode: string; protected?: boolean }
  },
): { question?: AgentPanelTimelineItem; permission?: AgentPanelPermissionModel } {
  if (!interaction.questions && feedback?.approval?.mode === 'full' && !feedback.approval.protected)
    return {}
  const id = hostInteractionKey(sessionId, interaction)
  const receipt = feedback?.receipts?.[id]
  // A Host choice-only required field cannot carry a free-form reply. Never pick a
  // listed option on behalf of the user or bypass the live question validation.
  const fields = interaction.questions
  const onSkip =
    fields?.length && fields.every((q) => q.freeText || q.optional)
      ? () =>
          respond(
            'answer',
            Object.fromEntries(fields.map((q) => [q.id, q.freeText ? [SKIP_QUESTION_REPLY] : []])),
            'skip',
          )
      : undefined
  const question = interaction.questions?.length
    ? {
        kind: 'question' as const,
        id,
        question: {
          id,
          title: (receipt ? '已回答 · ' : '待回答 · ') + interaction.title,
          answered: Boolean(receipt),
          skipped: receipt === 'skip',
          submitting: feedback?.pendingKey === id,
          skipping: feedback?.pendingKey === id && feedback.skipping,
          error: feedback?.error?.questionKey === id ? feedback.error.message : null,
          disabled,
          questions: interaction.questions.map((q) => ({
            id: q.id,
            question: q.prompt,
            optional: q.optional,
            freeText: q.freeText,
            multiSelect: q.multiple,
            options: q.choices.map((label) => ({ label })),
          })),
          maxAnswerLength: 8000,
          onSkip,
          onSubmit: (answers: Record<string, string[]>) => respond('answer', answers),
        },
      }
    : undefined
  const rows: AgentPanelPermissionModel['rows'] = []
  if (interaction.description)
    rows.push({ label: '详情', value: interaction.description, monospace: true })
  if (interaction.questions?.length === 0)
    rows.push({ label: '回答', value: '此问题请在 CodexHost Web 回答。' })
  if (interaction.actions.some((a) => a.stopsTurn))
    rows.push({ label: '提示', value: '选择“拒绝并停止本轮”会中断当前轮次。' })
  const permission: AgentPanelPermissionModel | undefined =
    rows.length || interaction.actions.length
      ? {
          id,
          title: (interaction.questions ? '待回答' : '待审批') + ' · ' + interaction.title,
          rows,
          actions: interaction.actions.map((a) => ({
            id: a.id,
            label: a.stopsTurn
              ? '拒绝并停止本轮'
              : a.effect === 'deny'
                ? '拒绝'
                : a.effect === 'allowOnce'
                  ? '仅本次允许'
                  : a.label,
            tone: a.effect === 'deny' ? 'reject' : 'approve',
            disabled,
            onInvoke: () => respond(a.id),
          })),
        }
      : undefined
  return { permission, question }
}
