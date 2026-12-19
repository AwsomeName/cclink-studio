import { useEffect, useMemo, useRef, useState } from 'react'
import type { CclinkRealtimeStatus } from '@shared/ipc/cclink'
import type { CclinkRemoteSession } from '@shared/cclink'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { RemoteStatus } from '@shared/remote-protocol'
import type { RemoteDiagnosticReport } from '@shared/remote-protocol'
import type { CclinkRemoteMessage } from '@shared/cclink'
import { useCclinkStore } from '../../stores'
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
import type { AgentMessage } from '../../types'
import { useImageImport } from '../agent-conversations/use-image-import'
import type { TransientImageAttachment } from '@shared/image-attachment'
import { openRemoteFileFromConversation } from './remote-file-navigation'
import { pendingRemotePause, remoteAgentComposerKey } from './remote-message-queue-state'
import {
  findReplyableRemoteQuestion,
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
  sessionId?: string
}): React.ReactElement {
  const sessions = useCclinkStore((state) => state.sessions)
  const messages = useCclinkStore((state) => state.messages)
  const selectedSessionId = useCclinkStore((state) => state.selectedSessionId)
  const loading = useCclinkStore((state) => state.loading)
  const error = useCclinkStore((state) => state.error)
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
  const [stopTarget, setStopTarget] = useState<string | null>(null)
  const [remoteStatus, setRemoteStatus] = useState<RemoteStatus | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [controlStates, setControlStates] = useState<
    Record<string, { submitting: boolean; error: string | null }>
  >({})
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const workspaceTarget = useMemo<WorkspaceTarget>(
    () => ({ ref: workspaceRef, generation: workspaceGeneration }),
    [workspaceGeneration, workspaceRef],
  )
  const workspaceSessions = useMemo(
    () =>
      sessions.filter(
        (session) =>
          session.status !== 'archived' &&
          session.serverId === workspaceRef.endpointId &&
          session.workspaceId === workspaceRef.workspaceId,
      ),
    [sessions, workspaceRef.endpointId, workspaceRef.path, workspaceRef.workspaceId],
  )
  const activeSession = sessionId
    ? (workspaceSessions.find((session) => session.id === sessionId) ?? null)
    : (workspaceSessions.find((session) => session.id === selectedSessionId) ??
      workspaceSessions[0] ??
      null)
  const activeMessages = activeSession ? (messages[activeSession.id] ?? []) : []
  const activeSessionId = activeSession?.id ?? null
  const stopping = !!activeSessionId && stopTarget === activeSessionId

  // An unavailable pinned tab must never bind the new-session draft during a refresh.
  const remoteWorkspaceKey = remoteAgentComposerKey(workspaceRef, sessionId ?? activeSessionId)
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
  const sending = Boolean(queue?.dispatchId)
  const running = activeSession?.status === 'active' || Boolean(queue?.awaitingCompletion)
  const imageUploadProgress = queue?.uploadProgress ?? null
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
    void (async () => {
      try {
        const connected = await connectRealtime()
        if (!connected) {
          throw new Error(useCclinkStore.getState().error || 'CCLink 远程连接失败')
        }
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
    if (imageImport.blocked) return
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
    if (!imageUploadId || imageUploadProgress?.phase === 'sending') return
    useCclinkStore
      .getState()
      .pauseRemoteMessageQueue(remoteWorkspaceKey, '图片上传已取消，请检查后继续队列')
    await window.cclinkStudio.cclink.cancelAgentImageUpload({ uploadId: imageUploadId })
  }

  const imageImport = useImageImport(
    `remote:${remoteWorkspaceKey}`,
    pendingImages,
    () => useCclinkStore.getState().remoteAgentImages[remoteWorkspaceKey] ?? [],
    (images) => {
      if (isWorkspaceTargetCurrent(workspaceTarget))
        addRemoteAgentImages(remoteWorkspaceKey, images)
    },
    imageInputAvailable ? undefined : '当前远程 Agent 未声明图片输入能力',
  )
  const stopRemoteRun = async (): Promise<void> => {
    if (!activeSession || activeSession.status !== 'active' || stopping) return
    if (!agentAvailable || !isWorkspaceTargetCurrent(workspaceTarget)) return
    setStopTarget(activeSession.id)
    try {
      const stopped = await stopAgentRun(workspaceRef, activeSession.id)
      showToast(
        stopped
          ? '远端已接受停止请求，等待任务结束'
          : useCclinkStore.getState().error || '停止远程任务失败',
        stopped ? 'success' : 'error',
      )
    } finally {
      setStopTarget((id) => (id === activeSession.id ? null : id))
    }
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

  const updateControlState = (
    id: string,
    next: { submitting: boolean; error: string | null },
  ): void => setControlStates((current) => ({ ...current, [id]: next }))

  const online = () =>
    isWorkspaceTargetCurrent(workspaceTarget) &&
    useCclinkStore.getState().realtime.state === 'online'
  const canRespond = () => agentAvailable && online()
  const approvalKey = (message: Extract<CclinkRemoteMessage, { type: 'agentTool' }>) =>
    JSON.stringify([remoteWorkspaceKey, message.id, message.tool.requestId, message.tool.id])
  const decideToolApproval = async (
    message: Extract<CclinkRemoteMessage, { type: 'agentTool' }>,
    approved: boolean,
  ): Promise<void> => {
    const controlKey = approvalKey(message)
    if (
      !activeSession ||
      !message.tool.requestId ||
      controlStates[controlKey]?.submitting ||
      !canRespond()
    )
      return
    updateControlState(controlKey, { submitting: true, error: null })
    try {
      const result = await window.cclinkStudio.cclink.resolveToolApproval({
        ref: workspaceRef,
        sessionId: activeSession.id,
        requestId: message.tool.requestId,
        toolUseId: message.tool.id,
        approved,
      })
      if (!result.success) throw new Error(result.error || '远程审批发送失败')
      await loadMessages(activeSession.id)
      updateControlState(controlKey, { submitting: false, error: null })
    } catch (failure) {
      updateControlState(controlKey, {
        submitting: false,
        error: failure instanceof Error ? failure.message : String(failure),
      })
    }
  }

  const answerQuestion = async (
    message: Extract<CclinkRemoteMessage, { type: 'userQuestion' }>,
    source: RemoteQuestionAnswerSource,
  ): Promise<void> => {
    if (!activeSession || replying || !canRespond()) return
    const accepted = await useCclinkStore
      .getState()
      .answerRemoteQuestion(workspaceRef, activeSession.id, message.id, source)
    if (!accepted) {
      showToast(useCclinkStore.getState().error || '远程问题回答失败，原内容已保留', 'error')
    }
  }

  const conversationId = activeSession?.id ?? `remote:${workspaceRef.workspaceId}`
  const timeline = activeMessages.flatMap((message): AgentPanelTimelineItem[] => {
    if (message.type === 'userQuestion') {
      if (permissionMode === 'full' && message.answered) return []
      return [
        {
          kind: 'question',
          id: JSON.stringify([message.id, message.requestId, message.toolUseId]),
          question: {
            id: message.id,
            title: 'Agent 需要你的选择',
            answered: message.answered,
            status: message.status,
            resolution: message.resolution,
            submitting: replying,
            disabled: !agentAvailable,
            error: questionControl?.questionId === message.id ? questionControl.error : null,
            replyText: questionControl?.replyTexts[message.id],
            onReplyInComposer:
              pendingQuestion?.id === message.id && agentAvailable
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
  const toolPermissions: AgentPanelPermissionModel[] = activeMessages.flatMap((message) => {
    if (
      message.type !== 'agentTool' ||
      !message.tool.requiresApproval ||
      !message.tool.requestId ||
      (message.tool.state !== 'pending' && message.tool.state !== 'executing')
    ) {
      return []
    }
    const state = controlStates[approvalKey(message)]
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
            disabled: !agentAvailable || state?.submitting,
            onInvoke: () => void decideToolApproval(message, false),
          },
          {
            id: 'approve',
            label: state?.submitting ? '等待 Agent 确认…' : '允许本次操作',
            tone: 'approve',
            disabled: !agentAvailable || state?.submitting,
            onInvoke: () => void decideToolApproval(message, true),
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
      ],
      actions: [
        {
          id: 'reject',
          label: '拒绝',
          tone: 'reject',
          disabled: realtimeState !== 'online',
          onInvoke: () => {
            if (online()) void respondPermission(permission.serverId, permission.requestId, false)
          },
        },
        {
          id: 'approve',
          label: '仅本次允许',
          tone: 'approve',
          disabled: realtimeState !== 'online',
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
        device: {
          name: machineName,
          detail: '在 ' + machineName + ' 上运行 · ' + workspaceRef.path,
        },
        status: agentVisualStatus,
        diagnostics,
        context: { activeWorkspaceRef: workspaceRef, scope: { kind: 'all' } },
        notices: [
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
        permissions: [...filePermissions, ...toolPermissions],
        timeline,
        onOpenFilePath: (path) => {
          if (!openRemoteFileFromConversation(workspaceRef, path)) {
            showToast('文件路径不在当前远程工作空间内', 'error')
          }
        },
        syncing: loading,
        input: {
          textareaRef: inputRef,
          reply: replying ? 'submitting' : pendingQuestion ? 'pending' : undefined,
          directSending: Boolean(queue?.directSubmission && !draft.trim() && !pendingImages.length),
          queue: {
            items: queue?.items ?? [],
            pauseReason: pendingRemotePause(queue),
            dispatchId: queue?.dispatchId || (replying ? questionControl?.queuedMessageId : null),
            reply: pendingQuestion
              ? {
                  canReply: (id) => {
                    const item = queue?.items.find((item) => item.id === id)
                    return Boolean(
                      agentAvailable &&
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
          onChange: (content) => setRemoteAgentDraft(remoteWorkspaceKey, content),
          onSubmit: submit,
          onStop: imageUploadId ? cancelImageUpload : stopRemoteRun,
          cancellingUpload: Boolean(imageUploadId),
          stopping,
          available: agentAvailable,
          running: sending || running,
          stopCapability: imageUploadId
            ? imageUploadProgress?.phase === 'sending'
              ? { state: 'disabled', reason: '图片已上传，正在发送消息' }
              : { state: 'enabled' }
            : !agentAvailable
              ? { state: 'disabled', reason: agentVisualStatus.detail }
              : stopping && stopAvailability.state === 'enabled'
                ? { state: 'disabled', reason: '正在请求远端停止' }
                : stopAvailability,
          uploadProgress: imageUploadProgress
            ? {
                label:
                  imageUploadProgress.phase === 'sending'
                    ? '图片已上传，正在发送消息…'
                    : `正在上传第 ${Math.max(1, imageUploadProgress.imageIndex)}/${imageUploadProgress.imageCount} 张图片`,
                percent: imageUploadProgress.percent,
              }
            : undefined,
          unavailable: agentAvailable ? undefined : agentVisualStatus.detail,
          enhancements: {
            images: {
              items: pendingImages,
              preparation: imageImport,
              onApprove: (image) => addRemoteAgentImages(remoteWorkspaceKey, [image]),
              onRemove: (imageId) => removeRemoteAgentImage(remoteWorkspaceKey, imageId),
            },
          },
          toolbar: {
            runtime: { label: 'CCLink Agent', fixedReason: '运行环境由已配对设备管理' },

            ...permission,
            imageDisabledReason: !imageInputAvailable
              ? '当前远程 Agent 未声明图片输入能力'
              : pendingQuestion
                ? '当前问题只接收文字回复'
                : undefined,
            onAddImages: imageImport.add,
          },
        },
      }}
    />
  )
}

export function toUnifiedRemoteMessage(
  message: Exclude<CclinkRemoteMessage, { type: 'userQuestion' }>,
): AgentMessage {
  if (message.type === 'agentTool') {
    const stateLabels = {
      pending: '等待执行',
      executing: '正在执行',
      completed: '执行完成',
      failed: '执行失败',
      denied: '已拒绝',
    } as const
    const result =
      message.tool.error ||
      message.tool.output ||
      (message.tool.state === 'completed' ||
      message.tool.state === 'failed' ||
      message.tool.state === 'denied'
        ? stateLabels[message.tool.state]
        : null)
    return {
      id: message.id,
      role: 'assistant',
      timestamp: message.timestamp,
      rawText: `${message.tool.name}${result ? `\n${result}` : ''}`,
      isStreaming: message.tool.state === 'pending' || message.tool.state === 'executing',
      content: [
        {
          type: 'tool_use',
          id: message.tool.id,
          name: message.tool.name,
          input: message.tool.input ?? {},
        },
        ...(result
          ? [
              {
                type: 'tool_result' as const,
                tool_use_id: message.tool.id,
                content: result,
                is_error: message.tool.state === 'failed' || message.tool.state === 'denied',
              },
            ]
          : []),
      ],
    }
  }
  return {
    id: message.id,
    role: message.type === 'agentText' ? 'assistant' : message.type,
    timestamp: message.timestamp,
    rawText: message.content,
    content: [{ type: 'text', text: message.content }],
    ...(message.type === 'user' && message.images?.length
      ? {
          resources: message.images.map((sourceUrl, index) => ({
            id: `${message.id}:image:${index + 1}`,
            kind: 'image' as const,
            label: `图片 ${index + 1}`,
            detail: sourceUrl,
            ref: { type: 'image' as const, sourceUrl },
          })),
        }
      : {}),
  }
}
