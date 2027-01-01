import { useDocuments } from '../../features/writing/documents'
import { useGitStore } from '../../stores/git-store'
import { StoryReviewLink } from '../../features/media-production/StoryboardReview'
import { ComposerEditor } from '../../features/agent-composer/composer-editor'
import { composerHandleOf } from '../../features/agent-composer/composer-handle'
import type { ComposerEditorHandle } from '../../features/agent-composer/composer-handle'
import {
  useQuestionDrafts,
  type AnswerUpdate,
  type QuestionDraft,
} from '../../features/agent-conversations/use-question-drafts'
import { CloudProposal } from '../../features/cloud-services/CloudProposal'
import {
  usePromptSuggestion,
  type SuggestionSource,
} from '../../features/agent-composer/use-prompt-suggestion'
import { getPermissionModeOption } from '../../features/agent-composer/composer-view-model'
import { usePanelBranches } from '../../features/agent-conversations/conversation-branch'
import { registerMessagePanel } from '../../features/context-actions/message-panel-target'
import { recordRendererDiagnosticLog } from '../../features/diagnostics/renderer-diagnostic-log'
import { useFixedSpacesStore } from '../../features/workspace-open/fixed-spaces-store'
import { showWorkspaceHome } from '../../features/workspace-open/workspace-home-navigation'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { AiReviews } from '../AiReviews'
import { ConversationTitleEditor } from '../../features/agent-conversations/conversation-title-editor'
import {
  Fragment,
  useId,
  useLayoutEffect,
  createContext,
  useContext,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ClipboardEventHandler,
  type DragEventHandler,
  type KeyboardEvent,
  type PointerEventHandler,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
  type TouchEventHandler,
  type UIEventHandler,
  type WheelEventHandler,
} from 'react'
import type { AgentMessage } from '../../types'
import type {
  AgentResourceCandidate,
  AgentSlashCandidate,
} from '../../features/agent-conversations/view-model'
import type { AgentMountedResource } from '../../types'
import type { AgentSkillRef } from '@shared/agent-skill'
import type { AgentSkillSummary } from '@shared/agent-skill'
import { documentsForReply } from '../../features/agent-conversations/conversation-documents'
import { ConversationMessageRenderer } from '../common/ConversationMessageRenderer'
import {
  IconCheck,
  IconChevronDown,
  IconClipboard,
  IconError,
  IconPencil,
  IconSend,
  IconStop,
  IconTool,
} from '../common/Icons'
import {
  ResourceCandidateMenu,
  SlashCandidateMenu,
} from '../../features/agent-conversations/context-candidate-menu'
import { isMessageFile, isTransientMount } from '../../features/agent-conversations/payload'
import { MountedResourceBar } from '../../features/agent-conversations/mounted-resource-bar'
import { VoiceInputStrip, VoiceMicButton } from '../../features/voice-input/VoiceInput'
import { useComposerVoiceInput } from '../../features/voice-input/use-composer-voice-input'
import {
  cancelVoiceInput,
  finishVoiceInput,
} from '../../features/voice-input/voice-input-controller'
import type { ImagePreparation } from '../../features/agent-conversations/use-image-import'
import {
  ComposerAttachments,
  type ComposerPastedTextAttachments,
} from '../../features/agent-conversations/composer-attachments'
import type { AgentImageAttachment } from '@shared/ipc/agent'
import {
  AgentComposerToolbarView,
  IDLE_COMPACTION,
  useComposerMenu,
  AgentContextUsageControl,
  resolveCompactContextUsageTone,
  type AgentComposerToolbarProps,
} from '../../features/agent-composer/AgentComposerToolbar'
import { useProgressiveTimelineStart } from '../../features/agent-conversations/use-progressive-timeline'
import { useConversationScroll } from '../../features/agent-conversations/use-conversation-scroll'
import { useCompletionViewed } from '../../features/agent-conversations/use-completion-viewed'
import {
  QueuedMessageList,
  type QueuedMessageListModel,
} from '../../features/agent-conversations/queued-message-list'

export type AgentPanelVariant = 'center' | 'side'
export type AgentPanelRuntime = 'local' | 'remote'
export type AgentPanelStatusTone = 'idle' | 'connecting' | 'ready' | 'working' | 'unavailable'
export type AgentPanelCapabilityState = 'enabled' | 'disabled' | 'hidden'

export interface AgentPanelCapability {
  state: AgentPanelCapabilityState
  reason?: string
}

export interface AgentPanelHeaderModel {
  openTab?: () => void
  tabOpen?: boolean
  editTitle?: { id: string; annotation?: string; save: (title: string, note: string) => void }
  title: string
  runtimeLabel: string
  status: {
    tone: AgentPanelStatusTone
    label: string
    detail: string
  }
  diagnostics: AgentPanelCapability & {
    label: string
    onInvoke(): void
  }
}

export interface AgentPanelNoticeModel {
  id: string
  tone: 'info' | 'warning' | 'error'
  title: string
  detail?: string
  diagnostic?: string
  actions?: AgentPanelActivityAction[]
}

export interface AgentPanelActivityAction {
  id: string
  label: string
  tone?: 'default' | 'danger'
  disabled?: boolean
  onInvoke(): void
}

export interface AgentPanelActivityModel {
  id: string
  title: string
  status: string
  tone: 'info' | 'warning' | 'error' | 'success'
  detail?: string
  dismissLabel?: string
  onDismiss?(): void
  rows: Array<{
    id: string
    label: string
    detail?: string
    meta?: string
    actions?: AgentPanelActivityAction[]
  }>
  actions: AgentPanelActivityAction[]
}

export interface AgentPanelPermissionModel {
  id: string
  title: string
  tone?: 'default' | 'warning'
  rows: Array<{ label: string; value: string; monospace?: boolean; tone?: 'danger' | 'warning' }>
  actions: Array<{
    id: string
    label: string
    tone: 'approve' | 'always' | 'reject'
    disabled?: boolean
    onInvoke(): void
  }>
}

export interface AgentPanelQuestionModel {
  id: string
  title: string
  answered?: boolean
  status?: 'expired' | 'resolved' | 'cancelled' | 'ended'
  resolution?: 'original_turn' | 'new_turn'
  submitting?: boolean
  error?: string | null
  replyText?: string
  onReplyInComposer?(): void
  onSkip?(): void
  skipped?: boolean
  skipping?: boolean
  questions: Array<{
    id: string
    header?: string
    question: string
    optional?: boolean
    freeText?: boolean
    multiSelect?: boolean
    options?: Array<{ label: string; description?: string }>
  }>
  disabled?: boolean
  maxAnswerLength: number
  onSubmit(answers: Record<string, string[]>): void
}

export type AgentPanelTimelineItem =
  | {
      kind: 'message'
      detached?: boolean
      id: string
      message: AgentMessage
      conversationId: string
      workspaceKey: string | null
    }
  | {
      kind: 'status'
      id: string
      label: string
      detail?: string
      timestamp?: number
      action?: { label: string; run: () => void }
    }
  | { kind: 'question'; id: string; question: AgentPanelQuestionModel }

export interface AgentPanelComposerEnhancements {
  resourceCandidates?: {
    open: boolean
    items: AgentResourceCandidate[]
    selectedIndex: number
    onActiveIndexChange(index: number): void
    onPick(item: AgentResourceCandidate): void
    onRequestClose(): void
  }
  skillCandidates?: {
    open: boolean
    items: AgentSlashCandidate[]
    selectedIndex: number
    onActiveIndexChange(index: number): void
    onPick(item: AgentSlashCandidate): void
    onRequestClose(): void
  }
  mountedResources?: {
    emptyLabel?: string
    items: AgentMountedResource[]
    onRemove(id: string): void
    onOpen(resource: AgentMountedResource): void
  }
  mountedSkills?: {
    items: AgentSkillRef[]
    availableSkills: AgentSkillSummary[]
    onRemove(skill: AgentSkillRef): void
  }
  images?: {
    items: AgentImageAttachment[]
    onRemove(id: string): void
    preparation?: ImagePreparation
  }
}

export interface AgentPanelComposerModel {
  suggestionSource?: SuggestionSource
  suggestionHidden?: boolean
  pastedText?: ComposerPastedTextAttachments
  commandTarget?: {
    host?: string
    epoch?: string
    conversationId: string
    runId: string | null
    workspaceKey: string | null
  }
  queue?: QueuedMessageListModel
  submitLabel?: string
  hint?: string
  voiceDisabled?: boolean
  value: string
  placeholder: string
  canSubmit: boolean
  submitting: boolean
  disabled?: boolean
  maxLength?: number
  draftKey?: string
  draft?: string
  session?: string
  validate?: (value: string) => string | undefined
  onDraftChange?: (value: string) => void
  textareaRef?: Ref<ComposerEditorHandle>
  onChange(value: string): void
  onSubmit(): void | Promise<void>
  onStop?(): void | Promise<void>
  stopLabel?: string
  stopCapability: AgentPanelCapability
  followUps?: Array<{
    id: string
    label: string
    description: string
    capability: AgentPanelCapability
    onExecute?(): void | Promise<void>
  }>
  /** No `percent`: the amount already sent is unknown. */
  uploadProgress?: { label: string; percent?: number }
  onKeyDownBeforeSubmit?(event: KeyboardEvent<HTMLDivElement>): boolean
  onPaste?: ClipboardEventHandler<HTMLDivElement>
  onDragOver?: DragEventHandler<HTMLDivElement>
  onDrop?: DragEventHandler<HTMLDivElement>
  enhancements?: AgentPanelComposerEnhancements
  /** Names the bound object while typing and offers starters. Picking one only fills the draft. */
  subjectHints?: { hint: string; prompts: string[]; onPick(prompt: string): void }
  toolbar: Omit<AgentComposerToolbarProps, 'sendButton'>
  reviewConversationId?: string
}

export interface AgentPanelViewModel {
  runtime: AgentPanelRuntime
  variant: AgentPanelVariant
  timelineKey: string
  entryRead?: () => Promise<void> | undefined
  onCompletionViewed?: () => void
  onReachTop?: () => void
  header: AgentPanelHeaderModel
  /** Where the conversation came from and what it delegated; right below the header. */
  relations?: ReactNode
  notices: AgentPanelNoticeModel[]
  activities: AgentPanelActivityModel[]
  permissions: AgentPanelPermissionModel[]
  timeline: AgentPanelTimelineItem[]
  composer: AgentPanelComposerModel
  restoreArchived?: () => void
  costLabel?: string | null
  onOpenFilePath?: (path: string) => void
}

export type AgentComposerKeyDecision =
  | 'ignore-composition'
  | 'handled'
  | 'submit'
  | 'block-submit'
  | 'none'

export function isAgentComposerCandidateSelectionKey(input: {
  key: string
  shiftKey: boolean
}): boolean {
  return !input.shiftKey && (input.key === 'Tab' || input.key === 'Enter')
}

export function resolveAgentComposerKeyDecision(input: {
  key: string
  shiftKey: boolean
  isComposing: boolean
  keyCode: number
  handledBeforeSubmit: boolean
  canSubmit: boolean
}): AgentComposerKeyDecision {
  if (input.isComposing || input.keyCode === 229) return 'ignore-composition'
  if (input.handledBeforeSubmit) return 'handled'
  if (input.key === 'Enter' && !input.shiftKey) {
    return input.canSubmit ? 'submit' : 'block-submit'
  }
  return 'none'
}

const messageRevisionCache = new WeakMap<AgentMessage, string>()
let nextSettledRevision = 0

/** Only a change signal for scroll anchoring. Joining full tool output here
 * would copy the entire history on every render, even with cached strings. */
function cachedMessageRevision(message: AgentMessage): string {
  if (message.isStreaming) return agentPanelMessageRevision(message)
  let revision = messageRevisionCache.get(message)
  if (revision === undefined) {
    revision = 'settled:' + ++nextSettledRevision
    messageRevisionCache.set(message, revision)
  }
  return revision
}

export function agentPanelMessageRevision(message: AgentMessage): string {
  const contentRevision = message.content
    .map((block) => {
      switch (block.type) {
        case 'text':
          return `text:${block.text}`
        case 'thinking':
          return `thinking:${block.thinking}`
        case 'tool_use':
          return `tool-use:${block.id}:${block.name}:${block._rawInputJson ?? JSON.stringify(block.input)}`
        case 'tool_result':
          return `tool-result:${block.tool_use_id}:${block.is_error ? 'error' : 'success'}:${block.content}`
      }
    })
    .join('|')
  return `${message.id}:${message.isStreaming ? 'streaming' : 'settled'}:${contentRevision}`
}

const MIN_COMPOSER_HEIGHT = 118
const MAX_COMPOSER_HEIGHT = 520
const MIN_MESSAGES_HEIGHT = 180

/** A claimed conversation may present its identity while keeping this panel's actions and composer. */
export const AgentPanelHeaderOverride = createContext<
  ((header: AgentPanelHeaderModel) => ReactElement) | null
>(null)

function timelineTime(item: AgentPanelTimelineItem) {
  if (item.kind === 'message') return item.message.timestamp
  return (item.kind === 'status' ? item.timestamp : undefined) ?? Number.MAX_SAFE_INTEGER
}
type TimelineNotice = Extract<AgentPanelTimelineItem, { kind: 'status' }> & { timestamp: number }
export const AgentPanelTimelineNotices = createContext<TimelineNotice[]>([])

export function AgentPanelView({ model }: { model: AgentPanelViewModel }): ReactElement {
  const renderHeader = useContext(AgentPanelHeaderOverride)
  const mainRef = useRef<HTMLDivElement>(null)
  const branches = usePanelBranches()
  const panelId = useId() + ':' + model.timelineKey
  useLayoutEffect(() => {
    const generation = useWorkspaceStore.getState().generation
    return registerMessagePanel(panelId, (target) => {
      const root = mainRef.current
      if (
        !root?.isConnected ||
        root.closest('[inert],[hidden]') ||
        generation !== useWorkspaceStore.getState().generation
      )
        return null
      const item = model.timeline.find(
        (entry) =>
          entry.kind === 'message' &&
          entry.message.id === target.messageId &&
          entry.conversationId === target.conversationId &&
          entry.workspaceKey === target.workspaceKey,
      )
      if (item?.kind !== 'message') return null
      const composer = model.composer
      return {
        message: item.message,
        branches: branches(item.detached),
        quote:
          model.restoreArchived || composer.disabled
            ? undefined
            : (text: string) => {
                const current = composer.value
                const next = current + (current.trim() ? '\n\n' : '') + text + '\n\n'
                if (composer.maxLength && next.length > composer.maxLength)
                  throw new Error('引用后超过消息长度限制')
                composer.onChange(next)
                composerHandleOf(root.querySelector('.agent-input'))?.focus()
              },
      }
    })
  }, [panelId, model, branches])
  const notices = useContext(AgentPanelTimelineNotices)
  const timeline = notices.length
    ? [...model.timeline, ...notices].sort((a, b) => timelineTime(a) - timelineTime(b))
    : model.timeline
  const timelineRevision = timeline
    .map((item) =>
      item.kind === 'message'
        ? cachedMessageRevision(item.message)
        : item.kind === 'question'
          ? `${item.id}:${item.question.title}:${item.question.questions.map((question) => question.question).join(',')}:${item.question.submitting ? 'submitting' : ''}:${item.question.answered}:${item.question.status}:${item.question.resolution}:${item.question.error ?? ''}`
          : `${item.id}:${item.label}:${item.detail ?? ''}`,
    )
    .concat(model.permissions.map((permission) => permission.id))
    .join('|')
  const conversationScroll = useConversationScroll(
    `${model.variant}:${model.timelineKey}`,
    timelineRevision,
    model.onReachTop,
    { items: model.timeline, entryRead: model.entryRead },
  )
  useCompletionViewed(
    conversationScroll.listRef,
    model.timelineKey,
    model.onCompletionViewed,
    timelineRevision,
  )

  return (
    <div
      className={`agent-panel agent-panel-${model.variant} agent-chat-compact`}
      data-agent-panel-runtime={model.runtime}
      data-agent-panel-variant={model.variant}
    >
      <div className="agent-conversation-main" ref={mainRef}>
        {renderHeader ? (
          renderHeader(model.header)
        ) : (
          <PanelHeader key={model.timelineKey} model={model.header} />
        )}
        {model.relations}
        <NoticePermissionArea notices={model.notices} activities={[]} permissions={[]} />
        <MessageTimeline
          key={`timeline:${model.timelineKey}`}
          panelId={panelId}
          timelineKey={model.timelineKey}
          surface={model.variant}
          items={timeline}
          activities={model.activities}
          permissions={model.permissions}
          listRef={conversationScroll.listRef}
          onScroll={conversationScroll.onScroll}
          onWheel={conversationScroll.onWheel}
          onPointerDown={conversationScroll.onPointerDown}
          onTouchStart={conversationScroll.onTouchStart}
          onPrepend={conversationScroll.keepPosition}
          onOpenFilePath={model.onOpenFilePath}
        />
        {model.costLabel ? <div className="agent-cost">{model.costLabel}</div> : null}
        {model.restoreArchived ? (
          <div className="conversation-archive-composer">
            这个工作会话已归档。恢复后才能继续发送消息。
            <button type="button" onClick={model.restoreArchived}>
              恢复会话
            </button>
          </div>
        ) : (
          <>
            {model.composer.reviewConversationId && (
              <>
                <AiReviews conversationId={model.composer.reviewConversationId} />
                <CloudProposal conversation={model.composer.reviewConversationId} />
              </>
            )}
            <ComposerFrame
              key={model.timelineKey}
              model={model.composer}
              awaitingApproval={model.permissions.length > 0}
              mainRef={mainRef}
              followLatest={conversationScroll.followLatest}
            />
          </>
        )}
      </div>
    </div>
  )
}

// Capture before opening diagnostics can re-render controlled inputs. Only sample
// live cards in the invoking panel, never an embedded transcript or another tab.
function captureQuestionCounts(button: HTMLButtonElement) {
  const panel = button.closest('.agent-conversation-main')
  panel
    ?.querySelectorAll<HTMLElement>(
      ':scope > .agent-messages > .agent-question-message > [data-question-card]',
    )
    .forEach((node) => {
      const checkedCount = Number(node.dataset.checkedCount)
      const domCheckedCount = node.querySelectorAll('.agent-question-options input:checked').length
      recordRendererDiagnosticLog(checkedCount === domCheckedCount ? 'info' : 'warn', [
        '[QuestionCard] snapshot',
        { card: node.dataset.questionCard, checkedCount, domCheckedCount },
      ])
    })
}

export function PanelHeader({ model }: { model: AgentPanelHeaderModel }): ReactElement {
  const [editing, setEditing] = useState<string | null>(null)
  const diagnosticsDisabled = model.diagnostics.state !== 'enabled'
  const diagnosticsTitle = diagnosticsDisabled
    ? model.diagnostics.reason || model.diagnostics.label
    : model.diagnostics.label
  const statusAndDiagnostics = (
    <>
      <div
        className={`agent-panel-status ${model.status.tone}`}
        role="status"
        aria-live="polite"
        title={model.status.detail}
      >
        <span className="agent-panel-status-dot" />
        <span>{model.status.label}</span>
      </div>
      {model.openTab && (
        <button
          type="button"
          className="agent-panel-diagnostics"
          data-agent-action="open-tab"
          data-tab-open={model.tabOpen || undefined}
          title="在中间 Tab 打开"
          aria-label="在中间 Tab 打开"
          onClick={model.openTab}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M4 6V3a1 1 0 0 1 1-1h9v12H4v-2M4 5h10M8 2v3M10 9H1m3-3L1 9l3 3" />
          </svg>
        </button>
      )}
      {model.diagnostics.state !== 'hidden' ? (
        <button
          type="button"
          className="agent-panel-diagnostics"
          data-agent-action="diagnostics"
          onClick={(event) => {
            captureQuestionCounts(event.currentTarget)
            model.diagnostics.onInvoke()
          }}
          disabled={diagnosticsDisabled}
          title={diagnosticsTitle}
          aria-label={diagnosticsTitle}
        >
          <IconClipboard size={14} />
        </button>
      ) : null}
    </>
  )
  const edit = model.editTitle
  const editor =
    edit && editing === edit.id ? (
      <ConversationTitleEditor
        key={edit.id}
        title={model.title}
        annotation={edit.annotation}
        onCancel={() => setEditing(null)}
        onSave={(title, note) => {
          edit.save(title, note)
          setEditing(null)
        }}
      />
    ) : null
  const title = edit ? (
    <>
      <button
        type="button"
        className="conversation-edit-title"
        title="编辑标题与标注"
        onClick={() => setEditing(edit.id)}
      >
        <strong title={model.title}>{model.title}</strong>
        <span className="agent-chat-edit-icon" aria-hidden="true">
          <IconPencil size={12} />
        </span>
      </button>
      {edit.annotation && (
        <button
          type="button"
          className="agent-chat-note"
          title={`个人标注（点击编辑）：${edit.annotation}`}
          onClick={() => setEditing(edit.id)}
        >
          <span>{edit.annotation}</span>
        </button>
      )}
    </>
  ) : (
    <strong className="agent-chat-title-readonly" title={model.title + ' · 当前会话不支持修改标题'}>
      {model.title}
    </strong>
  )
  return (
    <header className="agent-panel-header" data-agent-landmark="header">
      {editor ?? (
        <div className={`agent-panel-header-main${edit?.annotation ? ' has-note' : ''}`}>
          <div className="agent-panel-heading">{title}</div>
          <div className="agent-panel-header-actions">{statusAndDiagnostics}</div>
        </div>
      )}
    </header>
  )
}

export function NoticePermissionArea({
  notices,
  activities,
  permissions,
  landmark = true,
}: {
  notices: AgentPanelNoticeModel[]
  activities: AgentPanelActivityModel[]
  permissions: AgentPanelPermissionModel[]
  landmark?: boolean
}): ReactElement {
  return (
    <section
      className="agent-panel-notice-area"
      {...(landmark ? { 'data-agent-landmark': 'notice-permission' } : {})}
    >
      {notices.map((notice) => (
        <div key={notice.id} className={`agent-panel-notice ${notice.tone}`} role="status">
          <strong>{notice.title}</strong>
          {notice.detail ? <span>{notice.detail}</span> : null}
          {notice.diagnostic ? (
            <details className="agent-panel-notice-diagnostic">
              <summary>原始错误</summary>
              <pre>{notice.diagnostic}</pre>
            </details>
          ) : null}
          {notice.actions?.length ? (
            <div className="agent-panel-activity-actions">
              {notice.actions.map((action) => (
                <button
                  key={action.id}
                  type="button"
                  disabled={action.disabled}
                  onClick={action.onInvoke}
                >
                  {action.label}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ))}
      {activities.map((activity) => (
        <ActivityCard key={activity.id} model={activity} />
      ))}
      {permissions.map((permission) => (
        <PermissionCard key={permission.id} model={permission} />
      ))}
    </section>
  )
}

function ActivityCard({ model }: { model: AgentPanelActivityModel }): ReactElement {
  const renderActions = (actions: AgentPanelActivityAction[]): ReactElement | null =>
    actions.length > 0 ? (
      <div className="agent-panel-activity-actions">
        {actions.map((action) => (
          <button
            key={action.id}
            type="button"
            className={action.tone === 'danger' ? 'danger' : undefined}
            disabled={action.disabled}
            onClick={action.onInvoke}
          >
            {action.label}
          </button>
        ))}
      </div>
    ) : null

  const dismissLabel = model.dismissLabel || '关闭'
  const Heading = model.rows.length ? 'summary' : 'div'
  const Container = model.rows.length ? 'details' : 'div'

  return (
    <div className={`agent-panel-activity ${model.tone}`}>
      <Container>
        <Heading className="agent-panel-activity-heading">
          <strong title={model.title}>{model.title}</strong>
          <span>{model.status}</span>
          {model.rows.length > 0 ? (
            <span className="agent-panel-activity-toggle">
              <span>明细</span>
              <span>收起</span>
            </span>
          ) : null}
          {renderActions(model.actions)}
          {model.onDismiss ? (
            <span className="agent-panel-activity-actions agent-panel-activity-dismiss">
              <button
                type="button"
                aria-label={dismissLabel}
                data-activity-dismiss=""
                onClick={model.onDismiss}
              >
                {dismissLabel}
              </button>
            </span>
          ) : null}
        </Heading>
        {model.rows.length > 0 ? (
          <div className="agent-panel-activity-rows">
            {model.rows.map((row) => (
              <div className="agent-panel-activity-row" key={row.id}>
                <span title={row.label}>{row.label}</span>
                {row.detail ? <em>{row.detail}</em> : null}
                {row.meta ? <small>{row.meta}</small> : null}
                {renderActions(row.actions ?? [])}
              </div>
            ))}
          </div>
        ) : null}
      </Container>
      {model.detail ? <p>{model.detail}</p> : null}
    </div>
  )
}

function PermissionCard({ model }: { model: AgentPanelPermissionModel }): ReactElement {
  return (
    <div className={`tool-confirmation-card ${model.tone === 'warning' ? 'warning' : ''}`}>
      <div className="confirmation-header">
        <IconTool size={14} />
        {model.title}
      </div>
      <div className="confirmation-body">
        {model.rows.map((row, index) => (
          <div className="confirmation-row" key={`${row.label}-${index}`}>
            <span className="confirmation-label">{row.label}:</span>
            <span
              className={`confirmation-value ${row.monospace ? 'confirmation-params' : ''} ${row.tone ?? ''}`}
              style={
                row.monospace && row.value.length > 1024
                  ? { whiteSpace: 'pre-wrap', maxHeight: '30vh', overflow: 'auto', minWidth: 0 }
                  : undefined
              }
            >
              {row.value}
            </span>
          </div>
        ))}
      </div>
      <div className="confirmation-actions">
        {model.actions.map((action) => (
          <button
            key={action.id}
            type="button"
            className={`confirm-${action.tone}-btn`}
            disabled={action.disabled}
            onClick={action.onInvoke}
          >
            {action.tone === 'reject' ? <IconError size={12} /> : <IconCheck size={12} />}
            {action.label}
          </button>
        ))}
      </div>
    </div>
  )
}

// Navigation only. An assistant reply cannot open or authorize a customizer session.
function PersonalizationLink({ workspaceKey }: { workspaceKey: string | null }) {
  const space = useFixedSpacesStore((s) => s.spaces?.personal)
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const custom = useWorkspaceStore((s) => s.settingsSnapshot?.customSpace)
  if (
    ref.kind !== 'local' ||
    (!custom && (!space?.diaryRootConfirmed || ref.path !== space.workspacePath)) ||
    ref.path !== workspaceKey
  )
    return null
  return (
    <button
      className="space-settings-link"
      onClick={() => showWorkspaceHome(ref, 'user', 'personalization')}
    >
      前往个性化设置 →
    </button>
  )
}

export function MessageTimeline({
  panelId,
  timelineKey,
  surface,
  items,
  activities = [],
  permissions = [],
  listRef,
  onScroll,
  onWheel,
  onPointerDown,
  onTouchStart,
  onPrepend,
  onOpenFilePath,
}: {
  panelId?: string
  timelineKey: string
  surface: AgentPanelVariant
  items: AgentPanelTimelineItem[]
  activities?: AgentPanelActivityModel[]
  permissions?: AgentPanelPermissionModel[]
  listRef: RefObject<HTMLDivElement | null>
  onScroll?: UIEventHandler<HTMLDivElement>
  onWheel?: WheelEventHandler<HTMLDivElement>
  onPointerDown?: PointerEventHandler<HTMLDivElement>
  onTouchStart?: TouchEventHandler<HTMLDivElement>
  onPrepend: (update: () => void) => void
  onOpenFilePath?: (path: string) => void
}): ReactElement {
  // Projections can split one reply into tool and prose messages. Use the same bounded
  // turn history for both, without copying remote messages into the local Agent store.
  const lastVideoReply = items.findLast(
    (item) =>
      item.kind === 'message' &&
      item.conversationId?.startsWith('video-') &&
      item.message.role === 'assistant' &&
      !item.message.isStreaming,
  )
  const turn: AgentMessage[] = []
  let previousMessage: Extract<AgentPanelTimelineItem, { kind: 'message' }> | undefined
  const start = useProgressiveTimelineStart(surface, timelineKey, items, listRef, onPrepend)
  const { drafts, editAnswer } = useQuestionDrafts(timelineKey)
  const visibleQuestions = () =>
    new Set(items.filter((item) => item.kind === 'question').map((item) => item.id))
  return (
    <div
      ref={listRef}
      className="agent-messages conversation-copy-surface"
      data-agent-landmark="timeline"
      onScroll={onScroll}
      onWheel={onWheel}
      onPointerDown={onPointerDown}
      onTouchStart={onTouchStart}
    >
      {items.map((item, index) => {
        if (item.kind === 'message') {
          if (
            item.message.role === 'user' ||
            previousMessage?.conversationId !== item.conversationId ||
            previousMessage?.workspaceKey !== item.workspaceKey
          )
            turn.length = 0
          previousMessage = item
          turn.push(item.message)
          if (index < start) return null
          const documents =
            onOpenFilePath &&
            !item.message.isStreaming &&
            item.message.role === 'assistant' &&
            item.message.content.some((block) => block.type === 'text' && block.text.includes('《'))
              ? documentsForReply(item.message, turn)
              : undefined
          return (
            <Fragment key={item.id}>
              <ConversationMessageRenderer
                panelId={panelId}
                documents={documents}
                detached={item.detached}
                surface={surface}
                message={item.message}
                conversationId={item.conversationId}
                workspaceKey={item.workspaceKey}
                onOpenFilePath={onOpenFilePath}
              />
              {item.conversationId?.startsWith('document-') &&
                item.message.role === 'assistant' &&
                !item.message.isStreaming &&
                item.message.rawText && (
                  <WritingChanges
                    message={item.message.id}
                    id={item.conversationId}
                    paths={[
                      ...new Set([...documentsForReply(item.message, turn, true).values()].flat()),
                    ]}
                    root={item.workspaceKey}
                  />
                )}
              {item === lastVideoReply && <StoryReviewLink id={item.conversationId} />}
              {item.message.role === 'assistant' &&
                !item.message.isStreaming &&
                item.message.content.some(
                  (block) =>
                    block.type === 'text' &&
                    /个性化设置|定制\s*Agent|个性化.{0,16}定制/u.test(block.text),
                ) && <PersonalizationLink workspaceKey={item.workspaceKey} />}
            </Fragment>
          )
        }
        if (index < start) return null
        if (item.kind === 'question') {
          return (
            <QuestionCard
              key={item.id}
              model={item.question}
              draft={drafts.get(item.id)}
              onEdit={(field, edit) => editAnswer(item.id, field, edit, visibleQuestions)}
            />
          )
        }
        return (
          <div className="agent-timeline-status" key={item.id} role="status">
            <span />
            <strong>{item.label}</strong>
            {item.detail ? <em>{item.detail}</em> : null}
            {item.action && <button onClick={item.action.run}>{item.action.label}</button>}
            <span />
          </div>
        )
      })}
      <NoticePermissionArea
        notices={[]}
        activities={activities}
        permissions={permissions}
        landmark={false}
      />
    </div>
  )
}

// The label span hides edge spaces and line breaks. Use that visible identity
// only when unique. The provider still requires the current, exact wire label.
function questionOptions(question: AgentPanelQuestionModel['questions'][number]) {
  const options = question.options ?? []
  if (!question.multiSelect) return options.map((option) => ({ ...option, key: option.label }))
  const counts = new Map<string, number>()
  const keys = options.map(({ label }) => {
    const key = label.replace(/^[ \t\n\r\f]+|[ \t\n\r\f]+$/gu, '')
    counts.set(key, (counts.get(key) ?? 0) + 1)
    return key
  })
  return options.map((option, index) => ({
    ...option,
    key: counts.get(keys[index]) === 1 ? 'unique:' + keys[index] : 'exact:' + option.label,
  }))
}

function QuestionCard({
  model,
  draft,
  onEdit,
}: {
  model: AgentPanelQuestionModel
  draft?: QuestionDraft
  onEdit(field: string, edit: AnswerUpdate): void
}): ReactElement {
  // Derive validation and submission from the same visible fields, even after a remote refresh.
  const fields = model.questions.map((question) => {
    const options = questionOptions(question)
    const available = new Map(options.map((option) => [option.key, option.label]))
    const field = JSON.stringify([question.id, question.question, !!question.multiSelect])
    const answer = draft?.get(field)
    const selected = (answer?.choices ?? []).flatMap((key) => available.get(key) ?? [])
    const freeText = question.freeText ?? !options.length
    const text = freeText ? (answer?.text ?? '') : ''
    const values = question.multiSelect ? [...selected] : selected.slice(0, 1)
    if (text.trim() && (question.multiSelect || !values.length)) values.push(text.trim())
    return { field, question, options, selected, freeText, text, values }
  })
  const unanswered = fields.filter(({ question, values }) => !question.optional && !values.length)
  const toggle = (field: string, key: string, checked: boolean) => {
    onEdit(field, (current) => {
      const next = new Set(current.choices)
      if (checked) next.add(key)
      else next.delete(key)
      return { ...current, choices: [...next] }
    })
  }
  const answered = model.answered || model.status === 'resolved'
  const ended = model.status === 'cancelled' || model.status === 'ended'
  const disabled = answered || ended || model.submitting || model.disabled
  // Only correlate events within this mounted card. Never log request IDs, labels or answers.
  const card = useId()
  const skipped = answered && model.skipped
  const canSkip = model.onSkip && !answered && !ended && fields.length > 0
  const activeMulti = !answered && !ended && fields.some(({ question }) => question.multiSelect)
  const checkedCount = fields.reduce(
    (count, field) => count + (field.question.multiSelect ? field.selected.length : 0),
    0,
  )
  useLayoutEffect(() => {
    if (!activeMulti) return
    recordRendererDiagnosticLog('info', ['[QuestionCard] active', { card }])
    return () => recordRendererDiagnosticLog('info', ['[QuestionCard] inactive', { card }])
  }, [activeMulti, card])
  useLayoutEffect(() => {
    if (activeMulti)
      recordRendererDiagnosticLog('info', ['[QuestionCard] selection', { card, checkedCount }])
  }, [activeMulti, card, checkedCount])
  return (
    <div className="agent-message assistant agent-question-message">
      <div
        className="agent-question-card"
        data-question-card={activeMulti ? card : undefined}
        data-checked-count={activeMulti ? checkedCount : undefined}
      >
        <strong>
          {skipped
            ? model.resolution === 'new_turn'
              ? '已跳过 · 远端已开启新一轮'
              : '已跳过'
            : model.title}
        </strong>
        {fields.map(({ field, question, options, selected, freeText, text }) => (
          <div key={field} className="agent-question-item">
            <span>{question.header || question.question}</span>
            {question.header ? <small>{question.question}</small> : null}
            {skipped ? null : options.length && question.multiSelect ? (
              <span className="agent-question-options">
                {options.map((option) => (
                  <label key={option.key}>
                    <input
                      type="checkbox"
                      disabled={disabled}
                      checked={selected.includes(option.label)}
                      onChange={(event) => {
                        const checked = event.currentTarget.checked
                        recordRendererDiagnosticLog('info', [
                          '[QuestionCard] change',
                          { card, checked, trusted: event.nativeEvent.isTrusted },
                        ])
                        toggle(field, option.key, checked)
                      }}
                    />
                    <span>{option.label}</span>
                    {option.description ? <small>{option.description}</small> : null}
                  </label>
                ))}
              </span>
            ) : options.length ? (
              <select
                disabled={disabled}
                aria-label={question.header || question.question}
                value={selected[0] ?? ''}
                onChange={(event) => {
                  const value = event.currentTarget.value
                  onEdit(field, () => ({ choices: value ? [value] : [], text: '' }))
                }}
              >
                <option value="">请选择</option>
                {options.map((option) => (
                  <option key={option.label} value={option.label}>
                    {option.label}
                    {option.description ? ` · ${option.description}` : ''}
                  </option>
                ))}
              </select>
            ) : null}
            {freeText && !skipped && (
              <input
                maxLength={model.maxAnswerLength}
                disabled={disabled}
                aria-label={question.header || question.question}
                value={text}
                onChange={(event) => {
                  const value = event.currentTarget.value
                  onEdit(field, (current) => ({
                    choices: question.multiSelect ? current.choices : [],
                    text: value,
                  }))
                }}
              />
            )}
          </div>
        ))}
        {!skipped && (
          <div className="agent-question-actions">
            <button
              type="button"
              disabled={unanswered.length > 0 || model.questions.length === 0 || disabled}
              onClick={() =>
                model.onSubmit(
                  Object.fromEntries(fields.map(({ question, values }) => [question.id, values])),
                )
              }
            >
              {answered
                ? model.resolution === 'new_turn'
                  ? '已提交为新一轮消息'
                  : '已回答'
                : ended
                  ? '问题已结束'
                  : model.submitting && !model.skipping
                    ? '等待 Agent 确认…'
                    : model.status === 'expired'
                      ? '提交答案并继续'
                      : '提交回答'}
            </button>
            {canSkip && (
              <>
                <button
                  type="button"
                  className="agent-question-skip"
                  disabled={disabled}
                  onClick={model.onSkip}
                  title="跳过本次提问，让 Agent 根据已有信息继续执行"
                >
                  {model.skipping ? '跳过中…' : '跳过'}
                </button>
                <span className="agent-question-hint" role="status">
                  {model.skipping ? '等待 Agent 确认…' : '跳过不提交草稿'}
                </span>
              </>
            )}
          </div>
        )}
        {/* Status changes must never insert a row above the option under the pointer. */}
        {model.status === 'expired' && !answered ? (
          <div className="agent-question-hint" role="status">
            原问题等待已超时。仍可提交答案；支持续接的 Agent 会在本会话中开启新一轮处理。
          </div>
        ) : ended ? (
          <div className="agent-question-hint" role="status">
            该问题已{model.status === 'cancelled' ? '取消' : '结束'}，请在下方消息框中继续对话。
          </div>
        ) : null}
        {!canSkip && !answered && !ended && !model.submitting && unanswered.length > 0 ? (
          <div className="agent-question-hint" role="status">
            按选项回答时，请先完成：
            {unanswered.map(({ question }) => question.header || question.question).join('、')}
          </div>
        ) : null}
        {model.onReplyInComposer && !answered && !ended ? (
          <button type="button" disabled={disabled} onClick={model.onReplyInComposer}>
            直接用文字回复
          </button>
        ) : null}
        {model.replyText ? (
          <p className="agent-question-hint">文字回复：{model.replyText}</p>
        ) : null}
        {model.error ? <div className="agent-question-error">{model.error}</div> : null}
      </div>
    </div>
  )
}

export function ComposerFrame({
  awaitingApproval,
  model,
  mainRef,
  followLatest,
}: {
  followLatest(): void
  model: AgentPanelComposerModel
  awaitingApproval: boolean
  mainRef: Ref<HTMLDivElement>
}): ReactElement {
  const { activePermissionMode, permissionMode } = model.toolbar
  const composerRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<ComposerEditorHandle | null>(null)
  const externalTextareaRef = model.textareaRef
  const setTextareaRef = useCallback(
    (node: ComposerEditorHandle | null) => {
      textareaRef.current = node
      if (typeof externalTextareaRef === 'function') externalTextareaRef(node)
      else if (externalTextareaRef)
        (externalTextareaRef as React.MutableRefObject<ComposerEditorHandle | null>).current = node
    },
    [externalTextareaRef],
  )
  const voice = useComposerVoiceInput(textareaRef, model, !model.voiceDisabled)
  const rendererFocusRequestPendingRef = useRef(false)
  const resolvedMainRef = mainRef as React.RefObject<HTMLDivElement | null>
  // Fixed heights are temporary overrides. Each mount starts in content-sized mode,
  // including installations that used to persist a tall, empty composer.
  const [height, setHeight] = useState<number | null>(null)
  const [maxHeight, setMaxHeight] = useState(MAX_COMPOSER_HEIGHT)
  const resized = height !== null
  // Keep the chosen height, so it returns when the panel has room for it again.
  const resizedHeight = height === null ? null : Math.min(height, maxHeight)
  const focusRenderer = useCallback(() => {
    if (rendererFocusRequestPendingRef.current) return
    rendererFocusRequestPendingRef.current = true
    void window.cclinkStudio.window
      .focusRenderer()
      .catch((error) => {
        console.warn('[AgentComposer] 输入焦点切回工作台失败:', error)
      })
      .finally(() => {
        rendererFocusRequestPendingRef.current = false
      })
  }, [])
  const measureMaxHeight = useCallback((): number => {
    const main = resolvedMainRef.current
    const composer = composerRef.current
    const mainBox = main?.getBoundingClientRect()
    if (!main || !composer || !mainBox?.height) return MAX_COMPOSER_HEIGHT
    const composerBox = composer.getBoundingClientRect()
    const messages = main.querySelector(':scope > .agent-messages')
    // The composer is the last item in the column. Its distance to the bottom is
    // negative when content overflows, so this excludes every other sibling.
    const available =
      mainBox.bottom -
      composerBox.bottom -
      (parseFloat(getComputedStyle(composer).marginBottom) || 0) +
      composerBox.height +
      (messages?.getBoundingClientRect().height ?? 0)
    // In a small panel the messages give up their reserved height first.
    return Math.min(
      MAX_COMPOSER_HEIGHT,
      Math.max(MIN_COMPOSER_HEIGHT, available - MIN_MESSAGES_HEIGHT),
    )
  }, [resolvedMainRef])
  const clampHeight = useCallback(
    (nextHeight: number): number =>
      Math.min(Math.max(nextHeight, MIN_COMPOSER_HEIGHT), measureMaxHeight()),
    [measureMaxHeight],
  )

  useLayoutEffect(() => {
    const main = resolvedMainRef.current
    const composer = composerRef.current
    if (!resized || !main || !composer) return
    const update = (): void => {
      const next = measureMaxHeight()
      // Ignore subpixel differences so our own resize cannot cause another one.
      setMaxHeight((current) => (Math.abs(current - next) < 1 ? current : next))
    }
    update()
    // Messages fill the remaining space, so they resize whenever a sibling does.
    const observer = new ResizeObserver(update)
    observer.observe(main)
    observer.observe(composer)
    const messages = main.querySelector(':scope > .agent-messages')
    if (messages) observer.observe(messages)
    return () => observer.disconnect()
  }, [measureMaxHeight, resized, resolvedMainRef])

  const startResize = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return
      event.preventDefault()
      const startY = event.clientY
      const startHeight = composerRef.current?.getBoundingClientRect().height ?? MIN_COMPOSER_HEIGHT
      const move = (moveEvent: PointerEvent): void =>
        setHeight(clampHeight(startHeight + startY - moveEvent.clientY))
      const finish = (): void => {
        document.body.classList.remove('is-resizing-composer')
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', finish)
        window.removeEventListener('pointercancel', finish)
      }
      document.body.classList.add('is-resizing-composer')
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', finish)
      window.addEventListener('pointercancel', finish)
    },
    [clampHeight],
  )

  const resource = model.enhancements?.resourceCandidates
  const skill = model.enhancements?.skillCandidates
  const picker = resource?.open ? resource : skill?.open ? skill : undefined
  useEffect(() => {
    if (picker && picker.selectedIndex >= picker.items.length && picker.selectedIndex !== 0)
      picker.onActiveIndexChange(Math.max(0, picker.items.length - 1))
  }, [picker])
  const composingRef = useRef(false)
  const [composing, setComposing] = useState(false)
  const mountedItems = model.enhancements?.mountedResources?.items ?? []
  const isDraftAttachment = (item: (typeof mountedItems)[number]) =>
    isTransientMount(item) || Boolean(item.ref.selectedText?.trim())
  const hasDraftAttachments = mountedItems.some(isDraftAttachment)
  const persistentMountIds = [
    ...mountedItems.filter((item) => !isDraftAttachment(item)).map((item) => 'res:' + item.id),
    ...(model.enhancements?.mountedSkills?.items ?? []).map(
      (skill) => 'skill:' + skill.skillId + ':' + skill.version,
    ),
  ]
  const toolbarMenu = useComposerMenu(model.toolbar.menuRequest)
  const {
    text: suggestion,
    awaitingAutomatic,
    recordAccepted,
    dismiss,
    waiting,
    notice,
    requestManualSuggestion,
    cancelManualSuggestion,
  } = usePromptSuggestion(model.suggestionSource, {
    hidden: Boolean(
      model.suggestionHidden ||
      model.disabled ||
      model.uploadProgress ||
      composing ||
      model.pastedText ||
      model.value ||
      voice.active ||
      toolbarMenu.openMenu ||
      picker ||
      model.enhancements?.images?.items.length ||
      hasDraftAttachments,
    ),
    persistentMountIds,
  })
  const suggestionStatus = waiting ? '正在生成建议… · Esc 取消' : notice
  const acceptSuggestion = useCallback(() => {
    const node = textareaRef.current
    if (!suggestion || !node || node.value || composingRef.current) return
    recordAccepted()
    node.focus()
    node.replaceRange(0, 0, suggestion)
  }, [suggestion, recordAccepted])
  const submit = useCallback(() => {
    if (model.disabled || !model.canSubmit) return
    followLatest()
    void model.onSubmit()
  }, [model, followLatest])

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (
        composingRef.current ||
        textareaRef.current?.isComposing ||
        event.nativeEvent.isComposing ||
        event.nativeEvent.keyCode === 229
      )
        return
      // 语音输入进行中：Enter 只结束录音并落字，绝不发送；Esc 取消。
      if (voice.active && !event.metaKey && !event.ctrlKey && !event.altKey) {
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault()
          void finishVoiceInput()
          return
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          cancelVoiceInput()
          return
        }
      }
      // Modified Enter belongs to the command router, including disabled capabilities.
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault()
        return
      }
      if (picker) {
        const count = picker.items.length
        if (event.key === 'Escape') {
          event.preventDefault()
          picker.onRequestClose()
          return
        }
        if (count && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
          event.preventDefault()
          picker.onActiveIndexChange(
            (picker.selectedIndex + count + (event.key === 'ArrowUp' ? -1 : 1)) % count,
          )
          return
        }
        if (count && isAgentComposerCandidateSelectionKey(event)) {
          event.preventDefault()
          if (resource?.open)
            resource.onPick(resource.items[resource.selectedIndex] ?? resource.items[0])
          else if (skill?.open) skill.onPick(skill.items[skill.selectedIndex] ?? skill.items[0])
          return
        }
      }
      if (!event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
        if (event.key === 'Enter' && event.repeat) {
          event.preventDefault()
          return
        }
        if (event.key === 'Tab') {
          if (picker || suggestion) {
            event.preventDefault()
            event.stopPropagation()
            if (!picker && !event.repeat) acceptSuggestion()
            return
          }
          const node = textareaRef.current
          if (
            !toolbarMenu.openMenu &&
            node?.isFocused() &&
            !node.value &&
            (waiting || (!event.repeat && requestManualSuggestion()))
          ) {
            event.preventDefault()
            event.stopPropagation()
            return
          }
        }
        if (event.key === 'Escape' && !model.value && !model.pastedText) {
          if (suggestionStatus || suggestion) {
            event.preventDefault()
            event.stopPropagation()
            if (suggestionStatus) cancelManualSuggestion()
            else dismiss()
            return
          }
          // A pending prediction has no visible UI to close. Keep Escape available to the host.
          if (awaitingAutomatic) dismiss()
        }
        if (suggestion && event.key === 'Enter') {
          event.preventDefault()
          event.stopPropagation()
          acceptSuggestion()
          return
        }
      }
      const handledBeforeSubmit = model.onKeyDownBeforeSubmit?.(event) ?? false
      const decision = resolveAgentComposerKeyDecision({
        key: event.key,
        shiftKey: event.shiftKey,
        isComposing: false,
        keyCode: event.nativeEvent.keyCode,
        handledBeforeSubmit,
        canSubmit: !model.disabled && model.canSubmit,
      })
      if (decision !== 'submit' && decision !== 'block-submit') return
      event.preventDefault()
      if (decision === 'submit') return submit()
      const node = textareaRef.current
      if (
        !event.altKey &&
        !picker &&
        !toolbarMenu.openMenu &&
        !waiting &&
        node?.isFocused() &&
        !node.value
      )
        requestManualSuggestion()
    },
    [
      model,
      submit,
      voice.active,
      picker,
      resource,
      skill,
      suggestion,
      dismiss,
      acceptSuggestion,
      waiting,
      awaitingAutomatic,
      suggestionStatus,
      toolbarMenu.openMenu,
      requestManualSuggestion,
      cancelManualSuggestion,
    ],
  )

  const enhancements = model.enhancements
  const mounts = enhancements?.mountedResources
  const pinned = mounts?.items.filter((r) => !isMessageFile(r)) ?? []
  const attachments = mounts?.items.filter(isMessageFile) ?? []
  const toolbar = model.toolbar
  const showContextUsage = Boolean(
    toolbar.contextUsage ||
    (toolbar.contextCompaction && toolbar.contextCompaction.status !== 'idle') ||
    toolbar.contextUsageSupported,
  )
  const compactContextTone = resolveCompactContextUsageTone(
    toolbar.contextUsage ?? null,
    toolbar.contextCompaction ?? IDLE_COMPACTION,
  )
  const cardToneClass =
    compactContextTone === 'critical'
      ? ' tone-critical'
      : compactContextTone === 'warning'
        ? ' tone-warning'
        : ''
  const handleOpenResourceMenuFromSlot = useCallback(() => {
    if (!toolbar.onOpenResourceMenu) {
      toolbarMenu.setOpenMenu('add')
      return
    }
    toolbar.onOpenResourceMenu()
    requestAnimationFrame(() => textareaRef.current?.focus())
  }, [toolbar, toolbarMenu])
  const composerHint =
    model.hint ||
    (model.queue?.pauseReason
      ? model.queue.items.length
        ? '队列已暂停，点击「继续队列」后发送。'
        : '队列已暂停。加入队列后，点击「继续队列」发送。'
      : undefined)
  return (
    <>
      <div
        className="agent-composer-resize-handle"
        role="separator"
        aria-label="调整消息区和输入区高度"
        aria-orientation="horizontal"
        aria-valuemin={MIN_COMPOSER_HEIGHT}
        aria-valuemax={resized ? maxHeight : MAX_COMPOSER_HEIGHT}
        aria-valuenow={resizedHeight ?? undefined}
        tabIndex={0}
        onPointerDown={startResize}
        onDoubleClick={() => setHeight(null)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
          event.preventDefault()
          // Attachments can make the composer taller than its chosen height.
          const current = Math.max(
            resizedHeight ?? 0,
            composerRef.current?.getBoundingClientRect().height ?? 0,
          )
          setHeight(clampHeight(current + (event.key === 'ArrowUp' ? 12 : -12)))
        }}
      />
      {model.queue ? <QueuedMessageList model={model.queue} /> : null}
      {activePermissionMode && permissionMode && activePermissionMode !== permissionMode && (
        <div className="agent-turn-permission" role="status">
          本轮仍为「{getPermissionModeOption(activePermissionMode).label}」，下一轮使用「
          {getPermissionModeOption(permissionMode).label}」。
          <span>
            {awaitingApproval ? '当前请求仍需你确认。' : '如需立即结束本轮权限，请停止当前运行。'}
          </span>
        </div>
      )}
      {model.subjectHints && (
        <div className="appdev-composer-hints" role="group" aria-label="当前对象与快捷问题">
          <span title={model.subjectHints.hint}>@ {model.subjectHints.hint}</span>
          {model.subjectHints.prompts.map((prompt) => (
            <button
              type="button"
              key={prompt}
              title={'填入输入框：' + prompt}
              disabled={model.disabled}
              onClick={() => model.subjectHints?.onPick(prompt)}
            >
              {prompt}
            </button>
          ))}
        </div>
      )}
      {composerHint ? <p className="agent-composer-queue-hint">{composerHint}</p> : null}
      <div
        ref={composerRef}
        className={`agent-composer-wrap ${resized ? 'resized' : ''}`}
        style={resizedHeight === null ? undefined : { height: resizedHeight }}
        data-agent-landmark="composer"
        data-agent-command-host={model.commandTarget?.host}
        data-agent-command-epoch={model.commandTarget?.epoch}
        data-agent-command-conversation={model.commandTarget?.conversationId}
        data-agent-command-run={model.commandTarget?.runId ?? undefined}
        data-agent-command-workspace={model.commandTarget?.workspaceKey ?? undefined}
      >
        {enhancements?.resourceCandidates?.open ? (
          <ResourceCandidateMenu
            candidates={enhancements.resourceCandidates.items}
            selectedIndex={enhancements.resourceCandidates.selectedIndex}
            onActiveIndexChange={enhancements.resourceCandidates.onActiveIndexChange}
            onPick={enhancements.resourceCandidates.onPick}
            anchorRef={composerRef}
            onRequestClose={enhancements.resourceCandidates.onRequestClose}
          />
        ) : null}
        {enhancements?.skillCandidates?.open ? (
          <SlashCandidateMenu
            candidates={enhancements.skillCandidates.items}
            selectedIndex={enhancements.skillCandidates.selectedIndex}
            onActiveIndexChange={enhancements.skillCandidates.onActiveIndexChange}
            onPick={enhancements.skillCandidates.onPick}
            anchorRef={composerRef}
            onRequestClose={enhancements.skillCandidates.onRequestClose}
          />
        ) : null}
        <div className={`agent-input-card${cardToneClass}`}>
          <div className={`agent-input-top-slot${cardToneClass}`}>
            <MountedResourceBar
              resources={pinned}
              emptyLabel={enhancements?.mountedResources?.emptyLabel}
              onRemove={(id) => enhancements?.mountedResources?.onRemove(id)}
              onOpen={enhancements?.mountedResources?.onOpen}
              skills={enhancements?.mountedSkills?.items ?? []}
              availableSkills={enhancements?.mountedSkills?.availableSkills ?? []}
              onRemoveSkill={(skill) => enhancements?.mountedSkills?.onRemove(skill)}
              unavailableReason={
                toolbar.onOpenResourceMenu ? undefined : '当前会话不支持挂资源，点击查看可添加内容'
              }
              onOpenResourceMenu={handleOpenResourceMenuFromSlot}
            />

            {showContextUsage ? (
              <AgentContextUsageControl
                contextUsage={toolbar.contextUsage ?? null}
                contextCompaction={toolbar.contextCompaction ?? IDLE_COMPACTION}
                canCompact={toolbar.canCompact ?? false}
                running={toolbar.loading}
                runtimeBinding={toolbar.runtime.management?.runtimeBinding}
                onCompactContext={toolbar.onCompactContext}
                open={toolbarMenu.openMenu === 'context'}
                onOpenChange={(open) => toolbarMenu.setOpenMenu(open ? 'context' : null)}
              />
            ) : null}
          </div>
          <ComposerAttachments
            files={attachments}
            onOpenFile={mounts?.onOpen}
            onRemoveFile={mounts?.onRemove}
            pastedText={model.pastedText}
            images={enhancements?.images}
          />
          {model.uploadProgress ? (
            <div className="agent-upload-progress" aria-live="polite">
              <div>
                <span>{model.uploadProgress.label}</span>
                {model.uploadProgress.percent !== undefined && (
                  <span>{model.uploadProgress.percent}%</span>
                )}
              </div>
              <progress max={100} value={model.uploadProgress.percent} />
            </div>
          ) : null}
          <div className="agent-composer-entry">
            <ComposerEditor
              ref={setTextareaRef}
              data-draft-key={model.draftKey}
              draft={model.draft ?? model.value}
              session={model.session ?? 'standalone'}
              validate={model.validate}
              disabled={model.disabled}
              maxLength={model.maxLength}
              onPointerDown={focusRenderer}
              onFocus={focusRenderer}
              onCompositionStart={() => {
                composingRef.current = true
                setComposing(true)
                cancelManualSuggestion()
              }}
              onCompositionEnd={() => {
                composingRef.current = false
                setComposing(false)
              }}
              onChange={(event) => {
                cancelManualSuggestion()
                ;(model.onDraftChange ?? model.onChange)(event)
              }}
              onKeyDown={handleKeyDown}
              onPaste={(event) => {
                cancelManualSuggestion()
                model.onPaste?.(event)
              }}
              onDragOver={model.onDragOver}
              onDrop={(event) => {
                cancelManualSuggestion()
                model.onDrop?.(event)
              }}
              placeholder={suggestion || suggestionStatus ? '' : model.placeholder}
              aria-description={
                suggestion
                  ? '建议：' + suggestion + '。按 Tab 或 Enter 采纳，Esc 忽略。'
                  : suggestionStatus
                    ? suggestionStatus + '。'
                    : undefined
              }
            />
            {suggestionStatus && (
              <div className="agent-prompt-suggestion" role="status">
                {suggestionStatus}
              </div>
            )}
            {suggestion && (
              <div className="agent-prompt-suggestion">
                <span>{suggestion}</span>{' '}
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label="采纳建议"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={acceptSuggestion}
                >
                  <kbd>Tab</kbd> 或 <kbd>Enter</kbd> 采纳
                </button>
              </div>
            )}
          </div>
          {!model.voiceDisabled && <VoiceInputStrip owner={voice.owner} />}
          <ActionBar
            toolbarMenu={toolbarMenu}
            model={model}
            submit={submit}
            voice={model.voiceDisabled ? undefined : voice}
          />
        </div>
      </div>
    </>
  )
}

export function ActionBar({
  toolbarMenu,
  model,
  submit,
  voice,
}: {
  toolbarMenu: ReturnType<typeof useComposerMenu>
  model: AgentPanelComposerModel
  submit(): void
  /** 语音输入（麦克风按钮放在发送左侧）。 */
  voice?: { owner: string; toggle(): void }
}): ReactElement {
  const [followUpOpen, setFollowUpOpen] = useState(false)
  const followUpRef = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!followUpOpen) return
    const close = (event: globalThis.PointerEvent): void => {
      if (!followUpRef.current?.contains(event.target as Node)) setFollowUpOpen(false)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [followUpOpen])
  const stopLabel = model.stopLabel || '停止'
  const stopAction =
    model.submitting && model.stopCapability.state !== 'hidden' ? (
      <span
        className="agent-disabled-action"
        title={
          model.stopCapability.state === 'disabled'
            ? model.stopCapability.reason || '当前不能停止'
            : stopLabel
        }
      >
        <button
          type="button"
          className="agent-abort-btn agent-composer-labeled-action"
          data-agent-action="stop"
          onClick={() => void model.onStop?.()}
          disabled={model.stopCapability.state !== 'enabled'}
          aria-label={
            model.stopCapability.state === 'disabled'
              ? model.stopCapability.reason || '当前不能停止'
              : stopLabel
          }
        >
          <IconStop size={15} />
          <span>{stopLabel}</span>
        </button>
      </span>
    ) : null
  const sendAction = (
    <button
      type="button"
      className="agent-send-btn agent-composer-labeled-action"
      data-agent-action="send"
      onClick={submit}
      disabled={!model.canSubmit || model.disabled}
      title={model.submitLabel || '发送'}
      aria-label={model.submitLabel || '发送'}
    >
      <IconSend size={17} />
      <span>{model.submitLabel || '发送'}</span>
    </button>
  )
  const primaryAction = (
    <span className="agent-composer-primary-actions">
      {voice ? (
        <VoiceMicButton owner={voice.owner} disabled={model.disabled} onToggle={voice.toggle} />
      ) : null}
      {stopAction}
      {sendAction}
      {model.submitting && model.followUps ? (
        <span
          className="agent-follow-up-anchor"
          ref={followUpRef}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              setFollowUpOpen(false)
              followUpRef.current
                ?.querySelector<HTMLButtonElement>('.agent-follow-up-toggle')
                ?.focus()
              event.stopPropagation()
            }
          }}
        >
          <button
            type="button"
            className="agent-send-btn agent-follow-up-toggle"
            aria-label="更多发送方式"
            aria-expanded={followUpOpen}
            onClick={() => setFollowUpOpen(!followUpOpen)}
          >
            <IconChevronDown size={14} />
          </button>
          {followUpOpen ? (
            <div className="agent-follow-up-menu" role="group" aria-label="后续消息操作">
              {model.followUps.map((action) => (
                <button
                  key={action.id}
                  type="button"
                  data-agent-action={action.id}
                  disabled={action.capability.state !== 'enabled'}
                  onClick={() => {
                    setFollowUpOpen(false)
                    void action.onExecute?.()
                  }}
                >
                  <span>{action.label}</span>
                  <small>
                    {action.capability.state === 'enabled'
                      ? action.description
                      : action.capability.reason}
                  </small>
                </button>
              ))}
            </div>
          ) : null}
        </span>
      ) : null}
    </span>
  )

  return (
    <div data-agent-landmark="action-bar">
      <AgentComposerToolbarView menu={toolbarMenu} {...model.toolbar} sendButton={primaryAction} />
    </div>
  )
}

function WritingChanges({
  paths: tools,
  root,
  message,
  id,
}: {
  paths: string[]
  root?: string | null
  message: string
  id: string
}) {
  const row = useDocuments(root ?? '').find((r) => r.id === id)
  const changed = row?.changes?.find((c) => c.message === message)?.path
  const paths = [
    ...new Set(
      [...tools, ...(changed ? [changed] : [])].map((p) =>
        root && p.startsWith(root + '/') ? p.slice(root.length + 1) : p,
      ),
    ),
  ]
  const git = useGitStore(
    (s) => !!root && s.workspacePath === root && s.snapshot?.availability === 'available',
  )
  if (!paths.length) return null
  return (
    <div className="file-reply">
      已修改 · {paths.join('、')}
      {git && (
        <button onClick={() => useGitStore.getState().openOperationDialog('changes')}>
          在 Git 面板查看改动
        </button>
      )}
    </div>
  )
}
