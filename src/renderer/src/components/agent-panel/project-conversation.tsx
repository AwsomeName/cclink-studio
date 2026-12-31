import { referenceLimit, remoteReferenceError } from '../../features/agent-conversations/payload'
import type { ComposerEditorHandle } from '../../features/agent-composer/composer-handle'
import { conversationEntryRead } from '../../features/agent-conversations/conversation-entry'
import {
  submissionMessage,
  type SubmissionPreview,
} from '../../features/agent-conversations/conversation-submission'
import { droppedLocalFile, hasLocalFileDrag } from '../../features/local-browse/local-file-drag'
import { classifyPaste, hasClipboardFiles } from '../../features/local-browse/paste-files'
import {
  attachLocalEntry,
  attachLocalFiles,
  type AttachFilesResult,
} from '../../features/context-actions/domains/tab-conversation-actions'
import { fileFormat } from '@shared/file-types'
import { MAX_AGENT_SOURCE_IMAGE_BYTES } from '@shared/agent-image-limits'
import { RemoteConversationTerminal } from '../../features/terminal/conversation-code-run-button'
import {
  openConversationInWorkbench,
  openRemoteConversationInWorkbench,
} from '../../features/agent-conversations/conversation-workbench'
import { isConversationTab, useTabStore } from '../../stores/tab-store'
import { useTerminalReason } from '../../features/workspace-open/project-tools'
import { useConversationFileOpener } from '../../features/agent-conversations/use-conversation-file-opener'
import { useTerminalConfirmationViewModels } from './terminal-confirmation-view-model'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useSettingsStore } from '../../stores/settings-store'
import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import type { QueueFacts } from '../../features/agent-conversations/queued-message-list'
import {
  useImageImport,
  usePreparedImageSend,
  type ImageDraft,
  type ImagePreparation,
} from '../../features/agent-conversations/use-image-import'
import { isLongPaste, parseMessageParts, withMessageParts } from '@shared/message-parts'
import { isTransientMount } from '../../features/agent-conversations/payload'
import { useComposerHistory } from '../../features/agent-composer/use-composer-history'
import { useActiveTabCapture } from '../../features/agent-composer/use-active-tab-capture'
import {
  AGENT_FOLLOW_UP,
  followUpButtons,
} from '../../features/agent-conversations/follow-up-actions'
import {
  canEditQueuedMessage,
  queueFull,
  shouldEnqueue,
  QUEUE_FULL,
} from '../../features/agent-conversations/conversation-queue'
import { useCommandShortcutLabel } from '../../features/shortcuts/use-command-shortcut-label'
import {
  AGENT_FOCUS_COMPOSER_EVENT,
  composerFocusMatches,
  findAgentComposer,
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
> & {
  suggestionSource?: Omit<NonNullable<AgentPanelComposerModel['suggestionSource']>, 'workspaceKey'>
  images?: ImageDraft
  enhancements?: Omit<NonNullable<AgentPanelComposerModel['enhancements']>, 'images'>
  queue?: QueueFacts
  toolbar: Omit<
    AgentPanelComposerModel['toolbar'],
    'loading' | 'onAddImages' | 'onAddFiles' | 'imageDisabledReason' | 'activeTabCapture'
  >
  draftKey?: string
  textareaRef: RefObject<ComposerEditorHandle | null>
  available: boolean
  messageError?: string
  hasContent?: boolean
  running: boolean
  stopping?: boolean
  unavailable?: string
  /** A newly created conversation can keep the same composer while its timeline changes. */
  imageDraftKey?: string
  imageContext?: () => string
  compacting?: boolean
  /** The object an idle composer is bound to, named in the input hint. */
  subject?: string
  subjectHints?: { hint: string; prompts: string[] }
  reply?: 'pending' | 'submitting'
  directSending?: boolean
  cancellingUpload?: boolean
  reviewConversationId?: string
  /** Only a local composer can mount a path. Other destinations require image confirmation. */
  localAttachmentConversationId?: string
  /** A remote composer that can receive copies of local files. */
  attachRemoteFiles?: (
    paths: string[],
    imageNames: string[],
    current: () => boolean,
    onProgress: (label: string) => void,
  ) => Promise<AttachFilesResult>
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
  | 'relations'
  | 'restoreArchived'
  | 'onCompletionViewed'
  | 'onReachTop'
> {
  fileWorkspace?: WorkspaceRef | null
  pinned?: boolean
  workbenchSessionId?: string | null
  terminalUnavailable?: string
  title: string
  editTitle?: AgentPanelViewModel['header']['editTitle']
  status: AgentPanelViewModel['header']['status']
  diagnostics: AgentPanelViewModel['header']['diagnostics']
  context: { activeWorkspaceRef: WorkspaceRef }
  activities?: AgentPanelViewModel['activities']
  submissions?: { conversationId: string; workspaceKey: string | null; items: SubmissionPreview[] }
  cost?: number | null
  input: InputFacts
}

function imageRestriction(input: InputFacts) {
  if (input.disabled) return '当前会话暂不可编辑'
  if (input.reply) return '当前问题只接收文字回复'
  return input.images?.unavailableReason
}

export function composerPresentation(
  input: InputFacts,
  steerKey: string | null,
  preparation?: ImagePreparation,
) {
  const { queue, reply, followUp, toolbar, compacting, running } = input
  const submitting = Boolean(running || compacting)
  const enqueue = !reply && shouldEnqueue(submitting, queue?.items, queue?.pauseReason)
  const full = enqueue && queueFull(queue?.items)
  const images = input.images
  const preparing = Boolean(preparation?.busy && preparation.scope && !preparation.error)
  const tooLong = input.maxLength !== undefined && input.value.trim().length > input.maxLength
  const content = input.hasContent ?? Boolean(input.value.trim() || images?.items.length)
  const canSubmit = Boolean(
    input.available &&
    (content || preparing) &&
    (!preparation?.blocked || preparing) &&
    (!(images?.items.length || preparing) || !imageRestriction(input)) &&
    !input.messageError &&
    !tooLong &&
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
  // A transient receipt must not add a row below the composer and move it up.
  const placeholder =
    input.unavailable ||
    (input.directSending && !reply && '正在发送当前消息…') ||
    (reply
      ? '直接输入你的回复，Enter 发送，无需逐项选择'
      : enqueue
        ? ['Enter 加入队列', shortcut && shortcut + ' 改变方向', 'Shift+Enter 换行']
            .filter(Boolean)
            .join(' · ')
        : input.subject
          ? `围绕「${input.subject}」输入问题或修改意见，可用 @ 引用资源…`
          : toolbar.onOpenResourceMenu
            ? '继续提问，或用 @ 引用资源…'
            : images && !imageRestriction(input)
              ? '继续提问，或粘贴图片…'
              : '继续提问…')
  const hint = full
    ? QUEUE_FULL
    : reply === 'submitting'
      ? '正在等待 Agent 确认回复，原内容会在确认后移除。'
      : reply
        ? images?.items.length
          ? '当前问题只接收文字回复，请先处理图片附件。'
          : '可直接用文字回复当前提问，无需逐项选择；这条回复不会进入待发送队列。'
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
    hint:
      input.messageError ||
      (tooLong && input.maxLength
        ? `消息过长，正文与附件合计最多 ${input.maxLength.toLocaleString('zh-CN')} 个字符。请精简后发送，草稿已保留。`
        : hint),
    stopLabel: input.cancellingUpload ? '取消图片上传' : input.stopping ? '正在停止' : '停止',
  }
}

function queuePresentation(
  input: InputFacts,
  preparing: boolean,
): AgentPanelComposerModel['queue'] {
  const { queue, textareaRef, images } = input
  if (!queue) return
  const canEdit =
    !input.disabled &&
    !preparing &&
    canEditQueuedMessage({
      text: input.value,
      images: images?.items,
      hasTransientResources: input.enhancements?.mountedResources?.items.some(isTransientMount),
    })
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
  const { variant, timelineKey, status, submissions, workbenchSessionId } = session
  const canOpenTab = variant === 'side' && workbenchSessionId !== undefined
  const tabOpen = useTabStore(
    (state) =>
      canOpenTab &&
      state.tabs.some((tab) =>
        isConversationTab(tab, session.context.activeWorkspaceRef, workbenchSessionId),
      ),
  )
  const openTab = canOpenTab
    ? () => {
        const ref = session.context.activeWorkspaceRef
        const opened =
          ref.kind === 'remote'
            ? openRemoteConversationInWorkbench(workbenchSessionId, ref)
            : workbenchSessionId && openConversationInWorkbench(workbenchSessionId)
        if (!opened) {
          useToastStore.getState().show('会话已失效或项目已切换', 'error')
        }
      }
    : undefined
  const timeline = useMemo(() => {
    if (!submissions?.items.length) return session.timeline
    const { conversationId, workspaceKey, items } = submissions
    return [
      ...session.timeline,
      ...items.map((preview) => ({
        kind: 'message' as const,
        detached: true,
        conversationId,
        workspaceKey,
        id: preview.id,
        message: submissionMessage(preview),
      })),
    ]
  }, [session.timeline, submissions])
  const input = {
    ...session.input,
    directSending:
      !session.input.value.trim() &&
      !session.input.images?.items.length &&
      submissions?.items.some((item) => !item.accepted),
  }
  const { toolbar, textareaRef, followUp } = input
  const openFile = useConversationFileOpener(session.fileWorkspace)
  const pinnedConversationIds = useMemo(
    () =>
      session.pinned
        ? new Set(
            timeline.flatMap((item) => (item.kind === 'message' ? [item.conversationId] : [])),
          )
        : undefined,
    [session.pinned, timeline],
  )
  const confirmations = useTerminalConfirmationViewModels(pinnedConversationIds)
  const terminalReason = useTerminalReason()
  const remoteScope = useMemo(
    () =>
      session.fileWorkspace?.kind === 'remote'
        ? { ref: session.fileWorkspace, unavailable: session.terminalUnavailable ?? terminalReason }
        : undefined,
    [session.fileWorkspace, session.terminalUnavailable, terminalReason],
  )

  const messages = useMemo(
    () => timeline.flatMap((item) => (item.kind === 'message' ? [item.message] : [])),
    [timeline],
  )
  // The providers keep a single, lossless draft. Only the visible body is edited
  // by the editor; history, queue and submission always receive the full value.
  const {
    body,
    refs,
    files: textFiles,
  } = useMemo(() => parseMessageParts(input.value), [input.value])
  const removeText = (id: number, restore = false) => {
    if (input.disabled) return
    const file = textFiles.find((file) => file.id === id)
    if (!file) return
    const next = restore ? (body ? body + '\n' : '') + file.text : body
    input.onChange(
      withMessageParts({ body: next, refs, files: textFiles.filter((file) => file.id !== id) }),
    )
    textareaRef.current?.focus()
  }
  const history = useComposerHistory({
    conversationId: timelineKey,
    messages,
    value: input.value,
    onValueChange: input.onChange,
  })
  const workspaceKey = workspaceRefKey(session.context.activeWorkspaceRef)
  const suggestionsEnabled = useSettingsStore((s) => s.settings.promptSuggestions !== false)
  const steerKey = useCommandShortcutLabel(AGENT_FOLLOW_UP.supplement.id)
  const target = commandTarget(followUp?.target)
  const useFocusEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect
  useFocusEffect(() => {
    const focus = (event: Event) => {
      const node = textareaRef.current
      if (!node || event.defaultPrevented) return
      if (findAgentComposer((id) => composerFocusMatches(event, id)) === node) node.focus()
    }
    window.addEventListener(AGENT_FOCUS_COMPOSER_EVENT, focus)
    return () => window.removeEventListener(AGENT_FOCUS_COMPOSER_EVENT, focus)
  }, [textareaRef])
  const images = input.images
  const imageDisabledReason = imageRestriction(input)
  const preparation = useImageImport(images, imageDisabledReason)
  const activeTabCapture = useActiveTabCapture(preparation.add, textareaRef)
  const addImages = (files: File[]) => {
    if (imageDisabledReason || !images) {
      useToastStore.getState().show(imageDisabledReason || '当前会话不支持图片', 'warning')
      return
    }
    preparation.add(files)
  }
  const localId = !input.reply ? input.localAttachmentConversationId : undefined
  const attachFiles: InputFacts['attachRemoteFiles'] = input.reply
    ? undefined
    : localId
      ? (paths, names, current) => attachLocalFiles(paths, localId, names, current)
      : input.attachRemoteFiles
  const batch = useRef<symbol | null>(null)
  const [addingFiles, setAddingFiles] = useState(false)
  const [attachProgress, setAttachProgress] = useState<string | null>(null)
  useLayoutEffect(() => {
    setAddingFiles(false)
    setAttachProgress(null)
    return () => {
      batch.current = null
    }
  }, [localId, timelineKey, input.draftKey, input.reply, workspaceKey])
  const addFiles = (entries: File[]) =>
    addEntries(classifyPaste(entries, (file) => window.cclinkStudio.fs.pathForFile(file)))
  const addEntries = async ({ files, paths, errors }: ReturnType<typeof classifyPaste>) => {
    const notify = (message: string) => useToastStore.getState().show(message, 'warning')
    if (paths.length && !attachFiles)
      errors.push('此会话不支持附加本机文件，已跳过 ' + paths.length + ' 个文件')
    if (paths.length && attachFiles) {
      if (batch.current) {
        notify('正在核对附件，请稍后再试')
        return
      }
      const key = Symbol()
      batch.current = key
      setAddingFiles(true)
      try {
        const result = await attachFiles(
          paths,
          files.map((f) => f.name),
          () => batch.current === key,
          (label) => {
            if (batch.current === key) setAttachProgress(label)
          },
        )
        if (result.cancelled || batch.current !== key) return
        errors.push(...result.errors)
      } catch (error) {
        if (batch.current === key) notify((error as Error).message)
        return
      } finally {
        if (batch.current === key) {
          batch.current = null
          setAddingFiles(false)
          setAttachProgress(null)
        }
      }
    }
    if (files.length) addImages(files)
    if (errors.length) notify(errors.join('、'))
  }
  const presentation = composerPresentation(input, steerKey, preparation)
  const canSubmit = presentation.canSubmit && !addingFiles
  const submit = usePreparedImageSend(
    preparation,
    images,
    () =>
      JSON.stringify([
        input.imageDraftKey ?? timelineKey,
        input.value,
        input.imageContext?.(),
        input.queue?.pauseReason,
      ]),
    canSubmit,
    input.onSubmit,
  )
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
    suggestionSource:
      suggestionsEnabled && workspaceKey && input.suggestionSource
        ? {
            ...input.suggestionSource,
            workspaceKey,
            manualTurns:
              !input.running && session.context.activeWorkspaceRef.kind === 'local'
                ? input.suggestionSource.manualTurns
                : undefined,
          }
        : undefined,
    // 审批、提问、压缩、停止中、直接发送中、图片导入中、队列存在/暂停与临时不可用只隐藏，不永久丢弃。
    suggestionHidden:
      !input.available ||
      Boolean(
        session.permissions.length ||
        pendingQuestion ||
        input.reply ||
        input.compacting ||
        input.stopping ||
        input.queue?.items.length ||
        input.queue?.pauseReason ||
        preparation.busy ||
        addingFiles ||
        input.directSending,
      ),
    reviewConversationId: input.reviewConversationId,
    subjectHints: input.subjectHints && {
      ...input.subjectHints,
      onPick: (prompt) => {
        if (body.includes(prompt)) return
        input.onChange(
          withMessageParts({
            body: body.trim() ? body + '\n' + prompt : prompt,
            refs,
            files: textFiles,
          }),
        )
        textareaRef.current?.focus()
      },
    },
    toolbar: {
      ...toolbar,
      loading: presentation.submitting,
      onAddImages: images ? addImages : undefined,
      activeTabCapture,
      onAddFiles: attachFiles ? addFiles : undefined,
      imageDisabledReason,
    },
    textareaRef,
    draftKey: input.draftKey,
    validate: (value) => {
      const mounted = input.enhancements?.mountedResources?.items ?? []
      const ref = session.context.activeWorkspaceRef
      if (input.reply) return '回答提问不支持引用，请先移除引用'
      return ref.kind === 'remote'
        ? remoteReferenceError(value, mounted, workspaceKey!, ref.transport)
        : referenceLimit(value, mounted, workspaceKey)
    },
    draft: input.value,
    session: JSON.stringify([
      workspaceKey,
      input.draftKey ?? timelineKey,
      input.reply ? 'reply' : 'draft',
    ]),
    onDraftChange: input.onChange,
    value: body,
    onChange: (value) => input.onChange(withMessageParts({ body: value, refs, files: textFiles })),
    pastedText: textFiles.length
      ? {
          key: timelineKey,
          files: textFiles,
          onRemove: input.disabled ? undefined : (id) => removeText(id),
          onRestore: input.disabled ? undefined : (id) => removeText(id, true),
        }
      : undefined,
    canSubmit: canSubmit && !preparation.send,
    submitLabel: preparation.send ? '等待处理' : presentation.submitLabel,
    onSubmit: submit,
    disabled: input.disabled,
    maxLength: input.maxLength,
    onStop: stopCapability.state === 'enabled' ? input.onStop : undefined,
    stopCapability,
    queue: queuePresentation(input, preparation.busy),
    uploadProgress:
      input.uploadProgress ?? (attachProgress ? { label: attachProgress } : undefined),
    enhancements: images
      ? {
          ...input.enhancements,
          images: { items: images.items, onRemove: images.onRemove, preparation },
        }
      : input.enhancements,
    followUps: input.running ? followUpActions(followUp) : undefined,
    onKeyDownBeforeSubmit: history,
    onPaste: (event) => {
      if (!event.clipboardData) return
      if (hasClipboardFiles(event.clipboardData)) {
        event.preventDefault()
        const files = Array.from(event.clipboardData.files)
        if (input.disabled || !files.length) {
          useToastStore
            .getState()
            .show(
              input.disabled ? '当前会话暂不可编辑' : '无法读取剪贴板文件，请重新复制。',
              'warning',
            )
          return
        }
        void addFiles(files)
        return
      }
      if (input.disabled || input.reply) return
      const text = event.clipboardData.getData('text/plain')
      if (!isLongPaste(text)) return
      event.preventDefault()
      const id = (textFiles.at(-1)?.id ?? 0) + 1
      input.onChange(withMessageParts({ body, refs, files: [...textFiles, { id, text }] }))
    },
    onDragOver: (event) => {
      if (
        hasLocalFileDrag(event.dataTransfer) ||
        Array.from(event.dataTransfer.items).some((item) => item.kind === 'file')
      )
        event.preventDefault()
    },
    onDrop: (event) => {
      const path = droppedLocalFile(event.dataTransfer)
      if (path) {
        event.preventDefault()
        const attach = async () => {
          if (fileFormat(path) !== 'image') {
            if (input.localAttachmentConversationId)
              return attachLocalEntry(path, input.localAttachmentConversationId)
            return addEntries({ files: [], paths: [path], errors: [] })
          }
          if (imageDisabledReason || !images)
            throw Error(imageDisabledReason || '当前会话不支持图片')
          const info = await window.cclinkStudio.fs.resolveLocalFile(path, 'availability')
          if (info.size > MAX_AGENT_SOURCE_IMAGE_BYTES) throw Error('图片超过附件大小限制')
          if (!input.localAttachmentConversationId) {
            const { response } = await window.cclinkStudio.dialog.showMessageBox({
              type: 'question',
              title: '附加本机图片',
              message: '将本机图片附加到远程会话的草稿？',
              detail: info.path,
              buttons: ['附加', '取消'],
              defaultId: 1,
              cancelId: 1,
            })
            if (response !== 0) return
          }
          const result = await window.cclinkStudio.fs.renderFile(info.path)
          if (result.kind !== 'image') throw Error('图片暂时不可用')
          const bytes = Uint8Array.from(atob(result.content), (char) => char.charCodeAt(0))
          addImages([new File([bytes], info.path.split('/').at(-1)!, { type: result.mimeType })])
        }
        void attach().catch((error) => useToastStore.getState().show(error.message, 'error'))
        return
      }
      const files = Array.from(event.dataTransfer.files)
      if (!files.length) return
      event.preventDefault()
      void addFiles(files)
    },
  }
  return (
    <RemoteConversationTerminal.Provider value={remoteScope}>
      <AgentPanelView
        model={{
          runtime: session.runtime,
          variant,
          timelineKey,
          timeline,
          entryRead: () => conversationEntryRead(workspaceKey, workbenchSessionId),
          onCompletionViewed: session.onCompletionViewed,
          onReachTop: session.onReachTop,
          composer,
          header: {
            title: session.title,
            editTitle: session.editTitle,
            runtimeLabel: toolbar.runtime.label,
            openTab,
            tabOpen,
            diagnostics: session.diagnostics,
            status: working ? { ...status, label, tone: 'working' } : status,
          },
          activities: session.activities ?? [],
          permissions: [...session.permissions, ...confirmations],
          notices: session.notices,
          relations: session.relations,
          onOpenFilePath: openFile,
          restoreArchived: session.restoreArchived,
          costLabel: session.cost == null ? null : '费用 $' + session.cost.toFixed(4),
        }}
      />
    </RemoteConversationTerminal.Provider>
  )
}
