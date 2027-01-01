import { queueBlock, recoveryNotice } from '../agent-conversations/remote-draft-recovery'
import type { ComposerEditorHandle as ComposerHandle } from '../../features/agent-composer/composer-handle'
import { RemoteBoundPanel } from '../agent-conversations/use-bound-tab-agent'
import { remoteScopes, remoteTitle } from '../remote-session/project-session-bindings'
import { remoteSendBlocked, useBoundTab } from '../agent-conversations/bound-tab-context'
import { trackConversationEntry } from '../agent-conversations/conversation-entry'
import { parseMessageParts } from '@shared/message-parts'
import { submissionPreview } from '../agent-conversations/conversation-submission'
import { studioToolPermissions } from '../../components/agent-panel/studio-tool-permissions'
import { useAgentStore } from '../../stores/agent-store'
import { sameWorkspaceIdentity, workspaceRefKey } from '@shared/workspace-ref'
import { cclinkTerminalTarget } from './terminal-target'
import { useRemoteTerminalMounts } from '../agent-conversations/remote-terminal-mounts'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import type { CclinkRealtimeStatus } from '@shared/ipc/cclink'
import type { CclinkRemoteSession } from '@shared/cclink'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { RemoteDiagnosticReport } from '@shared/remote-protocol'
import type { CclinkRemoteMessage } from '@shared/cclink'
import {
  remoteHostPresence,
  selectRemoteComposerSession,
  useCclinkStore,
} from '../../stores/cclink-store'
import { useToastStore } from '../../components/common/Toast'
import { APP_VERSION } from '../../app-metadata'
import { buildRemoteAgentDiagnosticMarkdown } from '../diagnostics/remote-agent-diagnostic-report'
import { useConversationDiagnostics } from '../../components/agent-panel/use-conversation-diagnostics'
import {
  type AgentPanelPermissionModel,
  type AgentPanelTimelineItem,
  type AgentPanelVariant,
} from '../../components/agent-panel/agent-panel-view'
import {
  isWorkspaceTargetCurrent,
  useWorkspaceStore,
  type WorkspaceRemoteStatus,
  type WorkspaceTarget,
} from '../../stores/workspace-store'
import { toUnifiedRemoteMessage } from './remote-message-projection'
export { toUnifiedRemoteMessage } from './remote-message-projection'
import type { TransientImageAttachment } from '@shared/image-attachment'
import { queueGate } from '../agent-conversations/conversation-queue'
import { approvalKey, needsApproval } from './remote-control-state'
import {
  pendingRemotePause,
  remoteAgentComposerKey,
  remoteMessageSizeError,
} from './remote-message-queue-state'
import {
  findReplyableRemoteQuestion,
  remoteQuestionKey,
  type RemoteQuestionAnswerSource,
} from './remote-question-state'
import { BranchProvider, remoteBranches } from '../agent-conversations/conversation-branch'
import { ProjectConversation } from '../../components/agent-panel/project-conversation'
import { useStudioPermission } from '../agent-composer/use-studio-permission'

const EMPTY_REMOTE_AGENT_IMAGES: TransientImageAttachment[] = []

export function selectRemoteAgentImages(
  images: Record<string, TransientImageAttachment[]>,
  workspaceKey: string,
): TransientImageAttachment[] {
  return images[workspaceKey] ?? EMPTY_REMOTE_AGENT_IMAGES
}

export interface RemoteAgentVisualStatus {
  tone: 'connecting' | 'ready' | 'working' | 'unavailable'
  label: string
  detail: string
}

export function resolveRemoteAgentVisualStatus(input: {
  statusError: string | null
  remoteStatus: WorkspaceRemoteStatus | null | undefined
  realtimeState?: CclinkRealtimeStatus['state']
  sessionStatus?: 'active' | 'idle' | 'archived'
}): RemoteAgentVisualStatus {
  if (input.realtimeState === 'offline' || input.realtimeState === 'error') {
    return {
      tone: 'unavailable',
      label: 'Agent 离线',
      detail: input.statusError || '远程连接已中断，恢复后可继续发送',
    }
  }
  if (input.statusError) {
    return { tone: 'unavailable', label: 'Agent 不可用', detail: input.statusError }
  }
  if (!input.remoteStatus || (input.realtimeState && input.realtimeState !== 'online')) {
    return { tone: 'connecting', label: 'Agent 连接中', detail: '正在确认远程能力' }
  }
  if (input.remoteStatus.state !== 'online') {
    return {
      tone: 'unavailable',
      label: 'Agent 离线',
      detail: input.remoteStatus.remoteError?.message || '远程设备当前不可用',
    }
  }
  if (input.remoteStatus.compatibility === 'upgrade-required') {
    return {
      tone: 'unavailable',
      label: 'Agent 需升级',
      detail: '远程 Agent 协议版本不兼容',
    }
  }
  if (
    !input.remoteStatus.capabilities.agent.session ||
    !input.remoteStatus.capabilities.agent.stream
  ) {
    return {
      tone: 'unavailable',
      label: 'Agent 不可用',
      detail: '当前 Agent 未声明远程会话/流式消息能力',
    }
  }
  if (input.sessionStatus === 'active') {
    return { tone: 'working', label: 'Agent 正在工作', detail: '正在处理当前会话' }
  }
  return {
    tone: 'ready',
    label: 'Agent 就绪',
    detail: input.sessionStatus === 'idle' ? '等待你的消息' : '可以新建远程会话',
  }
}

export function resolveRemoteStopAvailability(
  sessionStatus: CclinkRemoteSession['status'] | undefined,
): { state: 'enabled' } | { state: 'hidden' } {
  if (sessionStatus === 'active') {
    return { state: 'enabled' }
  }
  return { state: 'hidden' }
}

export function RemoteAgentController({
  workspaceRef,
  workspaceGeneration,
  variant,
  sessionId,
}: {
  workspaceRef: RemoteWorkspaceRef
  workspaceGeneration: number
  variant: AgentPanelVariant
  /** Workbench Tab 可锁定一个远程会话，不改写右侧 Agent 面板的全局选中态。 */
  sessionId?: string | null
}): React.ReactElement {
  const messages = useCclinkStore((state) => state.messages)
  const selectedSessionId = useCclinkStore((state) => state.selectedSessionId)
  const loading = useCclinkStore((state) => state.loading)
  const error = useCclinkStore((state) => state.error)
  const hostPresence = useCclinkStore((state) => remoteHostPresence(state, workspaceRef.endpointId))
  const realtime = useCclinkStore((state) => state.realtime)
  const realtimeState = realtime.state
  const connectRealtime = useCclinkStore((state) => state.connectRealtime)
  const selectSession = useCclinkStore((state) => state.selectSession)
  const loadMessages = useCclinkStore((state) => state.loadMessages)
  const stopAgentRun = useCclinkStore((state) => state.stopAgentRun)
  const pendingPermissions = useCclinkStore((state) => state.pendingPermissions)
  const respondPermission = useCclinkStore((state) => state.respondPermission)
  const setRemoteAgentDraft = useCclinkStore((state) => state.setRemoteAgentDraft)
  const addRemoteAgentImages = useCclinkStore((state) => state.addRemoteAgentImages)
  const removeRemoteAgentImage = useCclinkStore((state) => state.removeRemoteAgentImage)
  const showToast = useToastStore((state) => state.show)
  const permission = useStudioPermission()
  const { permissionMode } = permission
  const controlStates = useCclinkStore((state) => state.remoteControls)
  const decideToolApproval = useCclinkStore((state) => state.decideToolApproval)
  const remoteStatus = useWorkspaceStore((state) =>
    state.generation === workspaceGeneration &&
    sameWorkspaceIdentity(state.activeWorkspaceRef, workspaceRef)
      ? state.remoteStatus
      : undefined,
  )
  const probeError = useWorkspaceStore((state) => state.remoteStatusError)
  const inputRef = useRef<ComposerHandle>(null)
  const workspaceTarget = useMemo<WorkspaceTarget>(
    () => ({ ref: workspaceRef, generation: workspaceGeneration }),
    [workspaceGeneration, workspaceRef],
  )
  const pinned = sessionId !== undefined
  const binding = useBoundTab((s) => (!pinned && s?.remote ? s : null))
  const activeSession = useCclinkStore((state) =>
    selectRemoteComposerSession(state, workspaceRef, sessionId),
  )
  const activeMessages = activeSession
    ? (messages[remoteAgentComposerKey(workspaceRef, activeSession.id)] ?? [])
    : []
  const activeSessionId = activeSession?.id ?? null
  const account = useCclinkStore((s) => s.session.user?.id)
  const scope = useMemo(
    () => (activeSessionId ? remoteScopes(workspaceRef, account).get(activeSessionId) : undefined),
    [workspaceRef, activeSessionId, account],
  )
  const suggestionTurn = activeMessages.findLast((message) => message.type === 'user')?.id

  // An unavailable pinned tab must never bind the new-session draft during a refresh.
  const remoteWorkspaceKey = remoteAgentComposerKey(workspaceRef, sessionId ?? activeSessionId)
  const stopping = Boolean(controlStates[remoteWorkspaceKey]?.submitting)
  // A pinned tab may disappear while the main process is acknowledging its reply.
  // Keep the receipt in the session store, but only notify the originating panel.
  const liveComposerKey = useRef<string | null>(null)
  useLayoutEffect(() => {
    liveComposerKey.current = remoteWorkspaceKey
    return () => {
      liveComposerKey.current = null
    }
  }, [remoteWorkspaceKey])
  const draft = useCclinkStore((state) => state.remoteAgentDrafts[remoteWorkspaceKey] ?? '')
  const pendingImages = useCclinkStore((state) =>
    selectRemoteAgentImages(state.remoteAgentImages, remoteWorkspaceKey),
  )
  const missing = useCclinkStore((s) => s.remoteMissingAttachments[remoteWorkspaceKey])
  const queue = useCclinkStore((state) => state.remoteMessageQueues[remoteWorkspaceKey])
  const questionControl = useCclinkStore(
    (state) => state.remoteQuestionControls[remoteWorkspaceKey],
  )
  const latestQuestion = findReplyableRemoteQuestion(activeMessages)
  const pendingQuestion =
    latestQuestion &&
    questionControl?.replyTexts[remoteQuestionKey(latestQuestion)] !== null &&
    (activeSession?.status === 'active' || latestQuestion.status === 'expired')
      ? latestQuestion
      : null
  const replying = Boolean(questionControl?.submitting)
  const preview = queue?.directSubmission
    ? submissionPreview(queue.directSubmission)
    : queue?.acceptedSubmission
  const sending = Boolean(queue?.dispatchId)
  const running = activeSession?.status === 'active' || Boolean(queue?.awaitingCompletion)
  const imageUploadProgress = queue?.uploadProgress ?? null
  const uploadFinished =
    imageUploadProgress && !['preparing', 'uploading'].includes(imageUploadProgress.phase)
  const imageUploadId =
    queue?.dispatchId &&
    (queue.directSubmission ?? queue.items.find((item) => item.id === queue.dispatchId))
      ?.pendingImages.length
      ? queue.dispatchId
      : null

  // A pinned tab only observes the existing connection and never initiates one.
  useEffect(() => {
    if (
      !pinned &&
      realtimeState !== 'online' &&
      realtimeState !== 'connecting' &&
      realtime.code !== 'TIM_COMPONENT_REQUIRED'
    )
      void connectRealtime()
  }, [connectRealtime, pinned, realtime.code, realtimeState])

  const statusError =
    realtimeState === 'online'
      ? hostPresence && hostPresence !== 'online'
        ? hostPresence === 'missing'
          ? '请在 CCLink 设置中核对主机配对。'
          : '等待原主机上线，恢复后将重新核对会话。'
        : remoteStatus === null
          ? probeError || '无法确认当前项目的远程能力'
          : null
      : realtime.error || (realtimeState === 'idle' && !loading ? 'CCLink 远程连接失败' : null)
  const agentAvailable =
    !statusError &&
    realtimeState === 'online' &&
    remoteStatus?.state === 'online' &&
    remoteStatus.compatibility !== 'upgrade-required' &&
    remoteStatus.capabilities.agent.session &&
    remoteStatus.capabilities.agent.stream &&
    (!sessionId || Boolean(activeSession))
  const mounted = useCclinkStore((s) => s.remoteTerminalMounts?.[remoteWorkspaceKey]) ?? []
  const terminals = useRemoteTerminalMounts({
    ...cclinkTerminalTarget(
      workspaceRef,
      activeSessionId,
      remoteWorkspaceKey,
      agentAvailable,
      () => isWorkspaceTargetCurrent(workspaceTarget) && currentComposer(),
    ),
    mounted,
    draft,
    setDraft: (text) => setRemoteAgentDraft(remoteWorkspaceKey, text),
    inputRef,
  })
  const imageInputAvailable = agentAvailable && remoteStatus?.capabilities.agent.imageInput === true
  const agentVisualStatus =
    sessionId && !activeSession
      ? {
          tone: 'unavailable' as const,
          label: '会话不可用',
          detail: loading ? '正在加载远程会话' : '远程会话已不存在或已归档',
        }
      : resolveRemoteAgentVisualStatus({
          statusError,
          realtimeState,
          remoteStatus,
          sessionStatus: activeSession?.status,
        })
  const stopAvailability = resolveRemoteStopAvailability(activeSession?.status)

  useEffect(() => {
    if (!activeSessionId) return
    if (sessionId) {
      void trackConversationEntry(
        workspaceRefKey(workspaceRef),
        activeSessionId,
        loadMessages(activeSessionId),
      )
      return
    }
    if (activeSessionId !== selectedSessionId && !remoteSendBlocked(workspaceRef, activeSessionId))
      selectSession(activeSessionId)
  }, [activeSessionId, loadMessages, selectSession, selectedSessionId, sessionId, workspaceRef])

  const currentComposer = () =>
    pinned ||
    ((!binding || binding === useBoundTab.getState()) &&
      !remoteSendBlocked(workspaceRef, activeSessionId) &&
      useCclinkStore.getState().selectedSessionId === activeSessionId)
  const submit = (): void => {
    if (
      !agentAvailable ||
      !currentComposer() ||
      !isWorkspaceTargetCurrent(workspaceTarget) ||
      (pendingImages.length > 0 && !imageInputAvailable)
    )
      return
    if (pendingQuestion) {
      void answerQuestion(pendingQuestion, { kind: 'draft' })
      return
    }
    if (!useCclinkStore.getState().submitRemoteAgentDraft(workspaceRef, activeSessionId)) {
      showToast(useCclinkStore.getState().error || '当前会话无法发送消息', 'error')
    }
  }

  const cancelImageUpload = async (): Promise<void> => {
    if (!imageUploadId || !isWorkspaceTargetCurrent(workspaceTarget)) return
    const current = useCclinkStore.getState().remoteMessageQueues[remoteWorkspaceKey]
    if (current?.dispatchId !== imageUploadId) return
    // Before the IPC submission the queue owns cancellation. Once submitted,
    // only the upload owner knows whether the transport can still be stopped.
    if (!current.awaitingCompletion && !current.uploadProgress) {
      useCclinkStore.getState().pauseRemoteMessageQueue(remoteWorkspaceKey, '图片上传已取消')
      return
    }
    try {
      const result = await window.cclinkStudio.cclink.cancelAgentImageUpload({
        uploadId: imageUploadId,
      })
      if (!result.success && isWorkspaceTargetCurrent(workspaceTarget))
        showToast('图片已进入发送阶段或上传已结束，请核对消息记录', 'warning')
    } catch {
      if (isWorkspaceTargetCurrent(workspaceTarget))
        showToast('取消未确认，请核对消息记录', 'warning')
    }
  }

  const stopRemoteRun = async (): Promise<void> => {
    if (!activeSession || activeSession.status !== 'active' || stopping) return
    if (!agentAvailable || !isWorkspaceTargetCurrent(workspaceTarget)) return
    const stopped = await stopAgentRun(workspaceRef, activeSession.id)
    if (!isWorkspaceTargetCurrent(workspaceTarget)) return
    showToast(
      stopped
        ? '远端已接受停止请求，等待任务结束'
        : useCclinkStore.getState().error || '停止远程任务失败',
      stopped ? 'success' : 'error',
    )
  }

  const diagnostics = useConversationDiagnostics(
    remoteWorkspaceKey,
    activeSession
      ? async () => {
          let collectionError: string | null = null
          let report: RemoteDiagnosticReport
          try {
            report = await window.cclinkStudio.remote.diagnose(workspaceRef, activeSession.id)
          } catch (error) {
            collectionError = error instanceof Error ? error.message : String(error)
            report = await window.cclinkStudio.remote.diagnose(workspaceRef)
            report = {
              ...report,
              agentSession: {
                session: activeSession,
                messages: activeMessages.slice(-100),
                messageLimit: 100,
                events: [],
                eventLimit: 0,
                processLocalOnly: true,
              },
            }
          }
          const agentReport = buildRemoteAgentDiagnosticMarkdown({
            appVersion: APP_VERSION,
            platform: navigator.platform,
            report,
            collectionError,
          })
          return { agentReport }
        }
      : undefined,
  )

  const online = () =>
    isWorkspaceTargetCurrent(workspaceTarget) &&
    useCclinkStore.getState().realtime.state === 'online'
  const canRespond = () =>
    agentAvailable &&
    online() &&
    !useCclinkStore.getState().remoteControls[remoteWorkspaceKey]?.submitting
  const answerQuestion = async (
    message: Extract<CclinkRemoteMessage, { type: 'userQuestion' }>,
    source: RemoteQuestionAnswerSource,
  ): Promise<void> => {
    if (!activeSession || replying || !canRespond() || !currentComposer()) return
    const accepted = await useCclinkStore
      .getState()
      .answerRemoteQuestion(workspaceRef, activeSession.id, remoteQuestionKey(message), source)
    const state = useCclinkStore.getState()
    if (
      liveComposerKey.current !== remoteWorkspaceKey ||
      !currentComposer() ||
      !isWorkspaceTargetCurrent(workspaceTarget) ||
      state.session.user?.id !== account ||
      !state.session.loggedIn
    )
      return
    if (accepted && source.kind === 'skip') {
      const latest = state.messages[remoteWorkspaceKey]?.find(
        (item) =>
          item.type === 'userQuestion' && remoteQuestionKey(item) === remoteQuestionKey(message),
      )
      showToast(
        latest?.type === 'userQuestion' && latest.resolution === 'new_turn'
          ? '已跳过本次提问，远端以新一轮继续'
          : '已跳过本次提问',
        'info',
      )
    }
    if (!accepted) {
      const control = state.remoteQuestionControls[remoteWorkspaceKey]
      if (
        control?.questionKey === remoteQuestionKey(message) &&
        control.error &&
        control.error === state.error
      )
        return
      showToast(state.error || '远程问题回答失败，原内容已保留', 'error')
    }
  }

  const conversationId = activeSession?.id ?? `remote:${workspaceRef.workspaceId}`
  const timeline = activeMessages.flatMap((message): AgentPanelTimelineItem[] => {
    if (message.type === 'userQuestion') {
      if ((activeSession?.permissionMode ?? permissionMode) === 'full' && message.answered)
        return []
      const questionKey = remoteQuestionKey(message)
      const current = questionControl?.questionKey === questionKey
      const skipped = questionControl?.replyTexts[questionKey] === null
      return [
        {
          kind: 'question',
          id: questionKey,
          question: {
            id: message.id,
            title: 'Agent 需要你的选择',
            answered: message.answered || skipped,
            status: message.status,
            resolution: message.resolution,
            submitting: replying && current,
            skipping: current && questionControl.skipping,
            disabled: !agentAvailable || stopping || replying,
            error: current ? questionControl.error : null,
            replyText: questionControl?.replyTexts[questionKey] ?? undefined,
            skipped,
            onSkip:
              pendingQuestion === message && !message.status
                ? () => void answerQuestion(message, { kind: 'skip' })
                : undefined,
            maxAnswerLength: 4096,
            onReplyInComposer:
              pendingQuestion === message && agentAvailable && !stopping
                ? () => inputRef.current?.focus()
                : undefined,
            questions: message.questions,
            onSubmit: (answers) => void answerQuestion(message, { kind: 'answers', answers }),
          },
        },
      ]
    }
    return [
      {
        kind: 'message',
        id: message.id,
        message:
          running && message.type === 'agentText' && message === activeMessages.at(-1)
            ? { ...toUnifiedRemoteMessage(message), isStreaming: true }
            : toUnifiedRemoteMessage(message, scope),
        detached: true,
        conversationId,
        workspaceKey: workspaceRefKey(workspaceRef),
      },
    ]
  })
  const pending = useAgentStore((s) => s.pendingConfirmations)
  const terminalPermissions = studioToolPermissions(
    pending.filter(
      (r) => r.toolName === 'terminal_read_output' && r.conversationId === remoteWorkspaceKey,
    ),
  )
  const toolPermissions: AgentPanelPermissionModel[] = activeMessages.flatMap((message) => {
    if (!activeSession || activeSession.permissionMode === 'full' || !needsApproval(message))
      return []
    const state = controlStates[approvalKey(remoteWorkspaceKey, message)]
    const decide = (approved: boolean) => {
      if (canRespond()) void decideToolApproval(workspaceRef, activeSession.id, message, approved)
    }
    return [
      {
        id: `tool:${message.id}`,
        title: 'Agent 请求执行操作',
        tone: 'warning',
        rows: [
          { label: '操作', value: message.tool.name },
          { label: '参数', value: JSON.stringify(message.tool.input ?? {}), monospace: true },
          ...(message.tool.approvalReason
            ? [{ label: '原因', value: message.tool.approvalReason }]
            : []),
          ...(message.tool.policyReason
            ? [{ label: 'Studio 策略', value: message.tool.policyReason }]
            : []),
          ...(state?.error ? [{ label: '错误', value: state.error, tone: 'danger' as const }] : []),
        ],
        actions: [
          {
            id: 'reject',
            label: '拒绝',
            tone: 'reject',
            disabled: !agentAvailable || stopping || state?.submitting,
            onInvoke: () => decide(false),
          },
          {
            id: 'approve',
            label: state?.submitting ? '等待 Agent 确认…' : '允许本次操作',
            tone: 'approve',
            disabled: !agentAvailable || stopping || state?.submitting,
            onInvoke: () => decide(true),
          },
        ],
      },
    ]
  })
  const filePermissions: AgentPanelPermissionModel[] = pendingPermissions
    .filter(
      (permission) =>
        (activeSession?.permissionMode ?? permissionMode) !== 'full' &&
        permission.serverId === workspaceRef.endpointId &&
        (!permission.sessionId || permission.sessionId === activeSession?.id),
    )
    .map((permission) => ({
      id: `file:${permission.requestId}`,
      title: '远程设备请求文件权限',
      tone: 'warning',
      rows: [
        { label: '操作', value: permission.operation },
        { label: '路径', value: permission.path, monospace: true },
        ...(permission.error
          ? [{ label: '错误', value: permission.error, tone: 'danger' as const }]
          : []),
      ],
      actions: [
        {
          id: 'reject',
          label: '拒绝',
          tone: 'reject',
          disabled: realtimeState !== 'online' || permission.submitting,
          onInvoke: () => {
            if (online()) void respondPermission(permission.serverId, permission.requestId, false)
          },
        },
        {
          id: 'approve',
          label: '仅本次允许',
          tone: 'approve',
          disabled: realtimeState !== 'online' || permission.submitting,
          onInvoke: () => {
            if (online()) void respondPermission(permission.serverId, permission.requestId, true)
          },
        },
      ],
    }))

  const panel = (
    <ProjectConversation
      session={{
        runtime: 'remote',
        variant,
        timelineKey: `remote:${remoteWorkspaceKey}:${activeSession?.id ?? 'pending'}`,
        title: remoteTitle(workspaceRef, scope) ?? activeSession?.name ?? 'Agent',
        workbenchSessionId: activeSessionId,
        pinned,
        status: agentVisualStatus,
        diagnostics,
        context: { activeWorkspaceRef: workspaceRef },
        notices: [
          ...recoveryNotice(missing, () =>
            useCclinkStore.setState((s) => ({
              remoteMissingAttachments: { ...s.remoteMissingAttachments, [remoteWorkspaceKey]: {} },
            })),
          ),
          ...activeMessages.flatMap((message) =>
            message.type === 'agentTool' &&
            message.tool.managedApproval &&
            !message.tool.approvalResolved &&
            message.tool.policyReason &&
            ['pending', 'executing'].includes(message.tool.state)
              ? [
                  {
                    id: 'remote-decision-' + message.id,
                    tone: 'warning' as const,
                    title: message.tool.policyReason,
                  },
                ]
              : [],
          ),
          ...(terminals.revoking
            ? [
                {
                  id: 'terminal-revoking',
                  tone: 'info' as const,
                  title: '终端读取授权撤销中，等待远程设备确认…',
                },
              ]
            : []),
          ...(error ? [{ id: 'store-error', tone: 'error' as const, title: error }] : []),
          ...(statusError || (remoteStatus && !agentAvailable)
            ? [
                {
                  id: 'remote-status',
                  tone: 'error' as const,
                  title: agentVisualStatus.label,
                  detail: agentVisualStatus.detail,
                },
              ]
            : []),
        ],
        activities: [],
        permissions: [...terminalPermissions, ...filePermissions, ...toolPermissions],
        timeline,
        submissions: preview && {
          conversationId,
          workspaceKey: remoteWorkspaceKey,
          items: [preview],
        },
        fileWorkspace: workspaceRef,
        terminalUnavailable: !agentAvailable
          ? '远程设备不可用'
          : running || sending
            ? '回复完成后可运行'
            : undefined,
        input: {
          suggestionSource:
            activeSessionId &&
            suggestionTurn &&
            (!sending || queue?.projectedDispatch) &&
            agentAvailable
              ? {
                  conversationId: activeSessionId,
                  runId: suggestionTurn,
                  runtime: String(workspaceGeneration),
                  completed: !running && !sending,
                }
              : undefined,
          textareaRef: inputRef,
          draftKey: remoteWorkspaceKey,
          reply: replying ? 'submitting' : pendingQuestion ? 'pending' : undefined,
          // Image jobs remain session-scoped. Only moveImageImport can carry an
          // existing submit intent to the real session within this workspace generation.
          imageDraftKey: String(workspaceGeneration),
          queue: {
            items: queue?.items ?? [],
            ...queueGate({
              pauseReason: pendingRemotePause(queue),
              offline: realtimeState !== 'online' || (!!hostPresence && hostPresence !== 'online'),
              checking: queue?.needsReconcile || (!!queue?.sessionId && !activeSession),
              running,
            }),
            dispatchId: queue?.dispatchId || (replying ? questionControl?.queuedMessageId : null),
            sendNow: {
              reason: (id) =>
                queueBlock(
                  queue?.items ?? [],
                  queue?.items.find((i) => i.id === id),
                ) ?? (running ? '远程任务执行中，暂不支持直接补充' : null),
              send: (id) => {
                if (!running && canRespond() && currentComposer())
                  void useCclinkStore
                    .getState()
                    .dispatchRemoteMessage(remoteWorkspaceKey, undefined, id)
              },
            },
            reply: pendingQuestion
              ? {
                  canReply: (id) => {
                    const item = queue?.items.find((item) => item.id === id)
                    return Boolean(
                      agentAvailable &&
                      !stopping &&
                      !replying &&
                      item?.content.trim() &&
                      item.content.trim().length <= 4096 &&
                      !parseMessageParts(item.content).files.length &&
                      !parseMessageParts(item.content).refs.length &&
                      !item.pendingImages.length &&
                      !queueBlock(queue?.items ?? [], item) &&
                      queue?.dispatchId !== id,
                    )
                  },
                  onReply: (id) => void answerQuestion(pendingQuestion, { kind: 'queued', id }),
                }
              : undefined,
            onEdit: (id) =>
              useCclinkStore.getState().editRemoteQueuedMessage(remoteWorkspaceKey, id),
            onRemove: (id) =>
              useCclinkStore.getState().removeRemoteQueuedMessage(remoteWorkspaceKey, id),
            onPause: (reason) =>
              useCclinkStore.getState().pauseRemoteMessageQueue(remoteWorkspaceKey, reason),
            onResume: () => {
              if (canRespond() && currentComposer())
                useCclinkStore.getState().pauseRemoteMessageQueue(remoteWorkspaceKey, null)
            },
          },
          value: draft,
          maxLength: pendingQuestion ? 4096 : 8192,
          messageError: pendingQuestion
            ? parseMessageParts(draft).refs.length
              ? '回答提问不支持引用，请先移除引用'
              : parseMessageParts(draft).files.length
                ? '当前问题只接收正文，请先还原或移除文本附件。'
                : undefined
            : remoteMessageSizeError(draft),
          disabled: Boolean(sessionId && !activeSession),
          onChange: (content) => {
            setRemoteAgentDraft(remoteWorkspaceKey, content)
            terminals.onInput(content)
          },
          enhancements: pendingQuestion ? undefined : terminals.enhancements,
          onSubmit: submit,
          onStop: imageUploadId ? cancelImageUpload : stopRemoteRun,
          cancellingUpload: Boolean(imageUploadId),
          stopping,
          available: agentAvailable,
          running: sending || running,
          stopCapability: imageUploadId
            ? uploadFinished
              ? { state: 'disabled', reason: '图片上传已结束，正在确认发送结果' }
              : { state: 'enabled' }
            : !agentAvailable
              ? { state: 'disabled', reason: agentVisualStatus.detail }
              : stopAvailability,
          uploadProgress: imageUploadProgress
            ? {
                label: uploadFinished
                  ? '图片上传已结束，正在确认发送结果…'
                  : `正在上传第 ${Math.max(1, imageUploadProgress.imageIndex)}/${imageUploadProgress.imageCount} 张图片`,
                percent: imageUploadProgress.percent,
              }
            : undefined,
          unavailable: agentAvailable ? undefined : agentVisualStatus.detail,
          images: {
            scope: `remote:${remoteWorkspaceKey}`,
            items: pendingImages,
            unavailableReason: !agentAvailable
              ? agentVisualStatus.detail || '设备未连接'
              : !imageInputAvailable
                ? '当前远程 Agent 未声明图片输入能力'
                : undefined,
            getImages: () => useCclinkStore.getState().remoteAgentImages[remoteWorkspaceKey] ?? [],
            accept: (images) => {
              if (isWorkspaceTargetCurrent(workspaceTarget))
                addRemoteAgentImages(remoteWorkspaceKey, images)
            },
            onRemove: (imageId) => removeRemoteAgentImage(remoteWorkspaceKey, imageId),
          },
          toolbar: {
            onOpenResourceMenu: pendingQuestion ? undefined : terminals.openMenu,
            runtime: { label: 'CCLink Agent', fixedReason: '运行环境由已配对设备管理' },

            ...permission,
            activePermissionMode: running ? activeSession?.permissionMode : undefined,
          },
        },
      }}
    />
  )
  const conversation = <BranchProvider adapter={remoteBranches}>{panel}</BranchProvider>
  return pinned ? (
    conversation
  ) : (
    <RemoteBoundPanel sessionId={activeSessionId}>{conversation}</RemoteBoundPanel>
  )
}
