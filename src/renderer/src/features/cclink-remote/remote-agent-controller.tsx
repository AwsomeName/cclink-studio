import { submissionPreview } from '../agent-conversations/conversation-submission'
import { studioToolPermissions } from '../../components/agent-panel/studio-tool-permissions'
import { useAgentStore } from '../../stores/agent-store'
import { useTabStore } from '../../stores/tab-store'
import { sameWorkspaceIdentity } from '@shared/workspace-ref'
import {
  tabResourceCandidate,
  type AgentResourceCandidate,
} from '../agent-conversations/view-model'
import {
  candidatePickerFromInput,
  resourceCompletionDraft,
  RESOURCE_BUTTON_PICKER,
  type CandidatePicker,
} from '../agent-conversations/candidate-picker'
import { mountTerminal } from '../agent-conversations/mount-terminal'
import { openMountedResource } from '../agent-conversations/open-mounted-resource'
import { sessionMatchesRemoteWorkspace } from '@shared/cclink-runtime'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { CclinkRealtimeStatus } from '@shared/ipc/cclink'
import type { CclinkRemoteSession } from '@shared/cclink'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { RemoteStatus } from '@shared/remote-protocol'
import type { RemoteDiagnosticReport } from '@shared/remote-protocol'
import type { CclinkRemoteMessage } from '@shared/cclink'
import { remoteHostPresence, useCclinkStore } from '../../stores/cclink-store'
import { useToastStore } from '../../components/common/Toast'
import { APP_VERSION } from '../../app-metadata'
import { buildRemoteAgentDiagnosticMarkdown } from '../diagnostics/remote-agent-diagnostic-report'
import { useConversationDiagnostics } from '../../components/agent-panel/use-conversation-diagnostics'
import {
  type AgentPanelPermissionModel,
  type AgentPanelTimelineItem,
  type AgentPanelVariant,
} from '../../components/agent-panel/agent-panel-view'
import { isWorkspaceTargetCurrent, type WorkspaceTarget } from '../../stores/workspace-store'
import { toUnifiedRemoteMessage } from './remote-message-projection'
export { toUnifiedRemoteMessage } from './remote-message-projection'
import type { TransientImageAttachment } from '@shared/image-attachment'
import { approvalKey, needsApproval } from './remote-control-state'
import { pendingRemotePause, remoteAgentComposerKey } from './remote-message-queue-state'
import {
  findReplyableRemoteQuestion,
  remoteQuestionKey,
  type RemoteQuestionAnswerSource,
} from './remote-question-state'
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
  remoteStatus: RemoteStatus | null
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
  const sessions = useCclinkStore((state) => state.sessions)
  const messages = useCclinkStore((state) => state.messages)
  const selectedSessionId = useCclinkStore((state) => state.selectedSessionId)
  const loading = useCclinkStore((state) => state.loading)
  const error = useCclinkStore((state) => state.error)
  const hostPresence = useCclinkStore((state) => remoteHostPresence(state, workspaceRef.endpointId))
  const realtimeState = useCclinkStore((state) => state.realtime.state)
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
  const [remoteStatus, setRemoteStatus] = useState<RemoteStatus | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const workspaceTarget = useMemo<WorkspaceTarget>(
    () => ({ ref: workspaceRef, generation: workspaceGeneration }),
    [workspaceGeneration, workspaceRef],
  )
  const workspaceSessions = useMemo(
    () =>
      sessions.filter(
        (session) =>
          session.status !== 'archived' && sessionMatchesRemoteWorkspace(session, workspaceRef),
      ),
    [sessions, workspaceRef],
  )
  const creating = useCclinkStore((state) =>
    Boolean(state.remoteMessageQueues[remoteAgentComposerKey(workspaceRef, null)]?.dispatchId),
  )
  const pinned = sessionId !== undefined
  const activeSession = pinned
    ? (workspaceSessions.find((session) => session.id === sessionId) ?? null)
    : (workspaceSessions.find((session) => session.id === selectedSessionId) ??
      (creating ? null : workspaceSessions[0]) ??
      null)
  const activeMessages = activeSession
    ? (messages[remoteAgentComposerKey(workspaceRef, activeSession.id)] ?? [])
    : []
  const activeSessionId = activeSession?.id ?? null
  const suggestionTurn = activeMessages.findLast((message) => message.type === 'user')?.id

  // An unavailable pinned tab must never bind the new-session draft during a refresh.
  const remoteWorkspaceKey = remoteAgentComposerKey(workspaceRef, sessionId ?? activeSessionId)
  const stopping = Boolean(controlStates[remoteWorkspaceKey]?.submitting)
  const draft = useCclinkStore((state) => state.remoteAgentDrafts[remoteWorkspaceKey] ?? '')
  const pendingImages = useCclinkStore((state) =>
    selectRemoteAgentImages(state.remoteAgentImages, remoteWorkspaceKey),
  )
  const queue = useCclinkStore((state) => state.remoteMessageQueues[remoteWorkspaceKey])
  const questionControl = useCclinkStore(
    (state) => state.remoteQuestionControls[remoteWorkspaceKey],
  )
  const latestQuestion = findReplyableRemoteQuestion(activeMessages)
  const pendingQuestion =
    activeSession?.status === 'active' || latestQuestion?.status === 'expired'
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

  useEffect(() => {
    let cancelled = false
    setStatusError(null)
    setRemoteStatus(null)
    // A pinned tab observes the project's connection, including recovery. It never starts one.
    if (pinned && realtimeState !== 'online') return
    if (realtimeState === 'online' && hostPresence && hostPresence !== 'online') {
      setStatusError(
        hostPresence === 'missing'
          ? '请在 CCLink 设置中核对主机配对。'
          : '等待原主机上线，恢复后将重新核对会话。',
      )
      return
    }
    void (async () => {
      try {
        if (!pinned && !(await connectRealtime())) {
          throw new Error(useCclinkStore.getState().error || 'CCLink 远程连接失败')
        }
        if (cancelled) return
        const status = await window.cclinkStudio.remote.getStatus(workspaceRef)
        if (!cancelled) setRemoteStatus(status)
      } catch (statusFailure) {
        if (!cancelled) {
          setStatusError(
            statusFailure instanceof Error ? statusFailure.message : String(statusFailure),
          )
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [
    connectRealtime,
    pinned,
    hostPresence,
    workspaceRef.endpointId,
    workspaceRef.path,
    workspaceRef.workspaceId,
    realtimeState,
  ])
  const agentAvailable =
    !statusError &&
    realtimeState === 'online' &&
    remoteStatus?.state === 'online' &&
    remoteStatus.compatibility !== 'upgrade-required' &&
    remoteStatus.capabilities.agent.session &&
    remoteStatus.capabilities.agent.stream &&
    (!sessionId || Boolean(activeSession))
  const [picker, setPicker] = useState<CandidatePicker | null>(null)
  const [index, setIndex] = useState(0)
  const tabs = useTabStore((s) => s.tabs)
  const mounted = useCclinkStore((s) => s.remoteTerminalMounts?.[remoteWorkspaceKey]) ?? []
  const supported = agentAvailable && remoteStatus?.capabilities.shell?.terminalRead === true
  const candidates = tabs.flatMap((tab) => {
    if (
      tab.type !== 'terminal' ||
      !tab.terminal?.sessionId ||
      !sameWorkspaceIdentity(tab.terminal.runtime.workspaceRef, workspaceRef)
    )
      return []
    const item = tabResourceCandidate(tab)
    return item && item.searchText.includes(picker?.query.toLowerCase() ?? '')
      ? [
          {
            ...item,
            label: item.label + ' · ' + (remoteStatus?.endpointName || workspaceRef.endpointId),
          },
        ]
      : []
  })
  const [revoking, setRevoking] = useState<Record<string, string>>({})
  const removeTerminal = (id: string) => {
    const mount = mounted.find((r) => r.id === id)?.ref.terminalMount
    if (mount) {
      setRevoking((previous) => ({ ...previous, [mount]: remoteWorkspaceKey }))
      void window.cclinkStudio.terminal
        .access({ action: 'revoke', mount })
        .catch(() =>
          showToast(
            '已停止授权新的读取，远程设备未确认撤销。此前已批准的读取可能完成。',
            'warning',
          ),
        )
        .finally(() =>
          setRevoking((previous) => {
            const next = { ...previous }
            delete next[mount]
            return next
          }),
        )
    }
    useCclinkStore.setState((state) => ({
      remoteTerminalMounts: {
        ...state.remoteTerminalMounts,
        [remoteWorkspaceKey]: mounted.filter((r) => r.id !== id),
      },
    }))
  }
  const pickTerminal = async (item: AgentResourceCandidate) => {
    if (!supported || !isWorkspaceTargetCurrent(workspaceTarget)) return
    setPicker(null)
    if (mounted.some((m) => m.id === item.id)) removeTerminal(item.id)
    const entry = await mountTerminal(item, activeSessionId ?? 'pending-remote')
    if (!entry) return
    const state = useCclinkStore.getState()
    if (
      !isWorkspaceTargetCurrent(workspaceTarget) ||
      state.remoteMessageQueues[remoteWorkspaceKey]?.dispatchId
    ) {
      void window.cclinkStudio.terminal.access({ action: 'revoke', mount: entry.ref.terminalMount })
      return
    }
    useCclinkStore.setState({
      remoteTerminalMounts: {
        ...state.remoteTerminalMounts,
        [remoteWorkspaceKey]: [...(state.remoteTerminalMounts[remoteWorkspaceKey] ?? []), entry],
      },
    })
    if ((state.remoteAgentDrafts[remoteWorkspaceKey] ?? '') === draft)
      setRemoteAgentDraft(remoteWorkspaceKey, resourceCompletionDraft(draft, picker))
    inputRef.current?.focus()
  }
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
    if (!remoteStatus?.remoteError?.retryable) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      setStatusError(null)
      void window.cclinkStudio.remote
        .getStatus(workspaceRef)
        .then((status) => {
          if (!cancelled) setRemoteStatus(status)
        })
        .catch((statusFailure: unknown) => {
          if (!cancelled) {
            setStatusError(
              statusFailure instanceof Error ? statusFailure.message : String(statusFailure),
            )
          }
        })
    }, 5_000)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [remoteStatus, workspaceRef.endpointId, workspaceRef.path, workspaceRef.workspaceId])

  useEffect(() => {
    if (!activeSessionId) return
    if (sessionId) {
      void loadMessages(activeSessionId)
      return
    }
    if (activeSessionId !== selectedSessionId) selectSession(activeSessionId)
  }, [activeSessionId, loadMessages, selectSession, selectedSessionId, sessionId])

  const submit = (): void => {
    if (
      !agentAvailable ||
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
    if (!activeSession || replying || !canRespond()) return
    const accepted = await useCclinkStore
      .getState()
      .answerRemoteQuestion(workspaceRef, activeSession.id, remoteQuestionKey(message), source)
    if (!accepted) {
      const state = useCclinkStore.getState()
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
      return [
        {
          kind: 'question',
          id: questionKey,
          question: {
            id: message.id,
            title: 'Agent 需要你的选择',
            answered: message.answered,
            status: message.status,
            resolution: message.resolution,
            submitting: replying && current,
            disabled: !agentAvailable || stopping || replying,
            error: current ? questionControl.error : null,
            replyText: questionControl?.replyTexts[questionKey],
            maxAnswerLength: 4096,
            onReplyInComposer:
              pendingQuestion?.id === message.id && agentAvailable && !stopping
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
        message: toUnifiedRemoteMessage(message),
        detached: true,
        conversationId,
        workspaceKey: remoteWorkspaceKey,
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
    if (!activeSession || !needsApproval(message)) return []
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
    .filter((permission) => permission.serverId === workspaceRef.endpointId)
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

  const machineName = workspaceRef.endpointName || workspaceRef.endpointId
  return (
    <ProjectConversation
      session={{
        runtime: 'remote',
        variant,
        timelineKey: `remote:${remoteWorkspaceKey}:${activeSession?.id ?? 'pending'}`,
        title: activeSession?.name ?? 'Agent',
        workbenchSessionId: activeSessionId,
        device: {
          name: machineName,
          detail: '在 ' + machineName + ' 上运行 · ' + workspaceRef.path,
        },
        status: agentVisualStatus,
        diagnostics,
        context: { activeWorkspaceRef: workspaceRef, scope: { kind: 'all' } },
        notices: [
          ...(Object.values(revoking).includes(remoteWorkspaceKey)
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
        syncing: loading,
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
          reply: replying ? 'submitting' : pendingQuestion ? 'pending' : undefined,
          // Image jobs remain session-scoped. Only moveImageImport can carry an
          // existing submit intent to the real session within this workspace generation.
          imageDraftKey: String(workspaceGeneration),
          queue: {
            items: queue?.items ?? [],
            pauseReason: pendingRemotePause(queue),
            dispatchId: queue?.dispatchId || (replying ? questionControl?.queuedMessageId : null),
            sendNow: {
              reason: () => (running ? '远程任务执行中，暂不支持直接补充' : null),
              send: (id) => {
                if (!running && canRespond())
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
                      !item.pendingImages.length &&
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
              if (canRespond())
                useCclinkStore.getState().pauseRemoteMessageQueue(remoteWorkspaceKey, null)
            },
          },
          value: draft,
          maxLength: pendingQuestion ? 4096 : 8192,
          disabled: Boolean(sessionId && !activeSession),
          onChange: (content) => {
            setRemoteAgentDraft(remoteWorkspaceKey, content)
            setPicker(supported ? candidatePickerFromInput(content) : null)
            setIndex(0)
          },
          enhancements: pendingQuestion
            ? undefined
            : {
                mountedResources: {
                  items: mounted,
                  onRemove: removeTerminal,
                  onOpen: openMountedResource,
                },
                resourceCandidates: {
                  open: supported && picker?.kind === 'resource',
                  items: candidates,
                  selectedIndex: index,
                  onActiveIndexChange: setIndex,
                  onPick: pickTerminal,
                  onRequestClose: () => setPicker(null),
                },
              },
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
            onOpenResourceMenu: pendingQuestion
              ? undefined
              : () => {
                  if (!supported) {
                    showToast(
                      agentAvailable
                        ? '设备不支持读取终端，请升级远程 Agent 或手动分享选区'
                        : '设备离线，重连后再挂载',
                      'info',
                    )
                    return
                  }
                  if (!candidates.length && !picker) {
                    showToast('请先打开当前远程项目的终端', 'info')
                    return
                  }
                  setPicker(RESOURCE_BUTTON_PICKER)
                  setIndex(0)
                },
            runtime: { label: 'CCLink Agent', fixedReason: '运行环境由已配对设备管理' },

            ...permission,
            activePermissionMode: running ? activeSession?.permissionMode : undefined,
          },
        },
      }}
    />
  )
}
