import { useHandoffTimeline } from './HostHandoff'
import { codexHostNodes } from './codexhost-session-nodes'
import { projectSessions } from '../agent-conversations/session-groups'
import { SessionRelationStrip } from '../agent-conversations/session-relation-strip'
import { CodexHostSlotMenu, sameProposal, type HostHandoffProposal } from './CodexHostSlotMenu'
import { openRemoteConversationInWorkbench } from '../agent-conversations/conversation-workbench'
import type { CodexHostHandoffInput } from '@shared/ipc/codexhost-workspace'
import { ChatConsentDialog } from './ChatConsentDialog'
import { refreshRemoteTree } from '../cclink-remote/remote-file-navigation'
import {
  editPastedTextBody,
  messageSummary,
  userCopyText,
} from '../agent-conversations/pasted-text'
import { hostTerminalTarget } from './codexhost-terminal-target'
import { useRemoteTerminalMounts } from '../agent-conversations/remote-terminal-mounts'
import { shouldEnqueue } from '../agent-conversations/conversation-queue'
import {
  ProjectConversation,
  type ProjectSession,
} from '../../components/agent-panel/project-conversation'
import { codexHostSteerReason, steerCodexHost } from './codexhost-steer'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  CODEXHOST_HARNESS_LABEL,
  MAX_CODEXHOST_MESSAGE_LENGTH,
  CODEXHOST_IMAGE_HARNESSES,
  NATIVE_CODEX_OPTION,
  type CodexHostHarnessOption,
  type CodexHostInteractionView,
  type CodexHostItemView,
  hasCodexHostStream,
  type CodexHostLinkState,
  type CodexHostSessionHarness,
  type CodexHostTurnView,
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
import type { AgentMessage, AgentMountedResource } from '../../types'
import { useAppPageStore } from '../../stores/app-page-store'
import { useStudioPermission } from '../agent-composer/use-studio-permission'
import { PERMISSION_MODE_OPTIONS } from '../agent-composer/composer-view-model'
import {
  captureActiveWorkspaceTarget,
  useWorkspaceStore,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import { scheduleAgentComposerFocus } from '../markdown/markdown-navigation'
import { currentTabWorkspace, useTabStore } from '../../stores/tab-store'
import { useConversationDiagnostics } from '../../components/agent-panel/use-conversation-diagnostics'
import {
  allowedTerminalMounts,
  hostDraftText,
  terminalInput,
  cancelHostSwitch,
  canStartNewHostSession,
  codexHostDraftKey,
  requestHostSwitch,
  reconcileHostSwitch,
  startNewHostSession,
  switchBlock,
  codexHostTabSession,
  codexHostWorkspaceEntry,
  codexHostActivityBadge,
  EMPTY_DRAFT,
  enqueueCodexHostMessage,
  stopCodexHost,
  sendToCodexHostSession,
  settleHere,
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

const TURN_TEXT: Record<CodexHostTurnView['state'], string> = {
  running: '执行中',
  'running-elsewhere': '可能正在另一端执行',
  'waiting-question': '待回答',
  'waiting-approval': '待审批',
  stopping: '正在停止',
  completed: '已完成',
  interrupted: '已中断',
  failed: '执行失败',
  unknown: '结果未知',
}

const INTERRUPT_TEXT = {
  stopped: '已中断（手动停止）',
  denied: '已中断（拒绝审批终止本轮）',
  'host-restart': '已中断（CodexHost 重启）',
} as const

const ITEM_STATUS_TEXT: Record<string, string> = {
  inProgress: '执行中',
  completed: '完成',
  failed: '失败',
  declined: '已拒绝',
  cancelled: '已取消',
  interrupted: '已中断',
}
const itemStatus = (status: string): string => ITEM_STATUS_TEXT[status] ?? status

const ACTIVE_STATES = new Set(['running', 'waiting-question', 'waiting-approval', 'stopping'])

export function useWorkspaceEntry(workspaceRef: RemoteWorkspaceRef, pinned = false) {
  const entry = useCodexHostSessionStore((state) => codexHostWorkspaceEntry(state, workspaceRef))
  const link = useCodexHostSessionStore((state) => state.links[workspaceRef.endpointId])
  useEffect(() => {
    startCodexHostSessionSync()
    const store = useCodexHostSessionStore.getState()
    if (!pinned || !codexHostWorkspaceEntry(store, workspaceRef)?.data)
      void store.loadWorkspace(workspaceRef, pinned)
  }, [workspaceRef, pinned])
  return { entry, link: link ?? entry?.data?.link ?? 'idle' }
}

/** Subscribes on its own: another session's progress must not redraw the whole conversation. */
function CodexHostSessionRelations({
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
  const projection = useMemo(
    () =>
      projectSessions(
        codexHostNodes(
          entry?.data?.sessions ?? [],
          { activities, seenTurns },
          link ?? entry?.data?.link ?? 'idle',
          sessionId,
        ),
      ),
    [entry, link, activities, seenTurns, sessionId],
  )
  return <SessionRelationStrip projection={projection} sessionId={sessionId} onOpen={onOpen} />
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
  useEffect(() => {
    if (id && hasCodexHostStream(link)) {
      const store = useCodexHostSessionStore.getState()
      if (!store.views[id] && !store.awaitingRead[id] && !store.restoring[id])
        void store.loadSession(id)
    }
  }, [id, link])
  useEffect(() => {
    if (tabId && pinned?.title) useTabStore.getState().updateTabTitle(tabId, pinned.title)
  }, [tabId, pinned?.title])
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
  // A late receipt may settle its own draft, but must never navigate a newer view.
  const selection = useMemo(
    () => ({ ref: workspaceRef, generation, sessionId }),
    [workspaceRef, generation, sessionId],
  )
  const live = useRef<typeof selection | null>(null)
  useLayoutEffect(() => {
    live.current = selection
    return () => {
      live.current = null
    }
  }, [selection])
  const isCurrent = () =>
    live.current === selection &&
    isWorkspaceTargetCurrent(selection) &&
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
  const draftChoice = choice?.path === workspaceRef.path ? choice : undefined
  const harness = draftChoice?.id ?? 'codex'
  const acknowledged = draftChoice?.acknowledgedGeneration === generation
  const [supported, setSupported] = useState(false)
  const handoff = useCodexHostSessionStore((s) => (sessionId ? s.handoffs[sessionId] : undefined))
  const [probeRequest, setProbeRequest] = useState({ refresh: false })
  const lastProbeRequest = useRef(probeRequest)
  const [probing, setProbing] = useState(false)
  // Asked while the link was only being checked: a "no" then says nothing about the Host.
  const [handoffUnsettled, setHandoffUnsettled] = useState(false)
  const [external, setExternal] = useState<CodexHostHarnessOption[] | null>(null)
  const options: CodexHostHarnessOption[] = [NATIVE_CODEX_OPTION, ...(external ?? [])]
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
          setHandoffUnsettled(
            result.value.canHandoff === false && !(online && liveLink.current === 'online'),
          )
          const available = result.value.harnesses ?? []
          setExternal(available.filter((option) => option.id !== 'codex'))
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
  }, [workspaceRef, sessionId, hasStream, probeRequest])
  useEffect(() => {
    if (link === 'online' && handoffUnsettled) setProbeRequest({ refresh: false })
  }, [link, handoffUnsettled])
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const draftKey = codexHostDraftKey(workspaceRef, sessionId)
  const sourceDraft = useCodexHostSessionStore((state) => state.drafts[draftKey]) ?? EMPTY_DRAFT
  const { text: draft, images } = sourceDraft
  const updateDraft = useCodexHostSessionStore((state) => state.updateDraft)
  const setDraft = useCallback(
    (text: string) => updateDraft(draftKey, (current) => ({ ...current, text })),
    [updateDraft, draftKey],
  )
  const setImages = useCallback(
    (change: (images: TransientImageAttachment[]) => TransientImageAttachment[]) =>
      updateDraft(draftKey, (current) => ({ ...current, images: change(current.images) })),
    [updateDraft, draftKey],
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
  }>(null)
  useEffect(() => {
    setConsent(null)
    setError(null)
  }, [selection])
  const machineName = entry?.data?.machineName ?? workspaceRef.endpointName ?? 'CodexHost'
  const session = entry?.data?.sessions.find((item) => item.id === sessionId) ?? view?.session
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
  const queue = useCodexHostSessionStore((state) =>
    sessionId ? state.outboxes[sessionId] : undefined,
  )
  const updateQueue = useCodexHostSessionStore((state) => state.updateOutbox)
  const enqueue = Boolean(sessionId && shouldEnqueue(active, queue?.items, queue?.pauseReason))
  const changeQueuedMessage = useCodexHostSessionStore((state) => state.changeQueuedMessage)
  const canSend =
    (sessionId ||
      options.some(
        (option) =>
          option.id === harness &&
          option.ready &&
          (option.id === 'codex' || !probing) &&
          (option.verified || acknowledged || fullAccess),
      )) &&
    connected &&
    (!handoff || (handoff.phase === 'reserved' && active && enqueue)) &&
    !held &&
    !viewError &&
    (!enqueue || (entry?.data?.chatEnabled && !viewError && !stopping)) &&
    !busy &&
    !view?.removed
  const imageHarness = sessionId ? session?.harness : harness
  const imagesUnavailable =
    imageHarness && !CODEXHOST_IMAGE_HARNESSES.includes(imageHarness)
      ? '这个远端 AI 暂不支持发送图片'
      : undefined
  const imageScope = 'codexhost:' + workspaceRefKey(workspaceRef) + ':' + (sessionId ?? 'new')

  const mounted = useCodexHostSessionStore((state) => state.terminalMounts[draftKey]) ?? NO_MOUNTS
  const terminals = useRemoteTerminalMounts({
    ...hostTerminalTarget(workspaceRef, sessionId, isCurrent),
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
      (store.drafts[draftKey] ?? EMPTY_DRAFT) !== sourceDraft ||
      (store.terminalMounts[draftKey] ?? NO_MOUNTS) !== mounted
    )
      return
    const message = hostDraftText(sourceDraft, mounted)
    const attached = images
    if ((!message && attached.length === 0) || !canSend) return
    if (imageImportBlockReason(imageScope) || (attached.length && imagesUnavailable)) return
    if (!fullAccess && !chatConfirmed && !entry?.data?.chatEnabled) {
      setConsent({ draft: sourceDraft, mounted, harness })
      return
    }
    if (sessionId && enqueue) {
      try {
        enqueueCodexHostMessage(sessionId, message, attached, view, sourceDraft)
        setError(null)
      } catch (error) {
        setError(error instanceof Error ? error.message : String(error))
      }
      return
    }
    const withImages = attached.length > 0 ? { images: attached } : {}
    const finish = store.beginAction(draftKey)
    if (!finish) return
    const submission = store.submitDraft(draftKey, sourceDraft, imageScope)
    setError(null)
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
          latest.drafts[draftKey] !== undefined ||
          imageImportBlockReason(imageScope)
        )
          return
        if (
          latest.links[workspaceRef.endpointId] !== 'online' ||
          !latest.workspaces[workspaceRefKey(workspaceRef)!]?.data?.chatEnabled
        )
          throw new Error('对话授权尚未确认，草稿已保留')
      }
      if (sessionId) {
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
        if (!result.success && result.error.code === 'BUSY') {
          // Another client started a turn meanwhile: send after it, not into it.
          await store.loadSession(sessionId, true)
          if (!isCurrent()) return
          const latest = useCodexHostSessionStore.getState().views[sessionId]
          enqueueCodexHostMessage(
            sessionId,
            message,
            attached,
            latest,
            undefined,
            submission.terminalMounts,
          )
          submission.cancel()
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
        submission.accept(sessionId, result.value.turnId)
        await store.readAfterSend(sessionId)
      } else {
        const terminalMounts = allowedTerminalMounts(draftKey, submission.terminalMounts)
        const result = await api.createSession({
          ref: workspaceRef,
          harness,
          text: message,
          ...withImages,
          ...terminalInput(terminalMounts),
        })
        // Bind the workspace draft independently of the side selection. A late receipt
        // cannot switch a newer selection or take over subsequent unsent input.
        const createdId = result.success ? result.value.id : result.error.createdSessionId
        if (createdId) store.moveTerminalMounts(draftKey, createdId, submission.terminalMounts)
        const current = useCodexHostSessionStore.getState()
        const bind =
          createdId &&
          !current.drafts[draftKey] &&
          !imageImportBlockReason(imageScope) &&
          isWorkspaceTargetCurrent(selection)
        const selectCreated =
          bind &&
          isCurrent() &&
          codexHostWorkspaceEntry(current, workspaceRef)?.selectedSessionId === null
        if (bind) {
          if (acknowledged && current.draftHarness[workspaceKey] === choice) {
            const draftHarness = { ...current.draftHarness }
            delete draftHarness[workspaceKey]
            useCodexHostSessionStore.setState({ draftHarness })
          }
          useTabStore.getState().bindRemoteDraft(workspaceRef, createdId)
        }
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
        submission.accept(result.value.id, result.value.turnId)
        if (selectCreated) store.select(workspaceRef, result.value.id, true)
        else if (bind) void store.readAfterSend(result.value.id)
        await store.loadWorkspace(workspaceRef, true)
      }
    } catch (sendError) {
      if (isCurrent()) setError(sendError instanceof Error ? sendError.message : String(sendError))
    } finally {
      submission.restore()
      finish()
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
  const notices: ProjectSession['notices'] = []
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
  const selectedAI = session?.harness ?? harness
  const switchReason = sessionId ? switchBlock(sessionId, workspaceRef) : undefined
  const canStartNew = sessionId ? canStartNewHostSession(sessionId, workspaceRef) : false
  const allowSwitch = sessionId && supported && Object.hasOwn(CODEXHOST_HARNESS_LABEL, selectedAI)
  const selectedName =
    options.find((option) => option.id === selectedAI)?.name ??
    (Object.hasOwn(CODEXHOST_HARNESS_LABEL, selectedAI)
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
      !view?.epoch ||
      !lastTurn ||
      switchReason ||
      target === selectedAI ||
      !options.some((option) => option.id === target && option.ready)
    )
      return
    const completedTurnId = active
      ? lastTurn.id
      : view.turns.findLast((turn) => turn.state === 'completed')?.id
    if (!completedTurnId) return
    return {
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
    const latest = proposeHandoff(proposal.input.target)
    if (!latest || !sameProposal(proposal, latest)) {
      setError(switchReason ?? '轮次已变化，请重新选择交接点')
      return
    }
    void requestHostSwitch(proposal.input, currentSwitchView, openSegment)
  }
  const selectNewSessionAI = (chosen: CodexHostHarnessOption, confirmed: boolean) => {
    const option = options.find((item) => item.id === chosen.id && item.ready)
    if (!option || sessionId) return
    useCodexHostSessionStore.setState((state) => ({
      draftHarness: {
        ...state.draftHarness,
        [workspaceKey]: {
          id: option.id,
          path: workspaceRef.path,
          acknowledgedGeneration: confirmed ? generation : undefined,
        },
      },
    }))
  }
  const startNewWithAI = (chosen: CodexHostHarnessOption, confirmed: boolean) => {
    const option = options.find((item) => item.id === chosen.id && item.ready)
    if (!option || !sessionId || !connected || probing || !currentSwitchView()) return
    const started = startNewHostSession({
      ref: workspaceRef,
      sessionId,
      option,
      acknowledgedGeneration:
        confirmed || (option.id === harness && acknowledged) ? generation : undefined,
      canOpenNew: () =>
        currentSwitchView() &&
        (pinnedSessionId === undefined ||
          sameWorkspaceIdentity(workspaceRef, currentTabWorkspace())),
      openNew: () => {
        if (!currentSwitchView()) return
        if (pinnedSessionId !== undefined)
          openRemoteConversationInWorkbench(null, workspaceRef, { allowNewWhenSelected: true })
        else {
          select('')
          const target = captureActiveWorkspaceTarget()
          scheduleAgentComposerFocus({
            shouldFocus: () =>
              isWorkspaceTargetCurrent(target) &&
              codexHostWorkspaceEntry(useCodexHostSessionStore.getState(), workspaceRef)
                ?.selectedSessionId === null,
          })
        }
      },
    })
    if (!started && !canStartNewHostSession(sessionId, workspaceRef))
      setError(switchBlock(sessionId, workspaceRef) ?? '会话状态已变化，请重新选择')
  }
  if (
    !sessionId &&
    connected &&
    !fullAccess &&
    !acknowledged &&
    options.some((option) => option.id === harness && option.ready && !option.verified)
  )
    notices.push({
      id: 'unverified-ai',
      tone: 'warning',
      title: selectedName + ' 未经 Studio 验证，请在算力位中重新确认后再发送。',
    })
  if (session?.handoffUnavailable)
    notices.push({
      id: 'missing-segment',
      tone: 'info',
      title: '原段不可见或尚未加载，可在项目会话中加载更早记录。',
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
          : '创建会话未确认，首句未发送。请先核对会话列表。',
      detail: [
        messageSummary(held.submitted?.text ?? '').slice(0, 300),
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
          : sessionId
            ? [{ id: 'seen', label: '已在远端看到', onInvoke: () => resolve(false) }]
            : []),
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
  if (view?.historyIncomplete && connected && !viewError && sessionId)
    notices.push({
      id: 'history',
      tone: 'info',
      title: '已显示最近的消息。',
      actions: [
        {
          id: 'older',
          label: '加载更早的历史',
          onInvoke: () => void useCodexHostSessionStore.getState().loadSession(sessionId),
        },
      ],
    })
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
                  void window.cclinkStudio.computeSlots
                    .refresh({ nodeId: 'codexhost:' + workspaceRef.endpointId })
                    .then((result) => {
                      if (!result.success && isCurrent()) setError(result.error.message)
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
      title: fullAccess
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
  if (view?.turns.some((turn) => turn.state === 'unknown'))
    notices.push({
      id: 'unknown',
      tone: 'warning',
      title: '结果未知，请核对项目文件。',
      actions: [
        {
          id: 'tree',
          label: '刷新文件树',
          onInvoke: () => refreshRemoteTree(workspaceRef),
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
  const projected = useMemo(
    () => projectTurns(turns ?? [], sessionId ?? '', workspaceRefKey(workspaceRef), syncedIds),
    [turns, sessionId, workspaceRef, syncedIds],
  )
  const previous = useHandoffTimeline(
    entry?.data?.sessions,
    sessionId,
    hasStream,
    openSegment,
    (items, id) => projectTurns(items, id, workspaceKey),
  )
  const timeline = [...previous, ...projected]
  const permissions: AgentPanelPermissionModel[] = []
  for (const interaction of view?.interactions ?? []) {
    const respond = async (actionId: string, answers?: Record<string, string[]>) => {
      if (!sessionId || busy || !isCurrent()) return
      const questionKey = answers ? card.question?.id : undefined
      const finish = useCodexHostSessionStore
        .getState()
        .beginAction(draftKey, 'submit', questionKey)
      if (!finish) return
      setError(null)
      const unsettle = settleHere(sessionId, [interaction])
      const reject = (message: string) => {
        unsettle()
        if (isCurrent()) setError(questionKey ? { questionKey, message } : message)
      }
      try {
        const result = await window.cclinkStudio.codexHostWorkspace.respond({
          sessionId,
          requestId: interaction.requestId,
          epoch: interaction.epoch,
          actionId,
          answers,
        })
        if (!result.success) reject(result.error.message)
        await useCodexHostSessionStore.getState().loadSession(sessionId)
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
      { pendingKey: pendingAction?.questionKey, error: questionError },
    )
    if (card.question) timeline.push(card.question)
    if (card.permission) permissions.push(card.permission)
  }
  const facts: ProjectSession = {
    fileWorkspace: workspaceRef,
    runtime: 'remote',
    context: { activeWorkspaceRef: workspaceRef },
    variant,
    timelineKey: JSON.stringify([workspaceRefKey(workspaceRef), sessionId]),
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
    title: session?.title ?? '新会话',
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
      items: localSends.flatMap((entry) => (entry.images === undefined ? [] : [entry])),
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
              sendNow: {
                reason: (id) => {
                  if (held || restoring || !target || !view || queue.epoch !== view.epoch)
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
        onOpenResourceMenu: terminals.openMenu,
        activePermissionMode:
          active && view?.approval?.owned
            ? PERMISSION_MODE_OPTIONS.find((m) => m.value === view.approval?.mode)?.value
            : undefined,
        runtime: {
          label: currentName || (sessionId ? 'CodexHost' : selectedName),
          renderMenu: (close) => (
            <CodexHostSlotMenu
              key={JSON.stringify([sessionId, generation])}
              mode={sessionId ? 'session' : 'new'}
              machineName={machineName}
              connected={connected}
              linkText={restoring ? '正在核对原会话' : LINK_TEXT[link]}
              options={options}
              probe={
                probeError
                  ? 'failed'
                  : connected && (probing || !external)
                    ? 'loading'
                    : external
                      ? 'done'
                      : 'idle'
              }
              probeError={probeError}
              selected={{ id: selectedAI, name: currentName || selectedName }}
              hostSupportsHandoff={supported}
              canSwitch={Boolean(allowSwitch)}
              canStartNew={canStartNew}
              hasPreviousSegment={Boolean(session?.handoff)}
              blockReason={switchReason}
              running={active}
              fallback={
                !active && (lastTurn?.state === 'interrupted' || lastTurn?.state === 'failed')
              }
              handoff={handoff && { target: handoff.input.target, phase: handoff.phase }}
              needsAcknowledgement={(option) =>
                !fullAccess && !option.verified && !(option.id === harness && acknowledged)
              }
              propose={proposeHandoff}
              onSelect={selectNewSessionAI}
              onStartNewSession={startNewWithAI}
              onHandoff={confirmHandoff}
              onCancelReservation={() => sessionId && cancelHostSwitch(sessionId)}
              onRefresh={() => setProbeRequest({ refresh: true })}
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
  return (
    <div className="chs-panel" data-codexhost-agent-panel={workspaceRef.endpointId}>
      <ProjectConversation session={facts} />
      {consent &&
        consent.draft === sourceDraft &&
        consent.mounted === mounted &&
        consent.harness === harness && (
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
}

export function projectInteraction(
  interaction: CodexHostInteractionView,
  sessionId: string,
  disabled: boolean,
  respond: (actionId: string, answers?: Record<string, string[]>) => void,
  feedback?: { pendingKey?: string; error: { questionKey: string; message: string } | null },
): { question?: AgentPanelTimelineItem; permission?: AgentPanelPermissionModel } {
  const id = JSON.stringify([
    sessionId,
    interaction.epoch,
    interaction.turnId,
    interaction.requestId,
  ])
  const question = interaction.questions?.length
    ? {
        kind: 'question' as const,
        id,
        question: {
          id,
          title: '待回答 · ' + interaction.title,
          submitting: feedback?.pendingKey === id,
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
/** Turn states the messages, the cards and the composer already show, as in a local chat. */
const QUIET_STATES = new Set(['completed', 'waiting-question', 'waiting-approval'])

/**
 * Like a local chat: everything the AI did between two user messages is one message, with its
 * steps folded into one「执行过程」group, and only an ending worth knowing gets a status line.
 */
export function projectTurns(
  turns: CodexHostTurnView[],
  conversationId: string,
  workspaceKey: string | null,
  synced?: string[],
): AgentPanelTimelineItem[] {
  const timeline: AgentPanelTimelineItem[] = []
  for (const [index, turn] of turns.entries()) {
    if (turns[index - 1]?.summaryOnly && !turn.summaryOnly) timeline.push(summaryNotice(turn.id))
    const running = ACTIVE_STATES.has(turn.state) || turn.state === 'running-elsewhere'
    let reply: AgentMessage | undefined
    const push = (message: AgentMessage): AgentMessage => {
      timeline.push({
        kind: 'message',
        detached: true,
        id: message.id,
        conversationId,
        workspaceKey,
        message,
      })
      return message
    }
    for (const item of turn.items) {
      const id = JSON.stringify([turn.id, item.id])
      if (item.kind === 'user') {
        reply = undefined
        const resources = item.imageAssetIds?.map((imageAssetId, index) => ({
          id: id + ':image:' + index,
          kind: 'image' as const,
          label: '图片 ' + (index + 1),
          ref: { type: 'image' as const, imageAssetId: imageAssetId ?? undefined },
        }))
        const unavailable = (item.images ?? 0) - (resources?.length ?? 0)
        push({
          ...(resources?.length ? { resources } : {}),
          id,
          role: 'user',
          timestamp: turn.startedAt ?? 0,
          content: [
            {
              type: 'text',
              text: editPastedTextBody(
                item.text,
                (body) =>
                  (synced?.includes(id) ? '同步追加 · ' : '') +
                  body +
                  (unavailable > 0
                    ? (body ? '\n\n' : '') + unavailable + ' 张图片不可用，远端未返回可预览的图片'
                    : ''),
              ),
            },
          ],
          // What the user typed: copying and the ↑ history must not pick up our own marks.
          rawText: item.text,
        })
        continue
      }
      reply ??= push({
        id,
        role: 'assistant',
        timestamp: turn.startedAt ?? 0,
        content: [],
        rawText: '',
      })
      if (item.kind === 'assistant') {
        reply.content.push({ type: 'text', text: item.text })
        reply.rawText += (reply.rawText ? '\n\n' : '') + item.text
      } else if (item.kind === 'reasoning') {
        reply.content.push({ type: 'thinking', thinking: item.text })
      } else {
        reply.content.push(...projectStep(id, item, running && item === turn.items.at(-1)))
      }
    }
    if (running && reply && timeline.at(-1)?.id === reply.id) reply.isStreaming = true
    if (QUIET_STATES.has(turn.state) || turn.state === 'running') continue
    timeline.push({
      kind: 'status',
      id: 'turn:' + turn.id,
      label:
        turn.state === 'interrupted' && turn.interruptReason
          ? INTERRUPT_TEXT[turn.interruptReason]
          : TURN_TEXT[turn.state],
      detail:
        turn.state === 'unknown'
          ? '本轮已结束，但无法确认结果，请先检查项目文件改动后再继续。'
          : turn.error,
    })
  }
  if (turns.at(-1)?.summaryOnly) timeline.push(summaryNotice('end'))
  return timeline
}

/** Stands below the turns that were too large to read in full. */
function summaryNotice(id: string): AgentPanelTimelineItem {
  return {
    kind: 'status',
    id: 'summary:' + id,
    label: '以上内容较多，已精简：执行过程和部分追加提问未显示',
  }
}

const ENDED_STEP = new Set(['completed', 'failed', 'declined', 'cancelled', 'interrupted'])

function projectStep(
  id: string,
  item: Extract<CodexHostItemView, { kind: 'command' | 'file-change' | 'other' }>,
  pending: boolean,
): AgentMessage['content'] {
  // Some steps report no status: they are over once the AI has moved on.
  const status = item.status || (pending ? 'inProgress' : 'completed')
  const exitCode =
    item.kind === 'command' && item.exitCode !== undefined ? ' · 退出码 ' + item.exitCode : ''
  const output = item.kind === 'command' && item.output ? '\n' + item.output : ''
  const use = {
    type: 'tool_use' as const,
    id,
    name:
      item.kind === 'command' ? '执行命令' : item.kind === 'file-change' ? '修改文件' : item.label,
    input: {
      ...(item.kind === 'command'
        ? { command: item.command }
        : item.kind === 'file-change'
          ? { paths: item.paths }
          : item.detail
            ? { 内容: item.detail }
            : {}),
      // Output so far; once the step ends it belongs to the result.
      ...(!ENDED_STEP.has(status) && output ? { 输出: output.trim() } : {}),
    },
  }
  if (!ENDED_STEP.has(status)) return [use]
  return [
    use,
    {
      type: 'tool_result',
      tool_use_id: id,
      content: itemStatus(status) + exitCode + output,
      is_error: status !== 'completed',
    },
  ]
}
