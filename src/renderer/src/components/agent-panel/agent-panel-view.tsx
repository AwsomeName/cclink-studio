import { useFixedSpacesStore } from '../../features/workspace-open/fixed-spaces-store'
import { showWorkspaceHome } from '../../features/workspace-open/workspace-home-navigation'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { AiReviews } from '../AiReviews'
import { ConversationTitleEditor } from '../../features/agent-conversations/conversation-title-editor'
import {
  Fragment,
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
  type Ref,
  type TouchEventHandler,
  type UIEventHandler,
  type WheelEventHandler,
} from 'react'
import type { AgentMessage } from '../../types'
import type { AgentContextChip } from '../../features/agent-conversations/view-model'
import type {
  AgentResourceCandidate,
  AgentSlashCandidate,
} from '../../features/agent-conversations/view-model'
import type { AgentMountedResource } from '../../types'
import type { AgentSkillRef } from '@shared/agent-role'
import type { AgentSkillSummary } from '@shared/agent-skill'
import { ConversationMessageRenderer } from '../common/ConversationMessageRenderer'
import {
  IconCheck,
  IconChevronDown,
  IconCircle,
  IconClipboard,
  IconError,
  IconMonitor,
  IconPaperclip,
  IconPencil,
  IconPlus,
  IconRefresh,
  IconRobot,
  IconSend,
  IconSparkle,
  IconStop,
  IconTool,
} from '../common/Icons'
import { FloatingSurface } from '../common/FloatingSurface'
import { AgentContextBar } from '../../features/agent-conversations/agent-context-bar'
import {
  ResourceCandidateMenu,
  SlashCandidateMenu,
} from '../../features/agent-conversations/context-candidate-menu'
import { MountedResourceBar } from '../../features/agent-conversations/mounted-resource-bar'
import { VoiceInputStrip, VoiceMicButton } from '../../features/voice-input/VoiceInput'
import { useComposerVoiceInput } from '../../features/voice-input/use-composer-voice-input'
import {
  cancelVoiceInput,
  finishVoiceInput,
} from '../../features/voice-input/voice-input-controller'
import { MountedSkillStrip } from '../../features/agent-conversations/mounted-skill-strip'
import { OtherSessionUpdates } from '../../features/agent-conversations/other-session-updates'
import { ImageAttachmentStrip } from '../../features/agent-conversations/image-attachment-strip'
import type { AgentImageAttachment } from '@shared/ipc/agent'
import {
  AgentComposerToolbarView,
  useComposerMenu,
  AgentContextUsageControl,
  resolveCompactContextUsageTone,
  type AgentComposerToolbarProps,
} from '../../features/agent-composer/AgentComposerToolbar'
import { useConversationScroll } from '../../features/agent-conversations/use-conversation-scroll'
import { AGENT_IMAGE_ACCEPT } from '../../features/agent-conversations/image-attachments'
import { AgentPermissionModeMenu } from '../../features/agent-composer/agent-permission-mode-menu'
import type { PermissionMode } from '../../types'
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

export interface AgentPanelSelect {
  label: string
  value: string
  options: Array<{ value: string; label: string; detail?: string; disabled?: boolean }>
  onChange(value: string): void
}
export interface AgentPanelHeaderModel {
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
  onSubmitChoices?(answers: Record<string, string[]>): void
  onSubmit?(answers: Record<string, string>): void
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

export interface AgentPanelEmptyModel {
  title: string
  description: string
  suggestions?: string[]
}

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
    onApprove?: (image: AgentImageAttachment) => void
    preparation?: { busy: boolean; error?: string; cancel(): void }
  }
}

export interface AgentPanelComposerModel {
  commandTarget?: {
    codexHost?: boolean
    epoch?: string
    conversationId: string
    runId: string | null
    workspaceKey: string | null
  }
  queue?: QueuedMessageListModel
  allowQueueWhileRunning?: boolean
  submitLabel?: string
  hint?: string
  voiceDisabled?: boolean
  value: string
  placeholder: string
  /** Accessible name of the input when the placeholder alone is not a stable label. */
  inputLabel?: string
  canSubmit: boolean
  submitting: boolean
  disabled?: boolean
  maxLength?: number
  textareaRef?: Ref<HTMLTextAreaElement>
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
    onExecute(): void | Promise<void>
  }>
  uploadProgress?: { label: string; percent: number }
  onKeyDownBeforeSubmit?(event: KeyboardEvent<HTMLTextAreaElement>): boolean
  onPaste?: ClipboardEventHandler<HTMLTextAreaElement>
  onDragOver?: DragEventHandler<HTMLTextAreaElement>
  onDrop?: DragEventHandler<HTMLTextAreaElement>
  enhancements?: AgentPanelComposerEnhancements
  actionBar:
    | {
        /** Text-only conversation whose runtime and permissions are fixed elsewhere. */
        kind: 'simple'
        selector?: AgentPanelSelect
        action?: AgentPanelActivityAction
        hint: string
        /** Where the AI runs; shown in the card's top slot of the side chat. */
        location?: { label: string; detail: string }
        /** Shown only when the runtime accepts images; files go through the panel's own import. */
        addImages?: { disabled?: boolean; onAdd(files: File[]): void }
      }
    | {
        kind: 'local'
        toolbar: Omit<AgentComposerToolbarProps, 'sendButton' | 'canSend'>
      }
    | {
        kind: 'remote'
        runtimeLabel: string
        permissionMode?: PermissionMode
        onPermissionModeChange?(mode: PermissionMode): void
        onAddImages?: (files: File[]) => void
        capabilities: {
          addContext: AgentPanelCapability
          role: AgentPanelCapability
          permissionMode: AgentPanelCapability
          contextUsage: AgentPanelCapability
          runtime: AgentPanelCapability
        }
      }
}

export interface AgentPanelViewModel {
  runtime: AgentPanelRuntime
  variant: AgentPanelVariant
  timelineKey: string
  header: AgentPanelHeaderModel
  contextChips: AgentContextChip[]
  notices: AgentPanelNoticeModel[]
  activities: AgentPanelActivityModel[]
  permissions: AgentPanelPermissionModel[]
  timeline: AgentPanelTimelineItem[]
  empty: AgentPanelEmptyModel
  composer: AgentPanelComposerModel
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
  return input.key === 'Tab' || (input.key === 'Enter' && !input.shiftKey)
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

/** 消息对象不可变：未变化的历史消息复用缓存，每帧只重算正在流式输出的那一条。 */
function cachedMessageRevision(message: AgentMessage): string {
  if (message.isStreaming) return agentPanelMessageRevision(message)
  let revision = messageRevisionCache.get(message)
  if (revision === undefined) {
    revision = agentPanelMessageRevision(message)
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
  // CodexHost chats look the same as local ones; only CCLink's own remote toolbar keeps the old chrome.
  const compact =
    model.variant === 'side' &&
    (model.runtime === 'local' || model.composer.actionBar.kind === 'simple')
  const conversationScroll = useConversationScroll(model.timelineKey, timelineRevision)

  return (
    <div
      className={`agent-panel agent-panel-${model.variant}${compact ? ' agent-chat-compact' : ''}`}
      data-agent-panel-runtime={model.runtime}
      data-agent-panel-variant={model.variant}
    >
      <div className="agent-conversation-main" ref={mainRef}>
        {renderHeader ? (
          renderHeader(model.header)
        ) : (
          <PanelHeader key={model.timelineKey} model={model.header} compact={compact} />
        )}
        {!compact && model.contextChips.length > 0 && <ContextBar chips={model.contextChips} />}
        <NoticePermissionArea notices={model.notices} activities={[]} permissions={[]} />
        <MessageTimeline
          items={timeline}
          empty={compact ? undefined : model.empty}
          showAuthor={compact}
          activities={model.activities}
          permissions={model.permissions}
          listRef={conversationScroll.listRef}
          onScroll={conversationScroll.onScroll}
          onWheel={conversationScroll.onWheel}
          onPointerDown={conversationScroll.onPointerDown}
          onTouchStart={conversationScroll.onTouchStart}
          onOpenFilePath={model.onOpenFilePath}
        />
        {model.costLabel ? <div className="agent-cost">{model.costLabel}</div> : null}
        {model.composer.commandTarget?.conversationId &&
          !model.composer.commandTarget.codexHost && (
            <AiReviews conversationId={model.composer.commandTarget.conversationId} />
          )}
        <ComposerFrame compact={compact} model={model.composer} mainRef={mainRef} />
      </div>
    </div>
  )
}

export function PanelHeader({
  model,
  compact,
}: {
  model: AgentPanelHeaderModel
  compact: boolean
}): ReactElement {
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
      {model.diagnostics.state !== 'hidden' ? (
        <button
          type="button"
          className="agent-panel-diagnostics"
          data-agent-action="diagnostics"
          onClick={model.diagnostics.onInvoke}
          disabled={diagnosticsDisabled}
          title={diagnosticsTitle}
          aria-label={diagnosticsTitle}
        >
          <IconClipboard size={14} />
        </button>
      ) : null}
    </>
  )
  if (compact) {
    const isEditing = Boolean(model.editTitle && editing === model.editTitle.id)
    const hasNote = Boolean(model.editTitle?.annotation)
    return (
      <header className="agent-panel-header" data-agent-landmark="header">
        {isEditing && model.editTitle ? (
          <ConversationTitleEditor
            key={editing!}
            title={model.title}
            annotation={model.editTitle.annotation}
            onCancel={() => setEditing(null)}
            onSave={(title, note) => {
              model.editTitle?.save(title, note)
              setEditing(null)
            }}
          />
        ) : (
          <div className={`agent-panel-header-main${hasNote ? ' has-note' : ''}`}>
            <div className="agent-panel-heading">
              {model.editTitle ? (
                <>
                  <button
                    type="button"
                    className="conversation-edit-title"
                    title="编辑标题与标注"
                    onClick={() => setEditing(model.editTitle!.id)}
                  >
                    <strong title={model.title}>{model.title}</strong>
                    <span className="agent-chat-edit-icon" aria-hidden="true">
                      <IconPencil size={12} />
                    </span>
                  </button>
                  {model.editTitle.annotation && (
                    <button
                      type="button"
                      className="agent-chat-note"
                      title={`个人标注（点击编辑）：${model.editTitle.annotation}`}
                      onClick={() => setEditing(model.editTitle!.id)}
                    >
                      <span>{model.editTitle.annotation}</span>
                    </button>
                  )}
                </>
              ) : (
                <strong className="agent-chat-title-readonly" title={model.title}>
                  {model.title}
                </strong>
              )}
            </div>
            <div className="agent-panel-header-actions">
              <OtherSessionUpdates />
              {statusAndDiagnostics}
            </div>
          </div>
        )}
      </header>
    )
  }

  return (
    <header className="agent-panel-header" data-agent-landmark="header">
      <IconRobot size={15} />
      <div className="agent-panel-heading">
        {model.editTitle ? (
          editing === model.editTitle.id ? (
            <ConversationTitleEditor
              key={editing}
              title={model.title}
              annotation={model.editTitle.annotation}
              onCancel={() => setEditing(null)}
              onSave={(title, note) => {
                model.editTitle?.save(title, note)
                setEditing(null)
              }}
            />
          ) : (
            <>
              <button
                type="button"
                className="conversation-edit-title"
                title="编辑标题与标注"
                onClick={() => setEditing(model.editTitle!.id)}
              >
                <strong>{model.title}</strong> <span aria-hidden="true">✎</span>
              </button>
              {model.editTitle.annotation && (
                <span className="agent-chat-note">{model.editTitle.annotation}</span>
              )}
            </>
          )
        ) : (
          <strong>{model.title}</strong>
        )}
        <span>{model.runtimeLabel}</span>
      </div>
      {statusAndDiagnostics}
    </header>
  )
}

export function ContextBar({ chips }: { chips: AgentContextChip[] }): ReactElement {
  return (
    <div data-agent-landmark="context">
      <AgentContextBar chips={chips} />
    </div>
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
  items,
  empty,
  showAuthor = false,
  activities = [],
  permissions = [],
  listRef,
  onScroll,
  onWheel,
  onPointerDown,
  onTouchStart,
  onOpenFilePath,
}: {
  items: AgentPanelTimelineItem[]
  empty?: AgentPanelEmptyModel
  showAuthor?: boolean
  activities?: AgentPanelActivityModel[]
  permissions?: AgentPanelPermissionModel[]
  listRef?: Ref<HTMLDivElement>
  onScroll?: UIEventHandler<HTMLDivElement>
  onWheel?: WheelEventHandler<HTMLDivElement>
  onPointerDown?: PointerEventHandler<HTMLDivElement>
  onTouchStart?: TouchEventHandler<HTMLDivElement>
  onOpenFilePath?: (path: string) => void
}): ReactElement {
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
      {items.length === 0 ? (
        empty ? (
          <EmptyState model={empty} />
        ) : null
      ) : (
        items.map((item) => {
          if (item.kind === 'message') {
            return (
              <Fragment key={item.id}>
                <ConversationMessageRenderer
                  detached={item.detached}
                  showAuthor={showAuthor}
                  message={item.message}
                  conversationId={item.conversationId}
                  workspaceKey={item.workspaceKey}
                  onOpenFilePath={onOpenFilePath}
                />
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
          if (item.kind === 'question') {
            return <QuestionCard key={item.id} model={item.question} />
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
        })
      )}
      <NoticePermissionArea
        notices={[]}
        activities={activities}
        permissions={permissions}
        landmark={false}
      />
    </div>
  )
}

export function EmptyState({ model }: { model: AgentPanelEmptyModel }): ReactElement {
  return (
    <div className="agent-panel-empty" data-agent-state="empty">
      <IconSparkle size={24} />
      <strong>{model.title}</strong>
      <span>{model.description}</span>
      {model.suggestions?.length ? (
        <div className="agent-panel-empty-suggestions">
          {model.suggestions.map((suggestion) => (
            <span key={suggestion}>{suggestion}</span>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function QuestionCard({ model }: { model: AgentPanelQuestionModel }): ReactElement {
  const [choices, setChoices] = useState<Record<string, string[]>>({})
  const [custom, setCustom] = useState<Record<string, string>>({})
  const selectedOptions = (id: string) => (Object.hasOwn(choices, id) ? choices[id]! : [])
  const textAnswer = (id: string) => (Object.hasOwn(custom, id) ? custom[id]! : '')
  const values = (id: string) => [
    ...selectedOptions(id),
    ...(textAnswer(id).trim()
      ? [model.onSubmitChoices ? textAnswer(id).trim() : textAnswer(id)]
      : []),
  ]
  const unanswered = model.questions.filter((q) => !q.optional && !values(q.id).length)
  const pick = (id: string, options: string[], multi?: boolean) => {
    setChoices((current) => ({ ...current, [id]: options }))
    if (!multi) setCustom((current) => ({ ...current, [id]: '' }))
  }
  const answered = model.answered || model.status === 'resolved'
  const ended = model.status === 'cancelled' || model.status === 'ended'
  const disabled = answered || ended || model.submitting || model.disabled
  return (
    <div className="agent-message assistant agent-question-message">
      <div className="agent-question-card">
        <strong>{model.title}</strong>
        {model.status === 'expired' && !answered ? (
          <div className="agent-question-hint" role="status">
            原问题等待已超时。仍可提交答案；支持续接的 Agent 会在本会话中开启新一轮处理。
          </div>
        ) : ended ? (
          <div className="agent-question-hint" role="status">
            该问题已{model.status === 'cancelled' ? '取消' : '结束'}，请在下方消息框中继续对话。
          </div>
        ) : null}
        {model.questions.map((question) => (
          <div key={question.id} className="agent-question-item">
            <span>{question.header || question.question}</span>
            {question.header ? <small>{question.question}</small> : null}
            {question.options?.length && question.multiSelect ? (
              <span className="agent-question-options">
                {question.options.map((option) => {
                  const selected = new Set(selectedOptions(question.id))
                  return (
                    <label key={option.label}>
                      <input
                        type="checkbox"
                        disabled={disabled}
                        checked={selected.has(option.label)}
                        onChange={(event) => {
                          const next = new Set(selected)
                          if (event.target.checked) next.add(option.label)
                          else next.delete(option.label)
                          pick(question.id, [...next], true)
                        }}
                      />
                      <span>{option.label}</span>
                      {option.description ? <small>{option.description}</small> : null}
                    </label>
                  )
                })}
              </span>
            ) : question.options?.length ? (
              <select
                disabled={disabled}
                aria-label={question.header || question.question}
                value={selectedOptions(question.id)[0] ?? ''}
                onChange={(event) =>
                  pick(question.id, event.target.value ? [event.target.value] : [])
                }
              >
                <option value="">请选择</option>
                {question.options.map((option) => (
                  <option key={option.label} value={option.label}>
                    {option.label}
                    {option.description ? ` · ${option.description}` : ''}
                  </option>
                ))}
              </select>
            ) : null}
            {(question.freeText ?? !question.options?.length) && (
              <input
                maxLength={model.onSubmitChoices ? 8000 : undefined}
                disabled={disabled}
                aria-label={question.header || question.question}
                value={textAnswer(question.id)}
                onChange={(event) => {
                  setCustom((current) => ({ ...current, [question.id]: event.target.value }))
                  if (!question.multiSelect)
                    setChoices((current) => ({ ...current, [question.id]: [] }))
                }}
              />
            )}
          </div>
        ))}
        <button
          type="button"
          disabled={unanswered.length > 0 || model.questions.length === 0 || disabled}
          onClick={() =>
            model.onSubmitChoices
              ? model.onSubmitChoices(
                  Object.fromEntries(model.questions.map((q) => [q.id, values(q.id)])),
                )
              : model.onSubmit?.(
                  Object.fromEntries(
                    model.questions.map((q) => [q.question, values(q.id).join(', ')]),
                  ),
                )
          }
        >
          {answered
            ? model.resolution === 'new_turn'
              ? '已提交为新一轮消息'
              : '已回答'
            : ended
              ? '问题已结束'
              : model.submitting
                ? '等待 Agent 确认…'
                : model.status === 'expired'
                  ? '提交答案并继续'
                  : '提交回答'}
        </button>
        {!answered && !ended && !model.submitting && unanswered.length > 0 ? (
          <div className="agent-question-hint" role="status">
            按选项回答时，请先完成：
            {unanswered.map((question) => question.header || question.question).join('、')}
          </div>
        ) : null}
        {model.onReplyInComposer && !answered && !ended ? (
          <button type="button" disabled={model.submitting} onClick={model.onReplyInComposer}>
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
  compact = false,
  model,
  mainRef,
}: {
  model: AgentPanelComposerModel
  mainRef: Ref<HTMLDivElement>
  compact?: boolean
}): ReactElement {
  const composerRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const externalTextareaRef = model.textareaRef
  const setTextareaRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      textareaRef.current = node
      if (typeof externalTextareaRef === 'function') externalTextareaRef(node)
      else if (externalTextareaRef)
        (externalTextareaRef as React.MutableRefObject<HTMLTextAreaElement | null>).current = node
    },
    [externalTextareaRef],
  )
  const voice = useComposerVoiceInput(textareaRef, model, !model.voiceDisabled)
  const rendererFocusRequestPendingRef = useRef(false)
  const resolvedMainRef = mainRef as React.RefObject<HTMLDivElement | null>
  // Fixed heights are temporary overrides. Each mount starts in content-sized mode,
  // including installations that used to persist a tall, empty composer.
  const [height, setHeight] = useState<number | null>(null)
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
  const clampHeight = useCallback(
    (nextHeight: number): number => {
      const mainHeight = resolvedMainRef.current?.getBoundingClientRect().height ?? 0
      const availableHeight =
        mainHeight > 0
          ? Math.max(MIN_COMPOSER_HEIGHT, mainHeight - MIN_MESSAGES_HEIGHT)
          : nextHeight
      return Math.min(
        Math.max(nextHeight, MIN_COMPOSER_HEIGHT),
        MAX_COMPOSER_HEIGHT,
        availableHeight,
      )
    },
    [resolvedMainRef],
  )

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

  const submit = useCallback(() => {
    if (model.disabled || (model.submitting && !model.allowQueueWhileRunning) || !model.canSubmit)
      return
    void model.onSubmit()
  }, [model])

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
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
      const handledBeforeSubmit = model.onKeyDownBeforeSubmit?.(event) ?? false
      const decision = resolveAgentComposerKeyDecision({
        key: event.key,
        shiftKey: event.shiftKey,
        isComposing: false,
        keyCode: event.nativeEvent.keyCode,
        handledBeforeSubmit,
        canSubmit:
          !model.disabled &&
          (!model.submitting || Boolean(model.allowQueueWhileRunning)) &&
          model.canSubmit,
      })
      if (decision !== 'submit' && decision !== 'block-submit') return
      event.preventDefault()
      if (decision === 'submit') submit()
    },
    [model, submit, voice.active],
  )

  const enhancements = model.enhancements
  const localToolbar = model.actionBar.kind === 'local' ? model.actionBar.toolbar : null
  const location = model.actionBar.kind === 'simple' ? model.actionBar.location : undefined
  const toolbarMenu = useComposerMenu(localToolbar?.menuRequest)
  const showCompactTopSlot =
    compact &&
    Boolean(localToolbar || enhancements?.mountedResources || enhancements?.mountedSkills)
  const compactContextTone =
    compact && localToolbar
      ? resolveCompactContextUsageTone(localToolbar.contextUsage, localToolbar.contextCompaction)
      : 'normal'
  const cardToneClass =
    compactContextTone === 'critical'
      ? ' tone-critical'
      : compactContextTone === 'warning'
        ? ' tone-warning'
        : ''
  const handleOpenResourceMenuFromSlot = useCallback(() => {
    localToolbar?.onOpenResourceMenu()
    requestAnimationFrame(() => textareaRef.current?.focus())
  }, [localToolbar])
  return (
    <>
      <div
        className="agent-composer-resize-handle"
        role="separator"
        aria-label="调整消息区和输入区高度"
        aria-orientation="horizontal"
        aria-valuemin={MIN_COMPOSER_HEIGHT}
        aria-valuemax={MAX_COMPOSER_HEIGHT}
        aria-valuenow={height ?? undefined}
        tabIndex={0}
        onPointerDown={startResize}
        onDoubleClick={() => setHeight(null)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
          event.preventDefault()
          const current =
            height ?? composerRef.current?.getBoundingClientRect().height ?? MIN_COMPOSER_HEIGHT
          setHeight(clampHeight(current + (event.key === 'ArrowUp' ? 12 : -12)))
        }}
      />
      {model.queue ? <QueuedMessageList model={model.queue} /> : null}
      <div
        ref={composerRef}
        className={`agent-composer-wrap ${height === null ? '' : 'resized'}`}
        style={height === null ? undefined : { height }}
        data-agent-landmark="composer"
        data-agent-command-host={model.commandTarget?.codexHost ? 'codexhost' : undefined}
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
        {!compact && enhancements?.mountedResources ? (
          <MountedResourceBar
            resources={enhancements.mountedResources.items}
            onRemove={enhancements.mountedResources.onRemove}
            onOpen={enhancements.mountedResources.onOpen}
          />
        ) : null}
        {!compact && enhancements?.mountedSkills ? (
          <MountedSkillStrip
            skills={enhancements.mountedSkills.items}
            availableSkills={enhancements.mountedSkills.availableSkills}
            onRemove={enhancements.mountedSkills.onRemove}
          />
        ) : null}
        <div className={`agent-input-card${cardToneClass}`}>
          {compact && location ? (
            <div className="agent-input-top-slot">
              <span className="agent-input-location" title={location.detail}>
                <IconMonitor size={12} />
                <span>{location.label}</span>
              </span>
            </div>
          ) : null}
          {showCompactTopSlot ? (
            <div className={`agent-input-top-slot${cardToneClass}`}>
              <MountedResourceBar
                compact
                resources={enhancements?.mountedResources?.items ?? []}
                onRemove={(id) => enhancements?.mountedResources?.onRemove(id)}
                onOpen={enhancements?.mountedResources?.onOpen}
                skills={enhancements?.mountedSkills?.items ?? []}
                availableSkills={enhancements?.mountedSkills?.availableSkills ?? []}
                onRemoveSkill={(skill) => enhancements?.mountedSkills?.onRemove(skill)}
                onOpenResourceMenu={handleOpenResourceMenuFromSlot}
              />
              {localToolbar ? (
                <AgentContextUsageControl
                  compact
                  contextUsage={localToolbar.contextUsage}
                  contextCompaction={localToolbar.contextCompaction}
                  canCompact={localToolbar.canCompact}
                  runtimeBinding={localToolbar.runtimeBinding}
                  onCompactContext={localToolbar.onCompactContext}
                  open={toolbarMenu.openMenu === 'context'}
                  onOpenChange={(open) => toolbarMenu.setOpenMenu(open ? 'context' : null)}
                />
              ) : null}
            </div>
          ) : null}
          {enhancements?.images ? (
            <ImageAttachmentStrip
              images={enhancements.images.items}
              onRemove={enhancements.images.onRemove}
              onApprove={enhancements.images.onApprove}
              preparation={enhancements.images.preparation}
            />
          ) : null}
          {model.uploadProgress ? (
            <div className="agent-upload-progress" aria-live="polite">
              <div>
                <span>{model.uploadProgress.label}</span>
                <span>{model.uploadProgress.percent}%</span>
              </div>
              <progress max={100} value={model.uploadProgress.percent} />
            </div>
          ) : null}
          <textarea
            ref={setTextareaRef}
            className="agent-input"
            aria-label={model.inputLabel}
            value={model.value}
            disabled={model.disabled}
            maxLength={model.maxLength}
            onPointerDown={focusRenderer}
            onFocus={focusRenderer}
            onChange={(event) => model.onChange(event.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={model.onPaste}
            onDragOver={model.onDragOver}
            onDrop={model.onDrop}
            placeholder={model.placeholder}
            rows={2}
          />
          {!model.voiceDisabled && <VoiceInputStrip owner={voice.owner} />}
          <ActionBar
            toolbarMenu={toolbarMenu}
            compact={compact}
            model={model}
            submit={submit}
            voice={model.voiceDisabled ? undefined : voice}
          />
        </div>
        {model.allowQueueWhileRunning && (model.hint || model.queue?.pauseReason) ? (
          <p className="agent-composer-queue-hint">
            {model.hint || '队列已暂停，点击「继续队列」后发送。'}
          </p>
        ) : null}
      </div>
    </>
  )
}

/** The AI choice of a conversation that has not started, in the same menu style as local chats. */
function SimpleRuntimeMenu({
  selector,
  action,
}: {
  selector: AgentPanelSelect
  action?: AgentPanelActivityAction
}): ReactElement {
  const anchorRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const selected = selector.options.find((option) => option.value === selector.value)
  const unavailable = selector.options.filter((option) => option.disabled)
  const renderOption = (option: AgentPanelSelect['options'][number]): ReactElement => (
    <button
      key={option.value}
      type="button"
      className={option.value === selector.value ? 'selected' : ''}
      data-runtime-option={option.value}
      disabled={option.disabled}
      title={option.detail ?? option.label}
      onClick={() => {
        setOpen(false)
        selector.onChange(option.value)
      }}
    >
      <IconRobot size={13} />
      <span>
        <strong>{option.label}</strong>
        {option.detail && <em>{option.detail}</em>}
      </span>
      {option.value === selector.value && <IconCheck size={11} />}
    </button>
  )
  return (
    <div className="agent-composer-menu-wrap" ref={anchorRef}>
      <button
        type="button"
        className="agent-model-btn"
        data-agent-action="runtime"
        aria-label={selector.label}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={selector.label}
        onClick={() => setOpen(!open)}
      >
        <span className="agent-runtime-label">{selected?.label ?? selector.label}</span>
        <IconChevronDown size={12} />
      </button>
      <FloatingSurface
        anchorRef={anchorRef}
        open={open}
        placement="top-end"
        className="agent-composer-menu agent-runtime-menu align-right"
        style={{ maxHeight: 360 }}
        role="dialog"
        onRequestClose={() => setOpen(false)}
      >
        <div className="agent-composer-menu-title">{selector.label}</div>
        {selector.options.filter((option) => !option.disabled).map(renderOption)}
        {action && (
          <button type="button" disabled={action.disabled} onClick={action.onInvoke}>
            <IconRefresh size={13} />
            <span>
              <strong>{action.label}</strong>
            </span>
          </button>
        )}
        {unavailable.length > 0 && (
          <>
            <div className="agent-composer-menu-title">暂不可用</div>
            {unavailable.map(renderOption)}
          </>
        )}
      </FloatingSurface>
    </div>
  )
}

export function ActionBar({
  toolbarMenu,
  compact = false,
  model,
  submit,
  voice,
}: {
  toolbarMenu: ReturnType<typeof useComposerMenu>
  compact?: boolean
  model: AgentPanelComposerModel
  submit(): void
  /** 语音输入（麦克风按钮放在发送左侧）。 */
  voice?: { owner: string; toggle(): void }
}): ReactElement {
  const remoteImageInputRef = useRef<HTMLInputElement>(null)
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
          className={`agent-abort-btn ${model.allowQueueWhileRunning ? 'agent-composer-labeled-action' : ''}`}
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
          {model.allowQueueWhileRunning ? <span>{stopLabel}</span> : null}
        </button>
      </span>
    ) : null
  const sendAction = (
    <button
      type="button"
      className={`agent-send-btn ${model.allowQueueWhileRunning ? 'agent-composer-labeled-action' : ''}`}
      data-agent-action="send"
      onClick={submit}
      disabled={
        !model.canSubmit || (model.submitting && !model.allowQueueWhileRunning) || model.disabled
      }
      title={model.submitLabel || '发送'}
      aria-label={model.submitLabel || '发送'}
    >
      <IconSend size={17} />
      {model.allowQueueWhileRunning ? <span>{model.submitLabel || '发送'}</span> : null}
    </button>
  )
  const primaryAction = (
    <span className="agent-composer-primary-actions">
      {voice ? (
        <VoiceMicButton owner={voice.owner} disabled={model.disabled} onToggle={voice.toggle} />
      ) : null}
      {stopAction}
      {!stopAction || model.allowQueueWhileRunning ? sendAction : null}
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
                    void action.onExecute()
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

  if (model.actionBar.kind === 'local') {
    return (
      <div data-agent-landmark="action-bar">
        <AgentComposerToolbarView
          menu={toolbarMenu}
          {...model.actionBar.toolbar}
          renderContextUsage={!compact}
          canSend={model.canSubmit}
          sendButton={primaryAction}
        />
      </div>
    )
  }

  if (model.actionBar.kind === 'simple') {
    const addImages = model.actionBar.addImages
    return (
      <div className="agent-composer-toolbar" data-agent-landmark="action-bar">
        <div className="agent-composer-tools">
          {addImages && (
            <>
              <input
                ref={remoteImageInputRef}
                type="file"
                accept={AGENT_IMAGE_ACCEPT}
                multiple
                hidden
                onChange={(event) => {
                  const files = Array.from(event.target.files ?? [])
                  event.target.value = ''
                  if (files.length > 0) addImages.onAdd(files)
                }}
              />
              <button
                type="button"
                className="agent-composer-icon-btn"
                data-agent-action="addImages"
                disabled={addImages.disabled}
                title="添加图片（也可粘贴或拖入）"
                aria-label="添加图片"
                onClick={() => remoteImageInputRef.current?.click()}
              >
                {compact ? <IconPaperclip size={14} /> : <IconPlus size={16} />}
              </button>
            </>
          )}
        </div>
        <div className="agent-composer-tools">
          {model.actionBar.selector ? (
            <SimpleRuntimeMenu
              selector={model.actionBar.selector}
              action={model.actionBar.action}
            />
          ) : model.actionBar.hint ? (
            <span className="agent-model-btn agent-model-fixed" title="会话开始后不能更换 AI">
              <span className="agent-runtime-label">{model.actionBar.hint}</span>
            </span>
          ) : null}
          <span className="agent-composer-send-slot">{primaryAction}</span>
        </div>
      </div>
    )
  }

  const remote = model.actionBar
  const capabilityButton = (
    id: keyof typeof remote.capabilities,
    label: string,
    icon: ReactElement,
    className = 'agent-mode-btn',
    showLabel = true,
    onClick?: () => void,
  ): ReactElement | null => {
    const capability = remote.capabilities[id]
    if (capability.state === 'hidden') return null
    return (
      <button
        type="button"
        className={className}
        data-agent-action={id}
        disabled={capability.state !== 'enabled'}
        title={capability.reason || label}
        onClick={onClick}
      >
        {icon}
        {showLabel ? <span>{label}</span> : null}
      </button>
    )
  }

  return (
    <div className="agent-composer-toolbar" data-agent-landmark="action-bar">
      <div className="agent-composer-tools">
        <input
          ref={remoteImageInputRef}
          type="file"
          accept={AGENT_IMAGE_ACCEPT}
          multiple
          hidden
          onChange={(event) => {
            const files = Array.from(event.target.files ?? [])
            event.target.value = ''
            if (files.length > 0) remote.onAddImages?.(files)
          }}
        />
        {capabilityButton(
          'addContext',
          '添加图片',
          <IconPlus size={16} />,
          'agent-composer-icon-btn',
          false,
          () => remoteImageInputRef.current?.click(),
        )}
        {capabilityButton(
          'role',
          '角色',
          <IconRobot size={13} />,
          'agent-mode-btn agent-profile-btn',
        )}
        {remote.permissionMode && remote.onPermissionModeChange ? (
          <AgentPermissionModeMenu
            mode={remote.permissionMode}
            onChange={remote.onPermissionModeChange}
            disabled={remote.capabilities.permissionMode.state !== 'enabled'}
          />
        ) : (
          capabilityButton('permissionMode', '权限', <IconCircle size={8} />)
        )}
      </div>
      <div className="agent-composer-tools">
        {capabilityButton('contextUsage', '–', <span>–</span>, 'agent-context-usage-btn', false)}
        {capabilityButton(
          'runtime',
          remote.runtimeLabel,
          <IconRobot size={13} />,
          'agent-model-btn',
        )}
        <span className="agent-composer-send-slot">{primaryAction}</span>
      </div>
    </div>
  )
}
