import {
  EDIT_PAUSE,
  shouldEnqueue,
  removeWaiting,
  takeForEditing,
} from '../agent-conversations/conversation-queue'
import { AGENT_FOLLOW_UP, followUpButtons } from '../agent-conversations/follow-up-actions'
import { useCommandShortcutLabel } from '../shortcuts/use-command-shortcut-label'
import { codexHostSteerReason } from './codexhost-steer'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  CODEXHOST_HARNESS_LABEL,
  CODEXHOST_IMAGE_HARNESSES,
  NATIVE_CODEX_OPTION,
  type CodexHostHarnessOption,
  type CodexHostInteractionView,
  type CodexHostItemView,
  type CodexHostLinkState,
  type CodexHostSessionHarness,
  type CodexHostTurnView,
} from '@shared/codexhost-session'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { TransientImageAttachment } from '@shared/image-attachment'
import { useImageImport } from '../agent-conversations/use-image-import'
import {
  AgentPanelView,
  type AgentPanelVariant,
  type AgentPanelViewModel,
  type AgentPanelTimelineItem,
  type AgentPanelPermissionModel,
} from '../../components/agent-panel/agent-panel-view'
import type { AgentMessage } from '../../types'
import { useAppPageStore } from '../../stores/app-page-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useUIStore } from '../../stores/ui-store'
import { useToastStore } from '../../components/common/Toast'
import { copyTextToClipboard } from '../../utils/clipboard'
import { useComposerHistory } from '../agent-composer/use-composer-history'
import { collectUnifiedDiagnosticReport } from '../diagnostics/unified-diagnostic-report'
import { AGENT_FOCUS_COMPOSER_EVENT, composerFocusMatches } from '../markdown/markdown-navigation'
import {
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

const LINK_TEXT: Record<CodexHostLinkState, string> = {
  idle: '未连接',
  connecting: '连接中',
  online: '已连接',
  reconnecting: '重连中',
  offline: '离线',
  'auth-failed': '令牌失效',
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

export function useWorkspaceEntry(workspaceRef: RemoteWorkspaceRef) {
  const key = workspaceRefKey(workspaceRef)!
  const entry = useCodexHostSessionStore((state) => state.workspaces[key])
  const link = useCodexHostSessionStore((state) => state.links[workspaceRef.endpointId])
  useEffect(() => {
    startCodexHostSessionSync()
    void useCodexHostSessionStore.getState().loadWorkspace(workspaceRef)
  }, [workspaceRef])
  return { entry, link: link ?? entry?.data?.link ?? 'idle' }
}

export function CodexHostAgentPanel({
  workspaceRef,
  variant = 'side',
}: {
  workspaceRef: RemoteWorkspaceRef
  variant?: AgentPanelVariant
}): React.ReactElement {
  return (
    <CodexHostController
      key={workspaceRefKey(workspaceRef)}
      workspaceRef={workspaceRef}
      variant={variant}
    />
  )
}

function CodexHostController({
  workspaceRef,
  variant,
}: {
  workspaceRef: RemoteWorkspaceRef
  variant: AgentPanelVariant
}): React.ReactElement {
  const { entry, link } = useWorkspaceEntry(workspaceRef)
  const sessionId = entry?.selectedSessionId ?? null
  const view = useCodexHostSessionStore((state) => (sessionId ? state.views[sessionId] : undefined))
  const notice = useCodexHostSessionStore((state) =>
    sessionId ? state.syncNotices?.[sessionId] : undefined,
  )
  const viewError = useCodexHostSessionStore((state) =>
    sessionId ? state.viewErrors[sessionId] : undefined,
  )
  const chatVisible = useUIStore((state) => state.agentContentMode !== 'list')
  const activity = useCodexHostSessionStore((state) =>
    sessionId ? state.activities[sessionId] : undefined,
  )
  useEffect(() => {
    if (sessionId && activity && chatVisible)
      useCodexHostSessionStore.getState().markSeen(sessionId)
  }, [sessionId, activity, chatVisible])
  const [harness, setHarness] = useState<CodexHostSessionHarness>('codex')
  const [probeRevision, setProbeRevision] = useState(0)
  const [external, setExternal] = useState<CodexHostHarnessOption[] | null>(null)
  const options: CodexHostHarnessOption[] = [NATIVE_CODEX_OPTION, ...(external ?? [])]
  const fullAccess = useSettingsStore((state) => state.settings.permissionMode === 'full')
  const acknowledged = useRef(new Set<string>())
  const [probeError, setProbeError] = useState('')
  useEffect(() => {
    let current = true
    setExternal(null)
    setHarness('codex')
    setProbeError('')
    if (!sessionId && link === 'online') {
      void window.cclinkStudio.codexHostWorkspace
        .listSessions({ ref: workspaceRef, probeHarnesses: true })
        .then((result) => {
          if (!current) return
          if (!result.success) {
            setProbeError(result.error.message)
            return
          }
          const available = result.value.harnesses ?? []
          setExternal(available.filter((option) => option.id !== 'codex'))
        })
        .catch(() => {
          if (current) setProbeError('无法读取远端 AI 状态')
        })
    }
    return () => {
      current = false
    }
  }, [workspaceRef, sessionId, link, probeRevision])
  const inputRef = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const focus = (event: Event): void => {
      if (composerFocusMatches(event)) inputRef.current?.focus()
    }
    window.addEventListener(AGENT_FOCUS_COMPOSER_EVENT, focus)
    return () => window.removeEventListener(AGENT_FOCUS_COMPOSER_EVENT, focus)
  }, [])
  const draftKey = sessionId ?? 'new:' + workspaceRefKey(workspaceRef)
  const { text: draft, images } =
    useCodexHostSessionStore((state) => state.drafts[draftKey]) ?? EMPTY_DRAFT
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

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [consent, setConsent] = useState<null | {
    text: string
    images: TransientImageAttachment[]
  }>(null)
  const imagesRef = useRef(images)
  imagesRef.current = images
  useEffect(() => {
    setConsent(null)
    setError(null)
  }, [sessionId])
  const machineName = entry?.data?.machineName ?? workspaceRef.endpointName ?? 'CodexHost'
  const session = entry?.data?.sessions.find((item) => item.id === sessionId) ?? view?.session
  const lastTurn = view?.turns.at(-1)
  const active =
    Boolean(view?.activeTurnId) || (lastTurn ? ACTIVE_STATES.has(lastTurn.state) : false)
  const connected = link === 'online'
  const queue = useCodexHostSessionStore((state) =>
    sessionId ? state.outboxes[sessionId] : undefined,
  )
  const updateQueue = useCodexHostSessionStore((state) => state.updateOutbox)
  const enqueue = Boolean(sessionId && shouldEnqueue(active, queue?.items, queue?.pauseReason))
  const removeQueued = (id: string) =>
    sessionId &&
    updateQueue(sessionId, (b) => ({
      ...b,
      items: removeWaiting(b.items, id, b.dispatchId),
    }))
  const canSend =
    (sessionId ||
      options.some(
        (option) =>
          option.id === harness &&
          option.ready &&
          (option.verified || acknowledged.current.has(option.id)),
      )) &&
    connected &&
    (!enqueue || (entry?.data?.chatEnabled && !viewError && lastTurn?.state !== 'stopping')) &&
    !busy &&
    !view?.removed
  const imageHarness = sessionId ? session?.harness : harness
  const imagesUnavailable =
    imageHarness && !CODEXHOST_IMAGE_HARNESSES.includes(imageHarness)
      ? '这个远端 AI 暂不支持发送图片'
      : undefined
  const imageImport = useImageImport(
    'codexhost:' + workspaceRefKey(workspaceRef) + ':' + (sessionId ?? 'new'),
    images,
    // Of the session the pictures were added in, even when another one is open by then.
    useCallback(
      () => (useCodexHostSessionStore.getState().drafts[draftKey] ?? EMPTY_DRAFT).images,
      [draftKey],
    ),
    useCallback(
      (added: TransientImageAttachment[]) => setImages((current) => [...current, ...added]),
      [setImages],
    ),
    imagesUnavailable,
  )
  const addImages = (files: File[]): void => {
    const picked = files.filter((file) => file.type.startsWith('image/'))
    if (picked.length === 0) return
    if (imagesUnavailable) setError(imagesUnavailable)
    else imageImport.add(picked)
  }
  const hasContent = Boolean(draft.trim()) || images.length > 0

  const send = async (
    text: string,
    attached: TransientImageAttachment[] = imagesRef.current,
    chatConfirmed = false,
  ): Promise<void> => {
    const message = text.trim()
    const clearDraft = () =>
      updateDraft(draftKey, (current) =>
        current.text.trim() === message && current.images === attached ? EMPTY_DRAFT : current,
      )
    if ((!message && attached.length === 0) || !canSend) return
    if (attached.length > 0 && imageImport.blocked) return
    if (!fullAccess && !chatConfirmed && !entry?.data?.chatEnabled) {
      setConsent({ text: message, images: attached })
      return
    }
    if (sessionId && enqueue) {
      try {
        enqueueCodexHostMessage(sessionId, message, attached, view)
        setError(null)
        clearDraft()
      } catch (error) {
        setError(error instanceof Error ? error.message : String(error))
      }
      return
    }
    const withImages = attached.length > 0 ? { images: attached } : {}
    setBusy(true)
    setError(null)
    try {
      const api = window.cclinkStudio.codexHostWorkspace
      // Sending the first message is the explicit user action. Merely viewing a machine never starts chat.
      if (fullAccess && !entry?.data?.chatEnabled) {
        const result = await api.setChatEnabled({
          machineId: workspaceRef.endpointId,
          enabled: true,
        })
        if (!result.success) throw new Error(result.error.message)
        await useCodexHostSessionStore.getState().loadWorkspace(workspaceRef)
      }
      if (sessionId) {
        const cancel = useCodexHostSessionStore.getState().trackLocalSend(sessionId, message)
        try {
          const result = await sendToCodexHostSession(sessionId, message, attached, true)
          if (!result.success && result.error.code === 'BUSY') {
            // Another client started a turn meanwhile: send after it, not into it.
            cancel()
            const store = useCodexHostSessionStore.getState()
            await store.loadSession(sessionId)
            const latest = useCodexHostSessionStore.getState().views[sessionId]
            enqueueCodexHostMessage(sessionId, message, attached, latest)
            clearDraft()
            return
          }
          if (!result.success) throw new Error(result.error.message)
        } catch (error) {
          cancel()
          throw error
        }
        await useCodexHostSessionStore.getState().loadSession(sessionId)
      } else {
        const result = await api.createSession({
          ref: workspaceRef,
          harness,
          text: message,
          ...withImages,
        })
        if (!result.success) throw new Error(result.error.message)
        const store = useCodexHostSessionStore.getState()
        store.trackLocalSend(result.value.id, message)
        store.select(workspaceRef, result.value.id)
        await store.loadWorkspace(workspaceRef)
      }
      clearDraft()
    } catch (sendError) {
      setError(sendError instanceof Error ? sendError.message : String(sendError))
    } finally {
      setBusy(false)
    }
  }

  const stop = async (): Promise<void> => {
    if (!sessionId) return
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
      setError(error instanceof Error ? error.message : String(error))
    }
  }

  // Facts only, as ADR 0045 §8 allows: no titles, messages, commands, paths or tokens.
  const copyDiagnostics = async (): Promise<void> => {
    const toast = useToastStore.getState()
    try {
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
      await copyTextToClipboard(await collectUnifiedDiagnosticReport({ agentReport }))
      toast.show('完整诊断日志已复制', 'success')
    } catch (copyError) {
      toast.show('复制诊断日志失败: ' + String(copyError), 'error')
    }
  }

  const select = (id: string) =>
    useCodexHostSessionStore.getState().select(workspaceRef, id || null)
  const currentName =
    session?.harnessName ??
    (session &&
      (Object.hasOwn(CODEXHOST_HARNESS_LABEL, session.harness)
        ? CODEXHOST_HARNESS_LABEL[session.harness]
        : session.harness))
  const notices: AgentPanelViewModel['notices'] = []
  const steering = useCodexHostSessionStore((state) =>
    sessionId ? state.steering[sessionId] : undefined,
  )
  const steerKey = useCommandShortcutLabel(AGENT_FOLLOW_UP.supplement.id)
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
        ? { detail: steering.content }
        : {}),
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
  if (link === 'auth-failed')
    notices.push({
      id: 'auth',
      tone: 'error',
      title: machineName + ' 的登录凭据已失效。',
      actions: [
        {
          id: 'update',
          label: '前往远程设备与主机更新连接 ↗',
          onInvoke: () => useAppPageStore.getState().openSettings('remote-devices'),
        },
      ],
    })
  if (link === 'offline' || link === 'reconnecting')
    notices.push({
      id: 'offline',
      tone: 'warning',
      title: machineName + ' 的 CodexHost ' + LINK_TEXT[link] + '，当前仅只读查看',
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
          onInvoke: () =>
            window.dispatchEvent(
              new CustomEvent('codexhost-refresh-tree', { detail: workspaceRefKey(workspaceRef) }),
            ),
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
    ['send', error],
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
  const messages = useMemo(
    () => projected.flatMap((item) => (item.kind === 'message' ? [item.message] : [])),
    [projected],
  )
  const timeline = [...projected]
  const historyKeyDown = useComposerHistory({
    conversationId: draftKey,
    messages,
    value: draft,
    onValueChange: setDraft,
    textareaRef: inputRef,
  })
  const permissions: AgentPanelPermissionModel[] = []
  for (const interaction of view?.interactions ?? []) {
    const respond = async (actionId: string, answers?: Record<string, string[]>) => {
      if (!sessionId || busy) return
      setBusy(true)
      setError(null)
      const unsettle = settleHere(sessionId, [interaction])
      try {
        const result = await window.cclinkStudio.codexHostWorkspace.respond({
          sessionId,
          requestId: interaction.requestId,
          epoch: interaction.epoch,
          actionId,
          answers,
        })
        if (!result.success) {
          unsettle()
          setError(result.error.message)
        }
        await useCodexHostSessionStore.getState().loadSession(sessionId)
      } catch {
        unsettle()
        setError('无法提交，请刷新会话后重试')
      } finally {
        setBusy(false)
      }
    }
    const card = projectInteraction(
      interaction,
      sessionId!,
      busy || !connected || !entry?.data?.chatEnabled,
      respond,
    )
    if (card.question) timeline.push(card.question)
    if (card.permission) permissions.push(card.permission)
  }
  const model: AgentPanelViewModel = {
    runtime: 'remote',
    variant,
    timelineKey: JSON.stringify([workspaceRefKey(workspaceRef), sessionId]),
    header: {
      title: session?.title ?? '新会话',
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
      runtimeLabel: [currentName, machineName].filter(Boolean).join(' · '),
      status: {
        tone: connected ? 'ready' : link === 'connecting' ? 'connecting' : 'unavailable',
        label: LINK_TEXT[link],
        detail: machineName,
      },
      diagnostics: {
        state: 'enabled',
        label: '复制完整诊断日志',
        onInvoke: () => void copyDiagnostics(),
      },
    },
    contextChips: [],
    notices,
    activities: [],
    permissions,
    timeline,
    empty: {
      title: '在 ' + machineName + ' 上和 AI 对话',
      description:
        'AI 运行在那台电脑上，可以读写这个项目。会话列表包含在那台电脑的 Codex Desktop、CodexHost 等客户端里建的会话，可以直接接着聊。支持文字和图片，无法使用 Studio 的本地工具、文件附件和技能。',
    },
    composer: {
      textareaRef: inputRef,
      maxLength: 100000,
      value: draft,
      onChange: setDraft,
      inputLabel: 'CodexHost 消息',
      allowQueueWhileRunning: true,
      commandTarget: target && {
        codexHost: true,
        conversationId: target.sessionId,
        workspaceKey: target.workspaceKey,
        runId: target.turnId ?? null,
        epoch: target.epoch,
      },
      followUps: target
        ? followUpButtons(
            target,
            (action) => codexHostSteerReason(target, action),
            setError,
            externalAgent ? '远端可能停止本轮后继续，原队列将暂停' : undefined,
          )
        : undefined,
      hint:
        active && externalAgent && steerKey
          ? steerKey + ' 改变方向，部分远端 AI 会停止本轮后继续并暂停队列'
          : undefined,
      submitLabel: enqueue ? '加入队列' : '发送',
      queue:
        queue && sessionId
          ? {
              ...queue,
              canEdit: !hasContent && !imageImport.busy,
              onEdit(id) {
                const state = useCodexHostSessionStore.getState()
                const current = state.outboxes[sessionId]
                const input = state.drafts[sessionId] ?? EMPTY_DRAFT
                const edit = takeForEditing(
                  current?.items,
                  id,
                  current?.dispatchId,
                  input.text,
                  input.images,
                )
                if (!edit) return
                updateQueue(sessionId, (b) => ({
                  ...b,
                  items: edit.remaining,
                  pauseReason: EDIT_PAUSE,
                }))
                setDraft(edit.item.content)
                setImages(() => edit.item.pendingImages)
                inputRef.current?.focus()
              },
              onRemove: removeQueued,
              onPause: () =>
                updateQueue(sessionId, (b) => ({ ...b, pauseReason: '已暂停自动发送' })),
              onResume: () => void useCodexHostSessionStore.getState().advance(sessionId, true),
            }
          : undefined,
      placeholder: connected
        ? enqueue
          ? ['Enter 加入队列', active && steerKey && steerKey + ' 改变方向', 'Shift+Enter 换行']
              .filter(Boolean)
              .join(' · ')
          : imagesUnavailable
            ? '继续提问…'
            : '继续提问，或粘贴图片…'
        : machineName + ' 的 CodexHost ' + LINK_TEXT[link] + '，暂不能发送',
      canSubmit: Boolean(
        !(steering?.status === 'pending' && steering.content === draft.trim()) &&
        canSend &&
        hasContent &&
        !(images.length > 0 && imageImport.blocked),
      ),
      submitting: active,
      onSubmit: () => send(draft),
      onPaste: (event) => {
        const files = Array.from(event.clipboardData.files)
        if (!files.some((file) => file.type.startsWith('image/'))) return
        event.preventDefault()
        addImages(files)
      },
      onDragOver: (event) => {
        if (Array.from(event.dataTransfer.items).some((item) => item.kind === 'file'))
          event.preventDefault()
      },
      onDrop: (event) => {
        const files = Array.from(event.dataTransfer.files)
        if (!files.some((file) => file.type.startsWith('image/'))) return
        event.preventDefault()
        addImages(files)
      },
      enhancements: {
        images: {
          items: images,
          onRemove: (id) => setImages((current) => current.filter((image) => image.id !== id)),
          onApprove: (approved) =>
            setImages((current) =>
              current.map((image) => (image.id === approved.id ? approved : image)),
            ),
          preparation: imageImport,
        },
      },
      onKeyDownBeforeSubmit: historyKeyDown,
      onStop: stop,
      stopLabel: lastTurn?.state === 'stopping' ? '正在停止' : '停止',
      stopCapability: {
        state:
          connected &&
          view?.activeTurnId &&
          view.epoch &&
          !queue?.replacement &&
          lastTurn?.state !== 'stopping'
            ? 'enabled'
            : 'disabled',
      },
      actionBar: {
        kind: 'simple',
        hint: currentName ?? '',
        location: {
          label: '在 ' + machineName + ' 上运行',
          detail:
            'AI 运行在那台电脑上，可以读写这个项目；不能使用 Studio 的本地工具、文件附件和技能。退出 Studio 不会停止那台电脑上的任务。',
        },
        ...(imagesUnavailable
          ? {}
          : { addImages: { disabled: !connected || imageImport.busy, onAdd: addImages } }),
        ...(!sessionId
          ? {
              selector: {
                label: '选择 AI',
                value: harness,
                options: [
                  ...options.map((o) => ({
                    value: o.id,
                    label: o.name,
                    detail:
                      [o.verified ? '' : '未经 Studio 验证', o.reason]
                        .filter(Boolean)
                        .join(' · ') || undefined,
                    disabled: !o.ready,
                  })),
                  ...(probeError || (connected && external === null)
                    ? [{ value: '', label: probeError || '正在读取其他 AI…', disabled: true }]
                    : []),
                ],
                onChange: (id: string) => {
                  const option = options.find((o) => o.id === id && o.ready)
                  if (!option) return
                  if (!fullAccess && !option.verified && !acknowledged.current.has(id)) {
                    if (
                      !window.confirm(
                        '审批与提问行为未经 Studio 验证，可能卡在等待审批。继续使用 ' +
                          option.name +
                          '？',
                      )
                    )
                      return
                    acknowledged.current.add(id)
                  }
                  setHarness(id)
                },
              },
              action: {
                id: 'refresh',
                label: '刷新 AI 状态',
                disabled: !connected,
                onInvoke: () => setProbeRevision((v) => v + 1),
              },
            }
          : {}),
      },
    },
  }
  return (
    <div className="chs-panel" data-codexhost-agent-panel={workspaceRef.endpointId}>
      <AgentPanelView model={model} />
      {consent && (
        <ChatConsentDialog
          machineId={workspaceRef.endpointId}
          machineName={machineName}
          onCancel={() => setConsent(null)}
          onConfirmed={async () => {
            const { text, images: attached } = consent
            setConsent(null)
            await useCodexHostSessionStore.getState().loadWorkspace(workspaceRef)
            await send(text, attached, true)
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
          disabled,
          questions: interaction.questions.map((q) => ({
            id: q.id,
            question: q.prompt,
            optional: q.optional,
            freeText: q.freeText,
            multiSelect: q.multiple,
            options: q.choices.map((label) => ({ label })),
          })),
          onSubmitChoices: (answers: Record<string, string[]>) => respond('answer', answers),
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
        push({
          id,
          role: 'user',
          timestamp: turn.startedAt ?? 0,
          content: [
            {
              type: 'text',
              text:
                (synced?.includes(item.id) ? '同步追加 · ' : '') +
                item.text +
                (item.images ? (item.text ? '\n\n' : '') + '🖼 ' + item.images + ' 张图片' : ''),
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
    if (QUIET_STATES.has(turn.state) || (turn.state === 'running' && reply?.isStreaming)) continue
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

function ChatConsentDialog({
  machineId,
  machineName,
  onCancel,
  onConfirmed,
}: {
  machineId: string
  machineName: string
  onCancel(): void
  onConfirmed(): void | Promise<void>
}): React.ReactElement {
  const [checked, setChecked] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <div className="chs-dialog-backdrop">
      <div
        className="chs-dialog"
        role="dialog"
        aria-label={`开启 ${machineName} 的 CodexHost 对话`}
      >
        <strong>开启 {machineName} 的 CodexHost 对话</strong>
        <p>即将允许 Studio 向 {machineName} 上的 CodexHost 发起 AI 对话。请知悉：</p>
        <ol>
          <li>
            CodexHost 登录令牌拥有这台电脑的完整控制权限，与 Web、手机端共用，无法单独吊销 Studio。
          </li>
          <li>这个开关只是 Studio 侧的确认，不是系统级的安全隔离。</li>
          <li>
            对话沿用本地权限设置。“自动”会放行可核实的常规操作，需要审核时会把本轮指令和操作交给独立
            AI 审核。
          </li>
          <li>“完全访问”下，Studio 会自动批准从这里发起的命令和文件修改，并让 AI 自行处理提问。</li>
        </ol>
        <label>
          <input
            type="checkbox"
            checked={checked}
            onChange={(event) => setChecked(event.target.checked)}
          />
          我已了解以上风险，允许在这台电脑上发起对话
        </label>
        {error && <div className="chs-error">{error}</div>}
        <div className="chs-dialog-actions">
          <button type="button" onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            disabled={!checked}
            onClick={async () => {
              const result = await window.cclinkStudio.codexHostWorkspace.setChatEnabled({
                machineId,
                enabled: true,
              })
              if (!result.success) {
                setError(result.error.message)
                return
              }
              await onConfirmed()
            }}
          >
            确认开启并发送
          </button>
        </div>
      </div>
    </div>
  )
}
