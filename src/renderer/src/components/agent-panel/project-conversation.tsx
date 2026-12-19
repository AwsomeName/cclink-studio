import { useEffect, useMemo, type RefObject } from 'react'
import { workspaceRefLabel } from '@shared/workspace-ref'
import { buildActiveContextChips } from '../../features/agent-conversations/view-model'
import type { QueueFacts } from '../../features/agent-conversations/queued-message-list'
import { useComposerHistory } from '../../features/agent-composer/use-composer-history'
import {
  AGENT_FOLLOW_UP,
  followUpButtons,
} from '../../features/agent-conversations/follow-up-actions'
import {
  queueFull,
  shouldEnqueue,
  QUEUE_FULL,
} from '../../features/agent-conversations/conversation-queue'
import { useCommandShortcutLabel } from '../../features/shortcuts/use-command-shortcut-label'
import {
  AGENT_FOCUS_COMPOSER_EVENT,
  composerFocusMatches,
} from '../../features/markdown/markdown-navigation'
import { useToastStore } from '../common/Toast'
import {
  AgentPanelView,
  type AgentPanelViewModel,
  type AgentPanelComposerModel,
} from './agent-panel-view'

type FollowUpTarget = Parameters<typeof followUpButtons>[0]
type InputFacts = Pick<
  AgentPanelComposerModel,
  | 'value'
  | 'onChange'
  | 'onSubmit'
  | 'onStop'
  | 'stopCapability'
  | 'maxLength'
  | 'disabled'
  | 'uploadProgress'
  | 'enhancements'
> & {
  queue?: QueueFacts
  toolbar: Omit<AgentPanelComposerModel['toolbar'], 'loading'>
  textareaRef: RefObject<HTMLTextAreaElement | null>
  available: boolean
  hasContent?: boolean
  running: boolean
  stopping?: boolean
  unavailable?: string
  reading?: boolean
  compacting?: boolean
  reply?: 'pending' | 'submitting'
  directSending?: boolean
  cancellingUpload?: boolean
  reviewConversationId?: string
  followUp?: {
    target: FollowUpTarget
    unavailable: Parameters<typeof followUpButtons>[1]
    onError: Parameters<typeof followUpButtons>[2]
    steerSupported: boolean
    restart?: 'possible' | 'required'
  }
}

export interface ProjectSession extends Pick<
  AgentPanelViewModel,
  | 'variant'
  | 'runtime'
  | 'timelineKey'
  | 'timeline'
  | 'permissions'
  | 'notices'
  | 'onOpenFilePath'
  | 'restoreArchived'
> {
  title: string
  device?: AgentPanelViewModel['header']['device']
  editTitle?: AgentPanelViewModel['header']['editTitle']
  status: AgentPanelViewModel['header']['status']
  diagnostics: AgentPanelViewModel['header']['diagnostics']
  context: Parameters<typeof buildActiveContextChips>[0]
  activities?: AgentPanelViewModel['activities']
  syncing?: boolean
  cost?: number | null
  input: InputFacts
}

export function composerPresentation(
  input: InputFacts,
  variant: ProjectSession['variant'],
  steerKey: string | null,
) {
  const { queue, reading, reply, followUp, toolbar, compacting, running } = input
  const submitting = Boolean(running || compacting)
  const enqueue = !reading && !reply && shouldEnqueue(submitting, queue?.items, queue?.pauseReason)
  const full = enqueue && queueFull(queue?.items)
  const images = input.enhancements?.images
  const content = input.hasContent ?? Boolean(input.value.trim() || images?.items.length)
  const canSubmit = Boolean(
    input.available &&
    content &&
    !images?.preparation?.blocked &&
    (!images?.items.length || (!toolbar.imageDisabledReason && !reply)) &&
    (!reading || !submitting) &&
    (!input.maxLength || input.value.length <= input.maxLength) &&
    !full &&
    !input.disabled &&
    !input.stopping &&
    reply !== 'submitting',
  )
  const submitLabel =
    reply === 'submitting'
      ? '等待确认'
      : reply
        ? '直接回复'
        : input.directSending
          ? '发送中…'
          : enqueue
            ? '加入队列'
            : '发送'
  const shortcut = running && followUp?.steerSupported && steerKey
  const placeholder =
    input.unavailable ||
    (reply
      ? '直接输入你的回复，Enter 发送，无需逐项选择'
      : reading
        ? running
          ? '本轮结束后可继续提问'
          : '根据所选资料提问，仅发送文字…'
        : enqueue
          ? ['Enter 加入队列', shortcut && shortcut + ' 改变方向', 'Shift+Enter 换行']
              .filter(Boolean)
              .join(' · ')
          : toolbar.onOpenResourceMenu
            ? variant === 'side'
              ? '继续提问，或用 @ 引用资源…'
              : '输入消息，@ 挂资源，/ 挂技能；Shift+Enter 换行'
            : toolbar.onAddImages && !toolbar.imageDisabledReason
              ? '继续提问，或粘贴图片…'
              : '继续提问…')
  const hint = full
    ? QUEUE_FULL
    : reply === 'submitting'
      ? '正在等待 Agent 确认回复，原内容会在确认后移除。'
      : reply
        ? input.enhancements?.images?.items.length
          ? '当前问题只接收文字回复，请先处理图片附件。'
          : '可直接用文字回复当前提问，无需逐项选择；这条回复不会进入待发送队列。'
        : input.directSending
          ? '正在发送当前消息…'
          : shortcut && followUp?.restart
            ? shortcut +
              (followUp.restart === 'required'
                ? ' 停止本轮后继续，原队列暂停'
                : ' 改变方向，部分远端 AI 会停止本轮后继续并暂停队列')
            : undefined
  return {
    submitting,
    canSubmit,
    submitLabel,
    placeholder,
    hint,
    stopLabel: input.cancellingUpload ? '取消图片上传' : input.stopping ? '正在停止' : '停止',
  }
}

function queuePresentation(input: InputFacts): AgentPanelComposerModel['queue'] {
  const { queue, textareaRef, enhancements } = input
  if (!queue) return
  const images = enhancements?.images
  const canEdit =
    !input.disabled && !input.value.trim() && !images?.items.length && !images?.preparation?.busy
  const resumeDisabledReason =
    input.unavailable ||
    (input.stopping
      ? '正在等待停止确认'
      : input.disabled || !input.available
        ? '当前会话暂不能继续队列'
        : undefined)
  return {
    ...queue,
    canEdit,
    resumeDisabledReason,
    onPause: () => queue.onPause('已手动暂停队列'),
    onResume: () => {
      if (!resumeDisabledReason) queue.onResume()
    },
    onEdit: (id) => {
      if (canEdit && queue.onEdit(id)) textareaRef.current?.focus()
    },
  }
}

function commandTarget(
  target: FollowUpTarget | undefined,
): AgentPanelComposerModel['commandTarget'] {
  if (!target) return
  return target.kind === 'thread'
    ? {
        conversationId: target.conversationId,
        workspaceKey: target.workspaceKey,
        runId: target.activeRunId ?? null,
      }
    : {
        host: 'codexhost',
        conversationId: target.sessionId,
        workspaceKey: target.workspaceKey,
        runId: target.turnId ?? null,
        epoch: target.epoch,
      }
}

function followUpActions(follow: InputFacts['followUp']) {
  if (follow)
    return followUpButtons(
      follow.target,
      follow.unavailable,
      follow.onError,
      follow.restart === 'required'
        ? '确认停止后执行这条，原队列暂停'
        : follow.restart === 'possible'
          ? '远端可能停止本轮后继续，原队列将暂停'
          : undefined,
    )
  return Object.values(AGENT_FOLLOW_UP).map((action) => ({
    ...action,
    description: '',
    capability: {
      state: 'disabled' as const,
      reason:
        action.id === AGENT_FOLLOW_UP.supplement.id
          ? '此会话暂不支持补充当前任务'
          : '此会话无法确认取消，暂不可用',
    },
  }))
}

/** One interaction policy. Providers retain ownership of drafts, receipts and dispatch. */
export function ProjectConversation({ session }: { session: ProjectSession }) {
  const { input, variant, timelineKey, timeline, status } = session
  const { toolbar, textareaRef, followUp } = input
  const messages = useMemo(
    () => timeline.flatMap((item) => (item.kind === 'message' ? [item.message] : [])),
    [timeline],
  )
  const history = useComposerHistory({
    conversationId: timelineKey,
    messages,
    value: input.value,
    onValueChange: input.onChange,
    textareaRef,
  })
  const workspaceName = workspaceRefLabel(session.context.activeWorkspaceRef)
  const steerKey = useCommandShortcutLabel(AGENT_FOLLOW_UP.supplement.id)
  const target = commandTarget(followUp?.target)
  useEffect(() => {
    const focus = (event: Event) => {
      const node = textareaRef.current
      if (!node || event.defaultPrevented) return
      // The same session can also be open in a tab. Resolve once by layout, never mount order.
      const candidates = Array.from(
        document.querySelectorAll<HTMLTextAreaElement>('.agent-panel textarea.agent-input'),
      ).filter((input) => {
        if (input.closest('[hidden],[inert]')) return false
        const wrap = input.closest<HTMLElement>('[data-agent-landmark="composer"]')
        return composerFocusMatches(event, wrap?.dataset.agentCommandConversation)
      })
      const selected =
        candidates.find((input) => input.closest('.agent-panel-side')) ?? candidates[0]
      if (selected === node) node.focus()
    }
    window.addEventListener(AGENT_FOCUS_COMPOSER_EVENT, focus)
    return () => window.removeEventListener(AGENT_FOCUS_COMPOSER_EVENT, focus)
  }, [textareaRef])
  const addImages = (files: File[]) => {
    if (input.enhancements?.images?.preparation?.busy) {
      useToastStore.getState().show('图片处理中', 'warning')
      return
    }
    if (toolbar.imageDisabledReason || !toolbar.onAddImages) {
      useToastStore.getState().show(toolbar.imageDisabledReason || '当前会话不支持图片', 'warning')
      return
    }
    toolbar.onAddImages(files)
  }
  const presentation = composerPresentation(input, variant, steerKey)
  const working = input.running && status.tone !== 'connecting' && status.tone !== 'unavailable'
  const pendingQuestion = timeline.some(
    (item) => item.kind === 'question' && !item.question.answered && !item.question.status,
  )
  const label = input.stopping
    ? '正在停止'
    : session.permissions.length
      ? '待审批'
      : input.reply || pendingQuestion
        ? '待回答'
        : '思考中...'
  const stopCapability =
    input.stopping && !input.cancellingUpload
      ? { state: 'disabled' as const, reason: '正在等待停止确认' }
      : input.stopCapability
  const composer: AgentPanelComposerModel = {
    ...presentation,
    commandTarget: target,
    reviewConversationId: input.reviewConversationId,
    toolbar: {
      ...toolbar,
      loading: presentation.submitting,
      imageDisabledReason:
        toolbar.imageDisabledReason ??
        (input.enhancements?.images?.preparation?.busy ? '图片处理中' : undefined),
    },
    textareaRef,
    value: input.value,
    onChange: input.onChange,
    onSubmit: () => (presentation.canSubmit ? input.onSubmit() : undefined),
    disabled: input.disabled,
    maxLength: input.maxLength,
    onStop: stopCapability.state === 'enabled' ? input.onStop : undefined,
    stopCapability,
    queue: queuePresentation(input),
    uploadProgress: input.uploadProgress,
    enhancements: input.enhancements,
    followUps: input.running ? followUpActions(followUp) : undefined,
    onKeyDownBeforeSubmit: history,
    onPaste: (event) => {
      const files = Array.from(event.clipboardData.files).filter((file) =>
        file.type.startsWith('image/'),
      )
      if (files.length) {
        event.preventDefault()
        addImages(files)
      }
    },
    onDragOver: (event) => {
      if (Array.from(event.dataTransfer.items).some((item) => item.kind === 'file'))
        event.preventDefault()
    },
    onDrop: (event) => {
      const files = Array.from(event.dataTransfer.files)
      if (!files.length) return
      event.preventDefault()
      const images = files.filter((file) => file.type.startsWith('image/'))
      if (images.length) addImages(images)
    },
  }
  return (
    <AgentPanelView
      model={{
        runtime: session.runtime,
        variant,
        timelineKey,
        timeline,
        composer,
        header: {
          title: session.title,
          editTitle: session.editTitle,
          device: session.device,
          runtimeLabel: toolbar.runtime.label,
          diagnostics: session.diagnostics,
          status: working ? { ...status, label, tone: 'working' } : status,
        },
        contextChips:
          variant === 'center'
            ? buildActiveContextChips(session.context).filter((chip) => chip.kind !== 'workspace')
            : [],
        activities: session.activities ?? [],
        permissions: session.permissions,
        notices: session.notices,
        onOpenFilePath: session.onOpenFilePath,
        restoreArchived: session.restoreArchived,
        costLabel: session.cost == null ? null : '费用 $' + session.cost.toFixed(4),
        empty: {
          title: session.syncing
            ? '正在同步会话…'
            : workspaceName
              ? `我们应该在 ${workspaceName} 中构建什么？`
              : '开始工作',
          description: 'Agent 会以当前工作空间和上下文栏中的目标作为操作边界。',
          suggestions: toolbar.onOpenResourceMenu
            ? ['打开网页并整理资料', '新建 Markdown 草稿', '继续当前工作空间任务']
            : ['分析当前工作空间', '检查最近修改', '继续已有任务'],
        },
      }}
    />
  )
}
