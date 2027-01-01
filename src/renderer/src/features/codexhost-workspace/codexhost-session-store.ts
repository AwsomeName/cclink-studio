import { attachmentWarning, queueBlock } from '../agent-conversations/remote-draft-recovery'
import { checkpointRemoteSend, SAVE_PAUSE } from '../agent-conversations/remote-draft-flush'
import type { SavedRemoteDraft } from '@shared/ipc/remote-conversation-drafts'
import { getWorkspaceStateOwnerKey } from '../../utils/workspace-state'
import {
  leaveRemoteBinding,
  boundTabFor,
  remoteDispatchGuard,
  editableRemoteText,
  boundMessage,
} from '../agent-conversations/bound-tab-context'
import {
  captureBindingDeletion,
  ordinaryRemoteFilter,
  remoteScopes,
} from '../remote-session/project-session-bindings'
import { trackConversationEntry } from '../agent-conversations/conversation-entry'
import {
  submissionPreview,
  submitConversationDraft,
  recoverConversationDraft,
  omitKey as omit,
  type ConversationDraft as Draft,
  type SubmissionPreview,
} from '../agent-conversations/conversation-submission'
import { remoteReferenceError, isSelection } from '../agent-conversations/payload'
import { migrateSelections } from '../agent-composer/insert-composer-reference'
import { inlineTerminalGrants } from '../agent-composer/inline-terminal-grants'
import { messageSummary } from '@shared/message-parts'
import {
  cancelImageImport,
  imageImportBlockReason,
  useImageImportJobs,
} from '../agent-conversations/image-import-jobs'
import type { CodexHostHandoffInput } from '@shared/ipc/codexhost-workspace'
import {
  reserveHandoff,
  settleHandoff,
  type HandoffReservation,
} from '../agent-conversations/handoff-reservation'
import { useToastStore } from '../../components/common/Toast'
import { useSettingsStore } from '../../stores/settings-store'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { pinnedSessionIds } from '../agent-conversations/session-pins'
import { MAX_PINNED_SESSIONS } from '@shared/codexhost-session'
import { useWorkspaceStore } from '../../stores/workspace-store'
import type { CodexHostStopInput } from '@shared/ipc/codexhost-workspace'
import {
  changeWaiting,
  queueGate,
  DELIVERY_REVIEW,
  INTERRUPTED_DELIVERY,
  nextQueueReadDelay,
  afterDeliveryReview,
  EDIT_PAUSE,
  editingLastQueuedMessage,
  dispatchableHead,
  queueFull,
  insertWaiting,
  pauseAfterEnqueue,
  QUEUE_FULL,
  WAIT_FOR_STOP,
  STOP_PAUSE,
  pauseReplacements,
  queueAfterStop,
  stopGuard,
  replacementMessage,
  terminalMountKeys,
  type TerminalQueueMessage,
} from '../agent-conversations/conversation-queue'
import type { SessionIssue } from '../agent-conversations/session-groups'
import type { AgentMountedResource } from '../../types'
import type { TransientImageAttachment } from '@shared/image-attachment'
import { create } from 'zustand'
import {
  CODEXHOST_IMAGE_HARNESSES,
  clipCodexHostText,
  hasCodexHostStream,
  isCodexHostTurnRunning as isRunning,
  managesCodexHostApproval,
} from '@shared/codexhost-session'
import type {
  CodexHostHarnessOption,
  CodexHostSessionHarness,
  CodexHostItemView,
  CodexHostInteractionView,
  CodexHostRequestId,
  CodexHostLinkState,
  CodexHostSessionSummary,
  CodexHostSessionView,
  CodexHostInterruptReason,
  CodexHostTurnState,
  CodexHostWorkspaceSessions,
} from '@shared/codexhost-session'
import type { CodexHostSessionUpdate } from '@shared/ipc/codexhost-workspace'
import {
  sameWorkspaceIdentity,
  workspaceRefKey,
  type RemoteWorkspaceRef,
} from '@shared/workspace-ref'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { invalidateCodexHostModels } from '../agent-composer/runtime-model-store'
import { registerPromptSuggestionTurn } from '../agent-composer/use-prompt-suggestion'

/**
 * Renderer view of CodexHost conversations (ADR 0045 §3, ADR 0058). CodexHost owns the list and
 * the content, the main process caches the list; this store only caches what is on screen and re-reads it
 * when the main process says something changed. It is not the agent store.
 */

export interface WorkspaceEntry {
  data?: CodexHostWorkspaceSessions
  error?: string
  /** `null`: a new, unsent session (draft). */
  selectedSessionId: string | null
}

export function hostInteractionKey(sessionId: string, item: CodexHostInteractionView) {
  return JSON.stringify([sessionId, item.epoch, item.turnId, item.requestId])
}

interface SyncNotice {
  /** ACKs only while the Host still projects the same card, never a local turn state. */
  questionReceipts?: Record<string, 'skip' | 'submit'>
  messageIds: string[]
  closedApproval?: string
}

interface Outbox {
  /** A delivery error may temporarily replace the visible edit pause. */
  editingDraft?: boolean
  replacement?: { workspaceKey: string; accepted: boolean }
  items: TerminalQueueMessage[]
  turnId?: string
  epoch?: CodexHostSessionView['epoch']
  /** Preflight refusal. A successful read does not reset the send backoff. */
  busy?: { delay: number; retryAt: number }
  previousTurn?: string
  pauseReason?: string
  dispatchId?: string
}

function needsQueueRead(box: Outbox | undefined) {
  return Boolean(box?.items.length && !box.dispatchId && (!box.pauseReason || box.replacement))
}

function sendFailureReason(error: unknown) {
  const message = (error instanceof Error ? error.message : String(error))
    .trim()
    .replace(/^Error:\s*/i, '')
  if (/继续|请(?:先)?核对/.test(message)) return message
  if (!message || /^[\p{P}\s]+$/u.test(message)) return '发送失败，请核对后再继续'
  const reason = message.replace(/[\s。，、；：！？.,;:!?]+$/u, '')
  return `${reason}，请核对后再继续`
}

/** Last known state of one session, for list rows. In memory only; CodexHost owns the facts. */
export interface CodexHostSessionActivity {
  epoch?: string
  turnId?: string
  state?: CodexHostTurnState
  interruptReason?: CodexHostInterruptReason
  waiting: boolean
  preview: string
  /** Start of the newest turn seen with a user message; orders the session lists. */
  lastUserAt?: number
  removed?: boolean
}

interface HeldMessage {
  messageId: string
  unsent?: boolean
  submitted?: Draft
  queueId?: string
}

export const EMPTY_DRAFT: Draft = { text: '', images: [] }

/** Unsent input and terminal mounts of one session, or of the workspace's new session. */
export const codexHostDraftKey = (ref: RemoteWorkspaceRef, sessionId: string | null): string =>
  sessionId ?? 'new:' + workspaceRefKey(ref)

export function codexHostSideDraftKey(ref: RemoteWorkspaceRef, id: string | null) {
  const draft = codexHostDraftKey(ref, id)
  const binding = !id ? boundTabFor('')?.remote : undefined
  return binding && sameWorkspaceIdentity(binding.ref, ref)
    ? draft + ':bound:' + binding.key
    : draft
}

export interface PendingHostHarness {
  model?: string
  id: CodexHostSessionHarness
  name: string
  path: string
  epoch?: string
  turnId?: string
  acknowledgedGeneration?: number
}

interface CodexHostSessionState {
  handoffs: Record<string, HostSwitch>
  pendingHarnesses: Record<string, PendingHostHarness>
  steering: Record<
    string,
    {
      turnId: string
      epoch: string
      messageId: string
      content: string
      queueId?: string
      status: 'pending' | 'unknown' | 'rejected' | 'received'
      error?: string
      replacementTurnId?: string
    }
  >

  /** Opaque session keys cannot identify their machine before the first list read. */
  draftMachines: Record<string, string>
  drafts: Record<string, Draft>
  /** Read grants and fixed selections share one in-memory resource list per composer. */
  terminalMounts: Record<string, AgentMountedResource[]>
  updateTerminalMounts(
    key: string,
    change: (items: AgentMountedResource[]) => AgentMountedResource[],
  ): void
  /** Main bound the submitted grants to the created session; follow it. */
  moveTerminalMounts(from: string, to: string, submitted: string[]): void
  draftHarness: Record<
    string,
    { id: CodexHostSessionHarness; path: string; acknowledgedGeneration?: number; model?: string }
  >
  awaitingRead: Record<string, boolean>
  readAfterSend(id: string): Promise<void>
  held: Record<string, HeldMessage>
  hold(id: string, message: HeldMessage): void
  resolveHeld(id: string, message: HeldMessage, retry: boolean): Promise<void>
  restoring: Record<string, boolean>
  localOffline: Record<string, boolean>
  /** In-flight composer requests survive a panel remount. Never persisted. */
  pendingActions: Record<
    string,
    { kind: 'submit' | 'stop' | 'model' | 'skip'; questionKey?: string }
  >
  beginAction(
    key: string,
    kind?: 'submit' | 'stop' | 'model' | 'skip',
    questionKey?: string,
  ): (() => void) | undefined
  updateDraft(key: string, change: (draft: Draft) => Draft, machineId?: string): void
  activities: Record<string, CodexHostSessionActivity>
  /** Latest turn the user has seen per session; a completed turn beyond it is「新完成」. */
  seenTurns: Record<string, string>
  markSeen(sessionId: string, viewedTurn: string): void
  refreshActivity(sessionId: string): Promise<void>
  refreshActivities(
    ref: RemoteWorkspaceRef,
    force?: boolean | ReadonlySet<string>,
    skipSelected?: boolean,
  ): Promise<void>
  updateSession(input: CodexHostSessionUpdate): Promise<void>
  removeSession(sessionId: string): Promise<void>
  outboxes: Record<string, Outbox>
  changeQueuedMessage(id: string, messageId: string, action: 'edit' | 'remove'): boolean
  updateOutbox(id: string, change: (box: Outbox) => Outbox): void
  advance(
    id: string,
    resumeIfCurrent?: () => boolean,
    selectedId?: string,
    readStartedAt?: number,
  ): Promise<void>
  workspaces: Record<string, WorkspaceEntry>
  syncNotices: Record<string, SyncNotice>
  acknowledgeQuestion(sessionId: string, key: string, kind: 'skip' | 'submit'): void
  views: Record<string, CodexHostSessionView>
  viewErrors: Record<string, string>
  interruptedAt: Record<string, number>
  links: Record<string, CodexHostLinkState>
  deferBackground: Record<string, boolean>
  fileRevisions: Record<string, number>
  retries: Record<string, { at: number; limited: boolean } | undefined>
  loadWorkspace(ref: RemoteWorkspaceRef, listOnly?: boolean): Promise<void>
  /** Older sessions of that computer, one page at a time. */
  loadMore(ref: RemoteWorkspaceRef): Promise<void>
  select(
    ref: RemoteWorkspaceRef,
    sessionId: string | null,
    afterSend?: boolean,
    source?: 'verified' | 'fallback',
  ): void
  localSends: Record<string, LocalSend[]>
  trackLocalSend(sessionId: string, text: string): () => void
  submitDraft(
    key: string,
    draft: Draft,
    imageScope: string,
    wireContent?: string,
  ): {
    terminalMounts: string[]
    accept(sessionId: string, turnId: string, workspaceKey?: string): void
    cancel(): void
    restore(target?: string): void
  }
  forgetView(sessionId: string): void
  loadSession(sessionId: string, recent?: boolean, verifyTurn?: boolean): Promise<void>
}

const workspaceRefs = new Map<string, RemoteWorkspaceRef>()
const listTickets = new Map<string, number>()
/** First list loads that have not landed yet, with their listOnly flag, so a reconnect can redo them. */
const firstLoads = new Map<string, boolean>()
function listTicket(key: string) {
  const ticket = (listTickets.get(key) ?? 0) + 1
  listTickets.set(key, ticket)
  return () => listTickets.get(key) === ticket
}

function belongsToRef(session: CodexHostSessionView['session'], ref: RemoteWorkspaceRef) {
  return session.machineId === ref.endpointId && session.workspacePath === ref.path
}

export function machineForComposer(state: CodexHostSessionState, key: string) {
  const endpoint = /^new:codexhost:\/\/([^/]+)\//.exec(key)?.[1]
  if (endpoint) {
    try {
      return decodeURIComponent(endpoint)
    } catch {
      return undefined
    }
  }
  return (
    state.views[key]?.session.machineId ??
    state.draftMachines[key] ??
    Object.values(state.workspaces)
      .flatMap((w) => w.data?.sessions ?? [])
      .find((s) => s.id === key)?.machineId
  )
}

function rememberMachine(state: CodexHostSessionState, key: string, owner?: string) {
  if (state.draftMachines[key]) return
  const machineId = machineForComposer(state, key) ?? owner
  if (machineId) return { draftMachines: { ...state.draftMachines, [key]: machineId } }
}

function codexHostSessionWorkspaceKey(
  state: Pick<CodexHostSessionState, 'views'>,
  sessionId: string,
  fallbackDraftKey?: string,
): string | undefined {
  const session = state.views[sessionId]?.session
  if (session) {
    for (const [key, ref] of workspaceRefs) {
      if (belongsToRef(session, ref)) return key
    }
  }
  if (fallbackDraftKey?.startsWith('new:')) return fallbackDraftKey.slice(4)
  return undefined
}

// A host can rebind a workspace id to a new directory before its next list arrives.
export function codexHostWorkspaceEntry(
  state: Pick<CodexHostSessionState, 'workspaces'>,
  ref: RemoteWorkspaceRef,
) {
  const entry = state.workspaces[workspaceRefKey(ref)!]
  return entry?.data?.sessions.some((session) => !belongsToRef(session, ref)) ? undefined : entry
}

export function codexHostTabSession(
  state: CodexHostSessionState,
  ref: RemoteWorkspaceRef,
  id: string,
) {
  const listed = codexHostWorkspaceEntry(state, ref)?.data?.sessions.find((item) => item.id === id)
  const view = state.views[id]
  if (view && (view.removed || !belongsToRef(view.session, ref))) return
  const session = listed ?? view?.session
  return session && !session.archivedAt && belongsToRef(session, ref) ? session : undefined
}

/** Include tab views for read recovery only. A view never changes the side selection or authorizes a send. */
function openedSessions(state: CodexHostSessionState, ref: RemoteWorkspaceRef) {
  const ids = new Set<string>()
  const selected = codexHostWorkspaceEntry(state, ref)?.selectedSessionId
  // A restored list can have a default selection without an open conversation.
  if (
    selected &&
    (state.views[selected] ||
      sameWorkspaceIdentity(ref, useWorkspaceStore.getState().activeWorkspaceRef))
  )
    ids.add(selected)
  for (const tab of useTabStore.getState().tabs) {
    const id = tab.remoteConversation?.sessionId
    if (
      tab.type === 'remote-conversation' &&
      id &&
      tab.workspaceRef &&
      sameWorkspaceIdentity(ref, tab.workspaceRef) &&
      codexHostTabSession(state, ref, id)
    )
      ids.add(id)
  }
  return ids
}

const readsStarted = new Map<string, number>()
const readsLanded = new Map<string, number>()

type LocalSend = (SubmissionPreview | { id: string; text: string; images?: undefined }) & {
  original?: SavedRemoteDraft
  projected?: boolean
  turnId?: string
  timer?: ReturnType<typeof setTimeout>
}

function withLocalSends(sends: Record<string, LocalSend[]>, key: string, entries: LocalSend[]) {
  return entries.length ? { ...sends, [key]: entries } : omit(sends, key)
}

function removeLocalSend(key: string, entry: LocalSend) {
  clearTimeout(entry.timer)
  useCodexHostSessionStore.setState((state) => {
    const current = state.localSends[key]
    if (!current?.some((item) => item.id === entry.id)) return state
    return {
      localSends: withLocalSends(
        state.localSends,
        key,
        current.filter((item) => item.id !== entry.id),
      ),
    }
  })
}

function matchesLocalSend(entry: LocalSend, item: CodexHostItemView, view: CodexHostSessionView) {
  return (
    !entry.projected &&
    item.kind === 'user' &&
    (item.text === entry.text || visibleHostText(view, item.text) === entry.text) &&
    (entry.images === undefined || entry.images === (item.images ?? 0))
  )
}

function watchLocalSend(key: string, entry: LocalSend) {
  const cancel = () => removeLocalSend(key, entry)
  // Only unconfirmed markers for in-turn supplements expire by time.
  entry.timer = setTimeout(cancel, 60_000)
  entry.timer.unref?.()
  useCodexHostSessionStore.setState(({ localSends }) => ({
    localSends: { ...localSends, [key]: [...(localSends[key] ?? []), entry] },
  }))
  return cancel
}

// The receipt and history can arrive in either order. Resolve against the Host's
// turn, even when another client sent identical text or the Host normalized it.
function acceptedSends(
  state: CodexHostSessionState,
  from: string,
  id: string,
  preview: SubmissionPreview,
  turnId: string,
) {
  const current = state.localSends[from] ?? []
  const sends = withLocalSends(
    state.localSends,
    from,
    current.filter((entry) => entry.id !== preview.id),
  )
  const view = state.views[id]
  if (
    view?.removed ||
    view?.turns.some(
      (turn) => turn.id === turnId && turn.items.some((item) => item.kind === 'user'),
    )
  )
    return sends
  return {
    ...sends,
    [id]: [...(sends[id] ?? []), { ...preview, turnId, accepted: true, original: undefined }],
  }
}

/** Requests Studio itself answered or stopped: their closing is no news to the user. */
const settledHere = new Set<string>()
const requestKey = (
  sessionId: string,
  epoch: string | undefined,
  requestId: CodexHostRequestId,
): string => JSON.stringify([sessionId, epoch, requestId])

const withTerminals = (terminalMounts: string[]) =>
  terminalMounts.length ? { terminalMounts } : {}

const referenceKey = (item: AgentMountedResource) => item.ref.terminalMount
export function terminalReferenceKeys(items: AgentMountedResource[] = []) {
  return items.flatMap((item) => referenceKey(item) ?? [])
}

export function allowedTerminalMounts(key: string, submitted: string[] = []) {
  const current = useCodexHostSessionStore.getState().terminalMounts[key] ?? []
  return current.filter((item) => submitted.includes(referenceKey(item) ?? ''))
}

export function hostDraftText(draft: Draft, mounted: AgentMountedResource[] = []) {
  return migrateSelections(
    draft.text,
    mounted,
    mounted.find((r) => r.ref.workspaceKey)?.ref.workspaceKey ?? null,
  ).input.trim()
}

/** Bind only the first queued item to a turn. A later BUSY reply must not retarget it. */
export function enqueueCodexHostMessage(
  sessionId: string,
  content: string,
  images: TransientImageAttachment[],
  view: CodexHostSessionView | undefined,
  sourceDraft?: Draft,
  terminalMounts = terminalReferenceKeys(
    useCodexHostSessionStore.getState().terminalMounts[sessionId],
  ),
  wireContent?: string,
): void {
  if (view && view.session.id !== sessionId) throw Error('队列与会话不匹配')
  const state = useCodexHostSessionStore.getState()
  if (attachmentWarning(sourceDraft)) throw Error(attachmentWarning(sourceDraft))
  if (sourceDraft && (state.drafts[sessionId] ?? EMPTY_DRAFT) !== sourceDraft) return
  const box = state.outboxes[sessionId] ?? { items: [] }
  if (queueFull(box.items)) throw new Error(QUEUE_FULL)
  const { item } = submitConversationDraft({ text: content, images })
  useCodexHostSessionStore.setState({
    ...rememberMachine(state, sessionId, view?.session.machineId),
    // BUSY moves an earlier submission, not the draft currently being edited.
    ...(sourceDraft ? { drafts: omit(state.drafts, sessionId) } : {}),
    outboxes: withOutbox(state.outboxes, sessionId, {
      ...box,
      ...(sourceDraft ? { editingDraft: false } : {}),
      pauseReason: pauseAfterEnqueue(box.pauseReason, !!sourceDraft) ?? undefined,
      ...(!box.items.length
        ? { turnId: view?.activeTurnId ?? view?.turns.at(-1)?.id, epoch: view?.epoch }
        : {}),
      items: insertWaiting(box.items, {
        ...item,
        ...(wireContent && wireContent !== content && { wireContent }),
        ...withTerminals(terminalMounts),
      }),
      ...(state.handoffs[sessionId] ? { pauseReason: HANDOFF_PAUSE } : {}),
    }),
  })
}

/** Only a matching terminal snapshot can release a replacement. The interrupt RPC is an acknowledgement. */
export async function stopCodexHost(input: CodexHostStopInput, replace = false, queuedId?: string) {
  const { sessionId: id, turnId, epoch } = input
  const state = useCodexHostSessionStore.getState()
  const view = state.views[id]
  const matchesView = view?.activeTurnId === turnId && view.epoch === epoch && !view.removed
  // List rows can be fresher than the open view, or the only snapshot of a background run.
  const activity = state.activities[id]
  const current = activity
    ? !activity.removed &&
      activity.turnId === turnId &&
      activity.epoch === epoch &&
      (activity.waiting || isRunning(activity.state)) &&
      activity.state !== 'stopping'
    : matchesView
  if (!current || (replace && !matchesView)) throw new Error('远端任务已结束或切换')
  const finish = state.beginAction(id, 'stop')
  if (!finish) throw new Error('正在等待上一条操作确认')
  try {
    await interruptTurn(input, replace, queuedId)
  } finally {
    finish()
  }
}

async function interruptTurn(input: CodexHostStopInput, replace: boolean, queuedId?: string) {
  const { sessionId: id, turnId, epoch, ref } = input
  const store = useCodexHostSessionStore
  const state = store.getState()
  const box = state.outboxes[id]
  const key = workspaceRefKey(ref)!
  const draft = state.drafts[id] ?? EMPTY_DRAFT
  const view = state.views[id]
  if (box?.replacement || box?.dispatchId) throw new Error('正在等待上一条操作确认')
  const queued = queuedId ? box?.items.find((item) => item.id === queuedId) : undefined
  if (queuedId && !queued) throw new Error('排队消息已变化')
  const message: TerminalQueueMessage | undefined = queued
    ? {
        ...queued,
        afterCancellation: replacementMessage('', [], turnId).afterCancellation,
      }
    : replace
      ? {
          ...replacementMessage(
            hostDraftText(draft, state.terminalMounts[id]),
            draft.images,
            turnId,
          ),
          ...withTerminals(terminalReferenceKeys(state.terminalMounts[id])),
        }
      : undefined
  if (message) {
    const missing = attachmentWarning(queued ?? draft)
    if (missing) throw Error(missing)
    if (!queued && queueFull(box?.items)) throw new Error(QUEUE_FULL)
    if (!queued) {
      const wire = boundMessage(message.content, id, ref)
      if (wire !== message.content) message.wireContent = wire
    }
    if (!message.content && !message.pendingImages.length) throw new Error('请先输入消息')
    state.updateOutbox(id, (b) => ({
      ...b,
      items: insertWaiting(
        b.items.filter((item) => item.id !== message.id),
        message,
      ),
      turnId,
      epoch,
      previousTurn: undefined,
      pauseReason: WAIT_FOR_STOP,
      replacement: { workspaceKey: key, accepted: false },
    }))
    if (!queued) state.updateDraft(id, () => EMPTY_DRAFT)
    const messageId = message.id
    setTimeout(
      () => {
        const current = store.getState().outboxes[id]
        if (current?.replacement && current.items[0]?.id === messageId)
          store.getState().updateOutbox(id, (b) => ({
            ...b,
            pauseReason: '停止确认等待超时，新消息已保留，请核对任务状态后继续',
          }))
      },
      Math.max(1, message.afterCancellation!.deadlineAt - Date.now()),
    ).unref?.()
  } else if (box) state.updateOutbox(id, (b) => ({ ...b, pauseReason: STOP_PAUSE }))
  const undo = settleHere(
    id,
    view?.activeTurnId === turnId && view.epoch === epoch ? view.interactions : [],
  )
  try {
    const result = await window.cclinkStudio.codexHostWorkspace.interrupt(input)
    if (!result.success) throw new Error(result.error.message)
    if (message)
      state.updateOutbox(id, (b) =>
        b.replacement && b.items[0]?.id === message.id
          ? { ...b, replacement: { ...b.replacement, accepted: true } }
          : b,
      )
    await state.loadSession(id)
  } catch (error) {
    undo()
    if (message)
      state.updateOutbox(id, (b) =>
        b.items[0]?.id === message.id ? { ...b, pauseReason: '停止未确认，新消息保留在队列' } : b,
      )
    throw error
  }
}

/** Call before answering; the returned function takes it back when the answer did not go through. */
export function settleHere(
  sessionId: string,
  requests: { epoch?: string; requestId: CodexHostRequestId }[],
): () => void {
  const keys = requests.map((item) => requestKey(sessionId, item.epoch, item.requestId))
  for (const key of keys) settledHere.add(key)
  return () => keys.forEach((key) => settledHere.delete(key))
}

const ACTIVITY_LIMIT = 50
let activityReads = 0
const activityLanded = new Map<string, number>()
const activityRunning = new Set<string>()
const activityPasses = new Map<string, object>()

function visibleHostText(view: CodexHostSessionView, text: string) {
  const ref = [...workspaceRefs.values()].find((ref) => belongsToRef(view.session, ref))
  return ref ? editableRemoteText(text, remoteScopes(ref).get(view.session.id)) : text
}

function activityOf(
  view: CodexHostSessionView,
  previous?: CodexHostSessionActivity,
): CodexHostSessionActivity {
  const last = view.turns.at(-1)
  const managed = managesCodexHostApproval(view)
  const message = view.turns
    .flatMap((turn) => turn.items)
    .filter((item) => item.kind === 'user' || item.kind === 'assistant')
    .filter((item) => item.text.trim())
    .at(-1)
  return {
    epoch: view.epoch,
    turnId: view.activeTurnId ?? last?.id,
    // A new turn can be active before it appears in the history snapshot.
    state:
      (view.activeTurnId && view.activeTurnId !== last?.id) ||
      (managed && last?.state === 'waiting-approval')
        ? 'running'
        : last?.state,
    interruptReason: last?.interruptReason,
    waiting: view.interactions.some((item) => !managed || item.questions !== undefined),
    preview: messageSummary(
      message?.kind === 'user' ? visibleHostText(view, message.text) : (message?.text ?? ''),
    )
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 72),
    // A recent read can miss the user's turn. Never move the row back because of that.
    lastUserAt: view.turns.reduce(
      (latest, turn) =>
        turn.startedAt && turn.items.some((item) => item.kind === 'user')
          ? Math.max(latest ?? 0, turn.startedAt)
          : latest,
      previous?.lastUserAt,
    ),
    removed: view.removed,
  }
}

/** Same three labels as local sessions; nothing is claimed while the computer is unreachable. */
export function codexHostActivityBadge(
  activity: CodexHostSessionActivity | undefined,
  seenTurn: string | undefined,
  link: CodexHostLinkState,
): '待确认' | '运行中' | '新完成' | null {
  if (!activity || activity.removed) return null
  // A read-only recheck keeps the event stream, so the running and waiting badges stay valid.
  if (hasCodexHostStream(link)) {
    if (
      activity.waiting ||
      activity.state === 'waiting-approval' ||
      activity.state === 'waiting-question'
    )
      return '待确认'
    if (isRunning(activity.state)) return '运行中'
  }
  return activity.state === 'completed' && activity.turnId !== seenTurn ? '新完成' : null
}

/** What the badges cannot say: a run cut off by the connection, or one that ended badly. */
export function codexHostActivityIssue(
  activity: CodexHostSessionActivity | undefined,
  link: CodexHostLinkState,
): SessionIssue | undefined {
  if (!activity) return undefined
  if (activity.removed) return { kind: 'error', label: '远端已删除' }
  if (activity.waiting || isRunning(activity.state))
    return hasCodexHostStream(link)
      ? undefined
      : {
          kind: 'disconnected',
          label: '已断线',
          detail:
            (activity.waiting || activity.state?.startsWith('waiting-')
              ? '断线前在等你确认'
              : '断线前正在运行') + '，重连后更新结果',
        }
  if (activity.state === 'failed') return { kind: 'error', label: '执行失败' }
  if (activity.state === 'unknown')
    return { kind: 'error', label: '结果未知', detail: '本轮已结束，但无法确认结果' }
  if (activity.state === 'interrupted' && activity.interruptReason === 'host-restart')
    return { kind: 'error', label: '已中断', detail: 'CodexHost 重启，本轮已中断' }
  return undefined
}

function persistSeenTurn(sessionId: string, seenTurnId: string): void {
  const update = window.cclinkStudio?.codexHostWorkspace?.updateSession
  if (!update) return
  void Promise.resolve(update({ sessionId, seenTurnId })).catch(() => undefined)
}

function hydrateSeenTurns(
  current: Record<string, string>,
  sessions: readonly CodexHostSessionSummary[],
): Record<string, string> {
  let next: Record<string, string> | null = null
  for (const session of sessions) {
    if (session.seenTurnId !== undefined && current[session.id] === undefined) {
      next ??= { ...current }
      next[session.id] = session.seenTurnId
    }
  }
  return next ?? current
}

/** Reads overlap: a reply older than the one already shown is dropped. */
function landActivity(
  state: CodexHostSessionState,
  ticket: number,
  view: CodexHostSessionView,
): { patch: Partial<CodexHostSessionState>; persistSeen?: string } {
  const id = view.session.id
  if ((activityLanded.get(id) ?? 0) > ticket) return { patch: {} }
  activityLanded.set(id, ticket)
  const activity = activityOf(view, state.activities[id])
  const existingSeen = state.seenTurns[id] ?? view.session.seenTurnId
  if (existingSeen !== undefined) {
    return {
      patch: {
        activities: { ...state.activities, [id]: activity },
        ...(state.seenTurns[id] === undefined
          ? { seenTurns: { ...state.seenTurns, [id]: existingSeen } }
          : {}),
      },
    }
  }
  const localTurn =
    Boolean(activity.turnId) &&
    Boolean(state.localSends[id]?.some((entry) => entry.turnId === activity.turnId))
  let nextSeen: string | undefined
  if (!activity.removed) {
    // Pre-existing terminal history on first read becomes the baseline; active, locally sent,
    // empty, or already-tracked sessions record '' so subsequent completions survive restarts.
    const preExisting =
      !state.activities[id] && Boolean(activity.turnId) && !isRunning(activity.state) && !localTurn
    nextSeen = preExisting ? activity.turnId! : ''
  }
  return {
    patch: {
      activities: { ...state.activities, [id]: activity },
      ...(nextSeen !== undefined ? { seenTurns: { ...state.seenTurns, [id]: nextSeen } } : {}),
    },
    ...(nextSeen !== undefined ? { persistSeen: nextSeen } : {}),
  }
}

function mapSessions(
  state: CodexHostSessionState,
  change: (sessions: CodexHostSessionSummary[]) => CodexHostSessionSummary[],
) {
  return Object.fromEntries(
    Object.entries(state.workspaces).map(([key, entry]) => [
      key,
      entry.data
        ? { ...entry, data: { ...entry.data, sessions: change(entry.data.sessions) } }
        : entry,
    ]),
  )
}

// An archive may be visible for only one list refresh before it drops off page one.
function projectListQueues(
  state: CodexHostSessionState,
  ref: RemoteWorkspaceRef,
  data: CodexHostWorkspaceSessions,
) {
  let outboxes = pauseUnavailableQueues(state, data.sessions)
  if (!data.chatEnabled) {
    for (const [id, box] of Object.entries(outboxes)) {
      if ((!box.pauseReason || box.replacement) && codexHostTabSession(state, ref, id))
        outboxes = withOutbox(outboxes, id, { ...box, pauseReason: '对话授权已关闭，请开启后继续' })
    }
  }
  return outboxes
}

function pauseUnavailableQueues(
  state: CodexHostSessionState,
  sessions: CodexHostSessionSummary[],
  removed = false,
) {
  let outboxes = state.outboxes
  for (const { id, archivedAt } of sessions) {
    const box = outboxes[id]
    if ((removed || archivedAt) && box?.items.length && (!box.pauseReason || box.replacement))
      outboxes = withOutbox(outboxes, id, {
        ...box,
        pauseReason: removed ? '远端会话已删除，队列已暂停' : '会话已归档，队列已暂停',
      })
  }
  return outboxes
}

/** A session left the current list: show the next one there, or a blank draft. */
function leaveSession(sessionId: string): void {
  const { workspaces, select } = useCodexHostSessionStore.getState()
  for (const [key, entry] of Object.entries(workspaces)) {
    const ref = workspaceRefs.get(key)
    if (entry.selectedSessionId !== sessionId || !ref) continue
    const ordinary = ordinaryRemoteFilter(ref)
    select(
      ref,
      entry.data?.sessions.find(
        (item) => item.id !== sessionId && !item.archivedAt && ordinary(item.id),
      )?.id ?? null,
      false,
      'fallback',
    )
  }
}

export const useCodexHostSessionStore = create<CodexHostSessionState>((set, get) => ({
  handoffs: {},
  pendingHarnesses: {},
  drafts: {},
  draftMachines: {},
  terminalMounts: {},
  updateTerminalMounts(key, change) {
    set((state) => {
      const changed = change(state.terminalMounts[key] ?? [])
      const draft = state.drafts[key] ?? EMPTY_DRAFT
      const workspace =
        codexHostSessionWorkspaceKey(state, key, key) ??
        workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef)
      const { input, mountedResources: items } = migrateSelections(draft.text, changed, workspace)
      return {
        ...((changed.some(isSelection) && input !== draft.text) ||
        (draft.missingTerminal && terminalMountKeys(items).length)
          ? {
              ...rememberMachine(state, key),
              drafts: {
                ...state.drafts,
                [key]: {
                  ...draft,
                  text: input,
                  missingTerminal: terminalMountKeys(items).length
                    ? undefined
                    : draft.missingTerminal,
                },
              },
            }
          : {}),
        terminalMounts: items.length
          ? { ...state.terminalMounts, [key]: items }
          : omit(state.terminalMounts, key),
      }
    })
  },
  moveTerminalMounts(from, to, submitted) {
    const bound = (get().terminalMounts[from] ?? []).filter((item) =>
      submitted.includes(referenceKey(item) ?? ''),
    )
    if (!bound.length) return
    get().updateTerminalMounts(from, (items) => items.filter((item) => !bound.includes(item)))
    get().updateTerminalMounts(to, (items) => [...items, ...bound])
  },
  draftHarness: {},
  restoring: {},
  awaitingRead: {},
  async readAfterSend(id) {
    set((state) => ({ awaitingRead: { ...state.awaitingRead, [id]: true } }))
    await get().loadSession(id, true)
  },
  localOffline: {},
  held: {},
  hold(id, message) {
    const prior = get().held[id]
    if (prior && (prior.messageId !== message.messageId || prior.submitted || !message.submitted))
      return
    set((state) => ({ ...rememberMachine(state, id), held: { ...state.held, [id]: message } }))
    if (get().outboxes[id])
      get().updateOutbox(id, (b) => ({
        ...b,
        pauseReason:
          afterDeliveryReview(b.pauseReason, INTERRUPTED_DELIVERY, true) ?? DELIVERY_REVIEW,
      }))
  },
  async resolveHeld(id, message, retry) {
    if (get().held[id] !== message) return
    if (retry && message.submitted && !message.queueId && get().drafts[id])
      throw new Error('请先移走当前草稿，原消息仍保留')
    if (message.messageId) {
      const result = await window.cclinkStudio.codexHostWorkspace.resolveDelivery({
        sessionId: id,
        messageId: message.messageId,
      })
      if (!result.success) {
        await get().loadSession(id, true)
        if (get().held[id] === message) throw new Error(result.error.message)
        return
      }
    }
    if (get().held[id] !== message) return
    if (message.messageId) {
      // A response already in transit can still say 'unknown' after manual resolution.
      const started = readsStarted.get(id) ?? 0
      if (started > (readsLanded.get(id) ?? 0)) {
        readsLanded.set(id, started + 1)
        const machine = get().views[id]?.session.machineId
        if (get().restoring[id] || (machine && get().links[machine] === 'online'))
          void get().loadSession(id, true)
      }
    }
    if (retry && !message.queueId && message.submitted) {
      if (get().drafts[id]) {
        set((state) => ({ held: { ...state.held, [id]: { ...message, messageId: '' } } }))
        throw new Error('请先移走当前草稿，原消息仍保留')
      }
      get().updateDraft(id, () => message.submitted!)
    }
    finishHeld(id, message, !retry)
  },
  pendingActions: {},
  beginAction(key, kind = 'submit', questionKey) {
    if (get().pendingActions[key]) return
    const token = { kind, questionKey }
    set((state) => ({ pendingActions: { ...state.pendingActions, [key]: token } }))
    return () =>
      set((state) =>
        state.pendingActions[key] === token
          ? { pendingActions: omit(state.pendingActions, key) }
          : state,
      )
  },
  steering: {},
  updateDraft(key, change, machineId) {
    set((state) => {
      const next = change(state.drafts[key] ?? EMPTY_DRAFT)
      const draft =
        next.images.length && next.missingImages ? { ...next, missingImages: undefined } : next
      return {
        ...rememberMachine(state, key, machineId),
        drafts:
          draft.text || draft.images.length || attachmentWarning(draft)
            ? { ...state.drafts, [key]: draft }
            : omit(state.drafts, key),
      }
    })
  },
  activities: {},
  seenTurns: {},
  markSeen(sessionId, viewedTurn) {
    const { turnId, state: turnState } = get().activities[sessionId] ?? {}
    // A turn still running is not seen yet: it may finish after the user moved on.
    if (
      turnId &&
      turnId === viewedTurn &&
      turnState === 'completed' &&
      get().seenTurns[sessionId] !== turnId
    ) {
      set((state) => ({ seenTurns: { ...state.seenTurns, [sessionId]: turnId } }))
      persistSeenTurn(sessionId, turnId)
    }
  },
  async refreshActivity(sessionId) {
    // The read under way may predate this change: look once more afterwards.
    if (activityRunning.has(sessionId)) return scheduleSessionRefresh(sessionId)
    activityRunning.add(sessionId)
    const ticket = ++activityReads
    try {
      const result = await window.cclinkStudio.codexHostWorkspace.readSession({
        sessionId,
        recent: true,
      })
      if (result.success && result.value.session.id === sessionId) {
        let persistSeen: string | undefined
        set((state) => {
          const landed = landActivity(state, ticket, result.value)
          persistSeen = landed.persistSeen
          return landed.patch
        })
        if (persistSeen !== undefined) persistSeenTurn(sessionId, persistSeen)
      }
    } finally {
      activityRunning.delete(sessionId)
    }
  },
  async refreshActivities(ref, force = false, skipSelected = false) {
    const key = workspaceRefKey(ref)!
    const link = get().links[ref.endpointId]
    if (link && link !== 'online') return
    const sessions = get().workspaces[key]?.data?.sessions ?? []
    const pass = {}
    activityPasses.set(key, pass)
    // One at a time: a long list must not flood that computer.
    for (const { id } of sessions.filter((item) => !item.archivedAt).slice(0, ACTIVITY_LIMIT)) {
      // A newer list is being read instead, or the computer is gone.
      if (activityPasses.get(key) !== pass) return
      if (skipSelected && get().workspaces[key]?.selectedSessionId === id) continue
      if (force === true || (force && force.has(id)) || !get().activities[id])
        await get().refreshActivity(id)
    }
  },
  async updateSession(input) {
    const { title, ...changes } = input
    const result = await window.cclinkStudio.codexHostWorkspace.updateSession(
      title === '' && input.annotation !== undefined ? changes : input,
    )
    if (!result.success) throw new Error(result.error.message)
    set((state) => ({
      workspaces: mapSessions(state, (sessions) =>
        sessions.map((item) => (item.id === input.sessionId ? result.value : item)),
      ),
    }))
    if (
      input.archived &&
      get().outboxes[input.sessionId] &&
      !get().outboxes[input.sessionId].pauseReason
    )
      get().updateOutbox(input.sessionId, (b) => ({ ...b, pauseReason: '会话已归档，队列已暂停' }))
    if (input.archived) {
      clearPendingHostHarness(input.sessionId)
      leaveSession(input.sessionId)
    }
  },
  async removeSession(sessionId) {
    const result = await window.cclinkStudio.codexHostWorkspace.removeSession({ sessionId })
    if (!result.success) throw new Error(result.error.message)
    leaveSession(sessionId)
    get().updateOutbox(sessionId, () => ({ items: [] }))
    get().forgetView(sessionId)
    set((state) => ({
      activities: {
        ...state.activities,
        [sessionId]: { removed: true, waiting: false, preview: '' },
      },
      workspaces: mapSessions(state, (sessions) =>
        sessions.filter((item) => item.id !== sessionId),
      ),
    }))
  },
  outboxes: {},
  changeQueuedMessage(id, messageId, action) {
    const state = get()
    const box = state.outboxes[id]
    if (!box || state.held[id]?.queueId === messageId) return false
    if (action === 'edit' && attachmentWarning(state.drafts[id])) return false
    const change = changeWaiting(box, messageId, action, state.drafts[id] ?? EMPTY_DRAFT)
    if (!change) return false
    set({
      outboxes: withOutbox(state.outboxes, id, {
        ...box,
        editingDraft: action === 'edit' || (box.editingDraft && Boolean(state.drafts[id])),
        items: change.items,
        pauseReason: change.pauseReason,
      }),
      ...(action === 'edit'
        ? {
            drafts: {
              ...state.drafts,
              [id]: {
                text: change.item.content,
                images: change.item.pendingImages,
                missingImages: change.item.missingImages,
                missingTerminal: change.item.missingTerminal,
              },
            },
          }
        : {}),
    })
    return true
  },
  updateOutbox(id, change) {
    set((state) => ({
      ...rememberMachine(state, id),
      outboxes: withOutbox(state.outboxes, id, change(state.outboxes[id] ?? { items: [] })),
    }))
  },
  async advance(id, resumeIfCurrent, selectedId, readStartedAt) {
    if (
      get().handoffs[id] ||
      get().pendingHarnesses[id] ||
      get().pendingActions[id]?.kind === 'model'
    )
      return
    const resume = Boolean(resumeIfCurrent)
    if (resumeIfCurrent && !resumeIfCurrent()) return
    const state = get()
    const box = state.outboxes[id]
    if (
      state.held[id] ||
      state.restoring[id] ||
      !box?.items.length ||
      (resume && state.pendingActions[id]?.kind === 'stop')
    )
      return
    if (
      selectedId &&
      (!resume ||
        box.replacement ||
        state.pendingActions[id] ||
        box.items.some((item) => item.afterCancellation))
    )
      return
    if (box.dispatchId || state.steering[id]?.status === 'pending' || state.awaitingRead[id]) return
    const view = state.views[id]
    const pause = (pauseReason: string) =>
      state.updateOutbox(id, (b) => ({
        ...b,
        pauseReason: b.replacement ? pauseReason : (b.pauseReason ?? pauseReason),
      }))
    if (box.pauseReason && !resume && !box.replacement) return
    const activeRef = useWorkspaceStore.getState().activeWorkspaceRef
    if (
      activeRef.kind !== 'remote' ||
      activeRef.transport !== 'codexhost' ||
      (view && !belongsToRef(view.session, activeRef))
    ) {
      if (box.replacement) pause('工作空间已切换，新消息已保留')
      return
    }
    if (remoteDispatchGuard(workspaceRefKey(activeRef)!, id)?.() === false) return
    const workspace = codexHostWorkspaceEntry(state, activeRef)?.data
    const link = state.links[activeRef.endpointId]
    const gate = queueGate({
      review:
        workspace?.chatEnabled === false
          ? '对话授权已关闭，请开启后继续'
          : view &&
              (view.removed ||
                view.session.archivedAt ||
                (workspace && !codexHostTabSession(state, activeRef, id)))
            ? '远端会话已删除或归档，请核对后继续'
            : undefined,
      offline: !hasCodexHostStream(link),
      readFailed: !!state.viewErrors[id],
      checking: link !== 'online' || !workspace || !view || !!(view.link && view.link !== 'online'),
    })
    if (gate.pauseReason) return pause(gate.pauseReason)
    if (gate.waitReason || !view || !workspace) {
      if (!resume && link === 'online' && !readRetries.has(id)) scheduleReadRetry(id)
      return
    }
    const last = view.turns.at(-1)
    const running = view.activeTurnId ?? view.turns.findLast((t) => isRunning(t.state))?.id
    const turnId = running ?? last?.id
    let items = box.items
    const replacement = box.replacement
    if (replacement) {
      const blocked = stopGuard(
        items[0]!,
        workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef) !==
          replacement.workspaceKey,
      )
      if (blocked) return pause(blocked)
      if (
        box.epoch !== view.epoch ||
        box.turnId !== turnId ||
        state.workspaces[replacement.workspaceKey]?.selectedSessionId !== id
      )
        return pause('原任务已切换，新消息保留在队列')
      if (!replacement.accepted || running) return
      items = queueAfterStop(
        items,
        turnId!,
        last?.state === 'interrupted' && last.interruptReason === 'stopped',
      )
      if (items[0]?.afterCancellation?.phase !== 'ready')
        return pause('原任务停止未确认，消息已保留')
    }
    if (
      selectedId &&
      (running || box.epoch !== view.epoch || (box.previousTurn && box.previousTurn === turnId))
    )
      return
    const item = selectedId
      ? items.find((entry) => entry.id === selectedId)
      : dispatchableHead(items, { paused: box.pauseReason, resume, sending: !!running })
    if (!item && !running) return
    const blocked = queueBlock(items, item ?? items[0])
    if (blocked) {
      state.updateOutbox(id, (b) => ({ ...b, pauseReason: blocked }))
      return
    }
    if (!resume && !replacement) {
      const tracked = view.turns.findIndex((turn) => turn.id === box.turnId)
      const sameRun = running && running === box.turnId
      // A current active ID is enough to wait, never enough to dispatch.
      if (
        sameRun &&
        box.epoch === view.epoch &&
        last?.state !== 'stopping' &&
        (tracked < 0 || isRunning(view.turns[tracked].state))
      )
        return
      if (tracked < 0) {
        if (box.previousTurn && box.previousTurn === turnId) return
        return pause('远端会话已变化，请核对后继续')
      }
      const turns = view.turns.slice(tracked)
      if (
        turns[0].state !== 'completed' ||
        turns.some((t) => t.id !== running && t.state !== 'completed')
      )
        return pause('上一轮未正常完成，请检查后继续')
      if (running && running !== last?.id && view.turns.some((t) => t.id === running))
        return pause('远端会话已变化，请核对后继续')
      // An immediate re-read may still show the completion that preceded BUSY.
      // A later read can prove the same turn is free once its interactions clear.
      if (
        !running &&
        (view.interactions.length ||
          (box.busy &&
            turnId === box.turnId &&
            (readStartedAt === undefined || readStartedAt < box.busy.retryAt)))
      ) {
        scheduleReadRetry(id)
        return
      }
    }
    if (running) {
      if (last?.state === 'stopping') return pause('正在停止，队列已暂停')
      if (resume || box.turnId !== turnId)
        state.updateOutbox(id, (b) => ({
          ...b,
          turnId,
          busy: undefined,
          epoch: view.epoch,
          previousTurn: undefined,
          items: resume ? pauseReplacements(b.items, false) : b.items,
          pauseReason: undefined,
        }))
      return
    }
    if (!item) return
    if (!resume && !replacement && last?.state !== 'completed')
      return pause('上一轮未正常完成，请检查后继续')
    state.updateOutbox(id, (b) => ({
      ...b,
      items: pauseReplacements(items, false),
      replacement: undefined,
      dispatchId: item.id,
      busy: undefined,
      turnId,
      epoch: view.epoch,
      pauseReason: selectedId ? b.pauseReason : replacement ? STOP_PAUSE : undefined,
    }))
    const preview = { ...submissionPreview(item), text: clipCodexHostText(item.content) }
    // The queue already displays the row until the receipt arrives.
    const marker = { id: item.id, text: preview.text }
    set(({ localSends }) => ({
      localSends: { ...localSends, [id]: [...(localSends[id] ?? []), marker] },
    }))
    let acceptedTurn: string
    try {
      const result = await sendToCodexHostSession(
        id,
        item.wireContent ?? item.content,
        item.pendingImages,
        resumeIfCurrent &&
          (() => {
            const latest = get()
            const current = latest.outboxes[id]
            return (
              resumeIfCurrent() &&
              current?.dispatchId === item.id &&
              (selectedId ? current.pauseReason === box.pauseReason : !current.pauseReason) &&
              latest.views[id]?.epoch === view.epoch &&
              latest.links[view.session.machineId] === 'online'
            )
          }),
        replacement ? { turnId: turnId!, epoch: view.epoch! } : undefined,
        item.terminalMounts,
      )
      if (!result.success) {
        if (get().outboxes[id]?.dispatchId !== item.id) return removeLocalSend(id, marker)
        if (result.error.pendingMessageId) {
          state.hold(id, {
            messageId: result.error.pendingMessageId,
            queueId: item.id,
            submitted: { text: item.content, images: item.pendingImages },
          })
          void state.loadSession(id, true)
          state.updateOutbox(id, (b) =>
            b.dispatchId === item.id ? { ...b, dispatchId: undefined } : b,
          )
          removeLocalSend(id, marker)
          return
        }
        // requireFree rejects before turn/start. No other failure is an automatic retry.
        if (result.error.code === 'BUSY' && !selectedId && !replacement) {
          removeLocalSend(id, marker)
          state.updateOutbox(id, (b) => ({
            ...b,
            dispatchId: undefined,
            busy: busyBackoff(box.busy),
            pauseReason: afterDeliveryReview(b.pauseReason, INTERRUPTED_DELIVERY, true),
          }))
          if (box.busy) scheduleReadRetry(id)
          else if (get().links[view.session.machineId] === 'online')
            await state.loadSession(id, true)
          return
        }
        throw new Error(result.error.message)
      }
      acceptedTurn = result.value.turnId
    } catch (error) {
      removeLocalSend(id, marker)
      if (error instanceof HostReceiptMissing && get().outboxes[id]?.dispatchId === item.id)
        state.hold(id, {
          messageId: '',
          queueId: item.id,
          submitted: { text: item.content, images: item.pendingImages },
        })
      const pauseReason = sendFailureReason(error)
      state.updateOutbox(id, (b) =>
        b.dispatchId === item.id
          ? {
              ...b,
              dispatchId: undefined,
              pauseReason:
                pauseReason === SAVE_PAUSE ? pauseReason : (b.pauseReason ?? pauseReason),
            }
          : b,
      )
      return
    }
    const latest = get()
    const boxAtReceipt = latest.outboxes[id]
    if (boxAtReceipt?.dispatchId !== item.id) return removeLocalSend(id, marker)
    set({
      localSends: acceptedSends(latest, id, id, preview, acceptedTurn),
      outboxes: withOutbox(latest.outboxes, id, {
        ...boxAtReceipt,
        pauseReason: afterDeliveryReview(boxAtReceipt.pauseReason, INTERRUPTED_DELIVERY, true),
        items: boxAtReceipt.items.filter((entry) => entry.id !== item.id),
        dispatchId: undefined,
        // A stale read may still show previousTurn. Only the turn just accepted
        // by this Host can authorize automatic dispatch of the following row.
        turnId: acceptedTurn,
        previousTurn: turnId,
        epoch: view.epoch,
      }),
    })
    const suggestionWorkspaceKey = codexHostSessionWorkspaceKey(latest, id)
    if (suggestionWorkspaceKey) {
      registerPromptSuggestionTurn({
        workspaceKey: suggestionWorkspaceKey,
        conversationId: id,
        runId: acceptedTurn,
        runtime: 'codexhost',
      })
    }
    await get().readAfterSend(id)
  },
  workspaces: {},
  syncNotices: {},
  acknowledgeQuestion(sessionId, key, kind) {
    set((state) => {
      const notice = state.syncNotices[sessionId] ?? { messageIds: [] }
      if (
        !state.views[sessionId]?.interactions.some(
          (i) => i.questions && hostInteractionKey(sessionId, i) === key,
        )
      )
        return state
      return {
        syncNotices: {
          ...state.syncNotices,
          [sessionId]: {
            ...notice,
            questionReceipts: { ...notice.questionReceipts, [key]: kind },
          },
        },
      }
    })
  },
  views: {},
  viewErrors: {},
  interruptedAt: {},
  links: {},
  fileRevisions: {},
  deferBackground: {},
  retries: {},
  async loadWorkspace(ref, listOnly = false) {
    const key = workspaceRefKey(ref)!
    workspaceRefs.set(key, ref)
    const current = listTicket(key)
    const hadList = !!codexHostWorkspaceEntry(get(), ref)?.data
    if (!hadList) firstLoads.set(key, listOnly)
    const result = await window.cclinkStudio.codexHostWorkspace
      .listSessions(listInput(ref))
      .catch(() => ({
        success: false as const,
        error: { message: '远端会话列表刷新失败，请重新刷新' },
      }))
    if (current() && result.success) firstLoads.delete(key)
    if (!current() || (result.success && result.value.sessions.some((s) => !belongsToRef(s, ref))))
      return
    set((state) => {
      const previous = codexHostWorkspaceEntry(state, ref)
      const ordinary = !previous && result.success ? ordinaryRemoteFilter(ref) : undefined
      const entry: WorkspaceEntry = result.success
        ? {
            data: result.value,
            selectedSessionId:
              previous?.selectedSessionId !== undefined
                ? previous.selectedSessionId
                : // Another client's session is opened by the user, not by default.
                  (result.value.sessions.find(
                    (item) =>
                      !item.archivedAt && item.origin === 'studio' && (ordinary?.(item.id) ?? true),
                  )?.id ?? null),
          }
        : {
            ...previous,
            error: result.error.message,
            selectedSessionId: previous?.selectedSessionId ?? null,
          }
      return {
        workspaces: { ...state.workspaces, [key]: entry },
        ...(result.success
          ? {
              seenTurns: hydrateSeenTurns(state.seenTurns, result.value.sessions),
              outboxes: projectListQueues(state, ref, result.value),
            }
          : {}),
        // Change notifications own the link state; this answer may be older than the last one,
        // so it only fills in a machine no notification has reported yet.
        links:
          result.success && state.links[ref.endpointId] === undefined
            ? { ...state.links, [ref.endpointId]: result.value.link }
            : state.links,
      }
    })
    const selected = get().workspaces[key]?.selectedSessionId
    const loadSelected = Boolean(
      !listOnly && selected && hasCodexHostStream(get().links[ref.endpointId]),
    )
    if (!result.success && !hadList) {
      const waiting = Object.keys(get().outboxes).find(
        (id) => needsQueueRead(get().outboxes[id]) && codexHostTabSession(get(), ref, id),
      )
      if (waiting) scheduleReadRetry(waiting)
    }
    if (result.success) {
      void get().refreshActivities(ref, false, loadSelected)
      if (!hadList && get().links[ref.endpointId] === 'online')
        for (const [id, box] of Object.entries(get().outboxes)) {
          if (loadSelected && id === selected) continue
          if (needsQueueRead(box) && codexHostTabSession(get(), ref, id))
            void get().loadSession(id, true)
        }
    }
    if ((result.success || hadList) && loadSelected && selected)
      await get().loadSession(selected, !!get().views[selected])
  },
  async loadMore(ref) {
    const key = workspaceRefKey(ref)!
    const current = listTicket(key)
    const result = await window.cclinkStudio.codexHostWorkspace.listSessions({
      ...listInput(ref),
      more: true,
    })
    if (!current() || (result.success && result.value.sessions.some((s) => !belongsToRef(s, ref))))
      return
    if (!result.success) throw new Error(result.error.message)
    setWorkspaceData(ref, result.value)
    await get().refreshActivities(ref)
  },
  select(ref, sessionId, afterSend = false, source) {
    const known = sessionId ? get().views[sessionId]?.session : undefined
    if (known && !belongsToRef(known, ref)) return
    if (!source) leaveRemoteBinding('codexhost', ref, sessionId)
    const before = get().workspaces[workspaceRefKey(ref)!]?.selectedSessionId
    if (before && before !== sessionId && (sessionId || !needsQueueRead(get().outboxes[before])))
      clearReadRetry(before)
    if (before && before !== sessionId && get().outboxes[before]?.replacement)
      get().updateOutbox(before, (b) => ({ ...b, pauseReason: '会话已切换，新消息已保留' }))
    const key = workspaceRefKey(ref)!
    set((state) => ({
      workspaces: {
        ...state.workspaces,
        [key]: { ...state.workspaces[key], selectedSessionId: sessionId },
      },
    }))
    if (sessionId) {
      clearPendingRefresh(sessionId, true)
      if (afterSend) void get().readAfterSend(sessionId)
      else if (source !== 'verified')
        void trackConversationEntry(key, sessionId, get().loadSession(sessionId))
    }
  },
  localSends: {},
  trackLocalSend(sessionId, text) {
    return watchLocalSend(sessionId, { id: crypto.randomUUID(), text: clipCodexHostText(text) })
  },
  submitDraft(key, draft, imageScope, wireContent) {
    if (attachmentWarning(draft)) throw Error(attachmentWarning(draft))
    const owner = get().pendingActions[key]
    const mounted = get().terminalMounts[key]
    const { item: message, preview } = submitConversationDraft({
      ...draft,
      text: hostDraftText(draft, mounted),
    })
    const terminalMounts = terminalReferenceKeys(mounted)
    const item: TerminalQueueMessage = {
      ...message,
      ...(wireContent && wireContent !== message.content && { wireContent }),
      ...withTerminals(terminalMounts),
    }
    const entry = {
      ...preview,
      text: clipCodexHostText(preview.text),
      original: {
        text: draft.text,
        missingImages: !!draft.images.length,
        missingTerminal: !!terminalMounts.length,
      },
    }
    set((state) => ({
      ...rememberMachine(state, key),
      drafts: omit(state.drafts, key),
      localSends: { ...state.localSends, [key]: [...(state.localSends[key] ?? []), entry] },
    }))
    let settled = false
    const cancel = () => {
      settled = true
      removeLocalSend(key, entry)
    }
    return {
      terminalMounts,
      cancel,
      accept(sessionId, turnId, workspaceKey) {
        if (settled || get().pendingActions[key] !== owner) return
        settled = true
        set((state) => ({ localSends: acceptedSends(state, key, sessionId, entry, turnId) }))
        const resolvedKey = workspaceKey ?? codexHostSessionWorkspaceKey(get(), sessionId, key)
        if (resolvedKey) {
          registerPromptSuggestionTurn({
            workspaceKey: resolvedKey,
            conversationId: sessionId,
            runId: turnId,
            runtime: 'codexhost',
          })
        }
      },
      restore(target = key) {
        if (settled) return
        cancel()
        if (get().pendingActions[key] !== owner) return
        const recovery = recoverConversationDraft(
          item,
          get().drafts[target],
          get().outboxes[target]?.items,
          { imageScope },
        )
        if (recovery.draft) {
          get().updateDraft(target, () => draft)
        } else if (target.startsWith('new:')) {
          get().hold(target, { messageId: '', submitted: draft, unsent: true })
        } else {
          // Keep subsequent typing intact. Recovery must never dispatch automatically.
          get().updateOutbox(target, (box) => ({
            ...box,
            items: recovery.items,
            pauseReason: '发送失败，原消息已保留，请核对后继续',
          }))
        }
      },
    }
  },
  forgetView(sessionId) {
    for (const scope of Object.keys(useImageImportJobs.getState().jobs))
      if (scope.startsWith('codexhost:') && scope.endsWith(':' + sessionId))
        cancelImageImport(scope)
    for (const entry of get().localSends[sessionId] ?? []) clearTimeout(entry.timer)
    for (const mount of terminalMountKeys(get().terminalMounts[sessionId]))
      void window.cclinkStudio.terminal.access({ action: 'revoke', mount }).catch(() => undefined)
    clearReadRetry(sessionId)
    clearPendingRefresh(sessionId, true)
    const ticket = (readsStarted.get(sessionId) ?? 0) + 1
    readsStarted.set(sessionId, ticket)
    readsLanded.set(sessionId, ticket)
    set((state) => ({
      localSends: omit(state.localSends, sessionId),
      held: omit(state.held, sessionId),
      awaitingRead: omit(state.awaitingRead, sessionId),
      restoring: omit(state.restoring, sessionId),
      steering: omit(state.steering, sessionId),
      drafts: omit(state.drafts, sessionId),
      draftMachines: omit(state.draftMachines, sessionId),
      terminalMounts: omit(state.terminalMounts, sessionId),
      handoffs: Object.fromEntries(
        Object.entries(state.handoffs).filter(
          ([owner, job]) => owner !== sessionId && job.input.sessionId !== sessionId,
        ),
      ),
      pendingHarnesses: omit(state.pendingHarnesses, sessionId),
      pendingActions: omit(state.pendingActions, sessionId),
      outboxes: omit(state.outboxes, sessionId),
      views: omit(state.views, sessionId),
      viewErrors: omit(state.viewErrors, sessionId),
      syncNotices: omit(state.syncNotices, sessionId),
      activities: omit(state.activities, sessionId),
      seenTurns: omit(state.seenTurns, sessionId),
    }))
  },
  async loadSession(sessionId, recent = false, verifyTurn = false) {
    const readStartedAt = Date.now()
    const owner = getWorkspaceStateOwnerKey()
    clearReadRetry(sessionId, false)
    // Reads overlap (notifications, sends, approvals). A reply older than the one on screen is
    // dropped, or it could bring back an approval that was already answered. Newer replies always
    // land, so a steady stream of reads cannot starve the view.
    const ticket = (readsStarted.get(sessionId) ?? 0) + 1
    readsStarted.set(sessionId, ticket)
    const activityTicket = ++activityReads
    const read = (tail: boolean) =>
      window.cclinkStudio.codexHostWorkspace
        .readSession({ sessionId, ...(tail ? { recent: true } : {}) })
        .catch(() => ({
          success: false as const,
          error: { code: 'FAILED', message: '远端消息刷新失败，请重新刷新会话' },
        }))
    let result = await read(recent)
    // A simultaneous observation can retire the active turn and invalidate this read.
    // Re-read once, only while still current. Never repeat a write.
    if (
      !result.success &&
      result.error.code === 'STALE' &&
      readsStarted.get(sessionId) === ticket &&
      (readsLanded.get(sessionId) ?? 0) < ticket
    )
      result = await read(recent)
    // Verify against the actual response, before merging cached history for display.
    // The first snapshot after acceptance often still ends on the preceding turn.
    const box = get().outboxes[sessionId]
    const missingTurn = (snapshot: CodexHostSessionView) =>
      box?.turnId &&
      snapshot.session.id === sessionId &&
      snapshot.delivery?.state !== 'unknown' &&
      !snapshot.removed &&
      !snapshot.session.archivedAt &&
      snapshot.activeTurnId !== box.turnId &&
      !snapshot.turns.some((t) => t.id === box.turnId)
    if (
      result.success &&
      needsQueueRead(box) &&
      missingTurn(result.value) &&
      !verifyTurn &&
      (!box.previousTurn || box.previousTurn !== result.value.turns.at(-1)?.id) &&
      readsStarted.get(sessionId) === ticket &&
      (readsLanded.get(sessionId) ?? 0) < ticket
    )
      result = await read(false)
    if ((readsLanded.get(sessionId) ?? 0) > ticket) {
      // A slow full-history read may finish after a newer recent-only streaming refresh landed.
      // Keep the fresher tail/interactions intact and only prepend the missing older turns.
      if (!recent && result.success && !result.value.historyIncomplete) {
        const current = get().views[sessionId]
        const incoming = result.value.session
        if (
          current?.historyIncomplete &&
          !get().restoring[sessionId] &&
          current.epoch &&
          current.epoch === result.value.epoch &&
          incoming.id === sessionId &&
          current.session.machineId === incoming.machineId &&
          current.session.workspacePath === incoming.workspacePath
        ) {
          const index = result.value.turns.findIndex((turn) => turn.id === current.turns[0]?.id)
          if (index >= 0) {
            set((state) => {
              const latest = state.views[sessionId]
              if (!latest?.historyIncomplete || latest.epoch !== result.value.epoch) return state
              const latestIndex = result.value.turns.findIndex(
                (turn) => turn.id === latest.turns[0]?.id,
              )
              if (latestIndex < 0) return state
              return {
                views: {
                  ...state.views,
                  [sessionId]: {
                    ...latest,
                    turns: [...result.value.turns.slice(0, latestIndex), ...latest.turns],
                    historyIncomplete: undefined,
                  },
                },
              }
            })
          }
        }
      }
      return
    }
    readsLanded.set(sessionId, ticket)
    if (result.success) {
      const incoming = result.value.session
      const known = get().views[sessionId]?.session
      if (
        incoming.id !== sessionId ||
        (known &&
          (known.machineId !== incoming.machineId ||
            known.workspacePath !== incoming.workspacePath))
      )
        return
    }
    // A recent read replaces the tail only if the same thread generation overlaps.
    // Never splice across a gap, an epoch change or a reset.
    const previous = get().views[sessionId]
    const snapshot = result.success ? result.value : undefined
    const missing = snapshot && missingTurn(snapshot)
    if (
      result.success &&
      result.value.historyIncomplete &&
      previous?.epoch &&
      !get().restoring[sessionId] &&
      previous.epoch === result.value.epoch
    ) {
      const index = previous.turns.findIndex((turn) => turn.id === result.value.turns[0]?.id)
      if (index >= 0)
        result.value = {
          ...result.value,
          turns: [...previous.turns.slice(0, index), ...result.value.turns],
          historyIncomplete: previous.historyIncomplete,
        }
    }
    if (result.success && result.value.delivery) {
      const held = get().held[sessionId]
      const delivery = result.value.delivery
      if (delivery.state === 'accepted' && held?.messageId === delivery.messageId) {
        finishHeld(sessionId, held, true, delivery.turnId, result.value.epoch)
        // The main process may have confirmed a client ID outside the projected tail.
        if (
          held.queueId &&
          delivery.turnId &&
          !verifyTurn &&
          needsQueueRead(get().outboxes[sessionId]) &&
          snapshot?.activeTurnId !== delivery.turnId &&
          !snapshot?.turns.some((turn) => turn.id === delivery.turnId)
        )
          return get().loadSession(sessionId, false, true)
      }
      if (delivery.state === 'unknown' && !held)
        get().hold(sessionId, { messageId: delivery.messageId })
    }
    if (get().restoring[sessionId])
      set((state) => ({ restoring: omit(state.restoring, sessionId) }))
    if (
      result.success &&
      result.value.threadDeleted &&
      result.value.session.id === sessionId &&
      owner === getWorkspaceStateOwnerKey()
    ) {
      const session = result.value.session
      const ref = [...workspaceRefs.values()].find((r) => belongsToRef(session, r))
      if (ref) captureBindingDeletion(ref, sessionId)?.()
    }
    let persistSeen: string | undefined
    set((state) => {
      if (!result.success)
        return {
          viewErrors: {
            ...state.viewErrors,
            [sessionId]: result.error.message || '远端消息刷新失败，请重新刷新会话',
          },
        }
      const landed = landActivity(state, activityTicket, result.value)
      persistSeen = landed.persistSeen
      const pending = state.pendingHarnesses[sessionId]
      const next = result.value
      const dropPendingHarness =
        pending &&
        (next.removed ||
          next.session.archivedAt ||
          next.session.handoff ||
          next.session.handoffUnavailable ||
          next.session.worktree ||
          next.session.harness !== state.views[sessionId]?.session.harness ||
          next.session.harness === pending.id ||
          next.activeTurnId ||
          next.interactions.length ||
          next.delivery?.state === 'unknown' ||
          next.epoch !== pending.epoch ||
          next.turns.at(-1)?.id !== pending.turnId ||
          !onlyUnfinishedTurns(next))
      return {
        ...landed.patch,
        outboxes: pauseUnavailableQueues(state, [next.session], next.removed),
        awaitingRead: omit(state.awaitingRead, sessionId),
        ...syncNotice(state, result.value),
        views: { ...state.views, [sessionId]: result.value },
        viewErrors: omit(state.viewErrors, sessionId),
        ...(dropPendingHarness
          ? { pendingHarnesses: omit(state.pendingHarnesses, sessionId) }
          : {}),
      }
    })
    if (persistSeen !== undefined) persistSeenTurn(sessionId, persistSeen)
    if (!result.success) {
      if (['NOT_FOUND', 'CHAT_DISABLED'].includes(result.error.code)) {
        if (needsQueueRead(get().outboxes[sessionId]))
          get().updateOutbox(sessionId, (b) => ({
            ...b,
            pauseReason: result.error.message || '请核对会话和对话授权后继续',
          }))
      } else if (needsQueueRead(get().outboxes[sessionId]) || result.error.code === 'OFFLINE')
        scheduleReadRetry(sessionId, verifyTurn)
      return
    }
    const current = get().outboxes[sessionId]
    if (readsStarted.get(sessionId) !== ticket && needsQueueRead(current)) return
    if (
      missing &&
      current?.turnId === box?.turnId &&
      needsQueueRead(current) &&
      !current.replacement
    ) {
      if (
        !verifyTurn &&
        current.previousTurn &&
        current.previousTurn === result.value.turns.at(-1)?.id
      )
        scheduleReadRetry(sessionId, true)
      else
        get().updateOutbox(sessionId, (b) => ({
          ...b,
          pauseReason: '远端会话已变化，请核对后继续',
        }))
      return
    }
    if (
      !result.value.interactions.length &&
      (!current?.busy || current.turnId !== result.value.turns.at(-1)?.id)
    )
      clearReadRetry(sessionId)
    if (get().handoffs[sessionId]) {
      await settleHostSwitch(sessionId)
      return
    }
    await get().advance(sessionId, undefined, undefined, readStartedAt)
  },
}))

function finishHeld(
  id: string,
  held: HeldMessage,
  received: boolean,
  turnId?: string,
  epoch?: string,
) {
  const store = useCodexHostSessionStore.getState()
  if (store.held[id] !== held) return
  if (held.queueId && store.outboxes[id])
    store.updateOutbox(id, (b) => ({
      ...b,
      items: received ? b.items.filter((row) => row.id !== held.queueId) : b.items,
      ...(turnId ? { turnId, epoch, previousTurn: b.turnId } : {}),
      pauseReason:
        afterDeliveryReview(b.pauseReason, DELIVERY_REVIEW, true) ??
        (turnId ? undefined : '请核对后手动继续队列'),
      dispatchId: undefined,
    }))
  useCodexHostSessionStore.setState((state) => ({ held: omit(state.held, id) }))
}

function listInput(ref: RemoteWorkspaceRef) {
  const pinned = pinnedSessionIds(ref, useUIStore.getState().sessionPins)
  return pinned.length ? { ref, pinned: pinned.slice(0, MAX_PINNED_SESSIONS) } : { ref }
}

function setWorkspaceData(ref: RemoteWorkspaceRef, data: CodexHostWorkspaceSessions): void {
  const key = workspaceRefKey(ref)!
  useCodexHostSessionStore.setState((state) => ({
    workspaces: {
      ...state.workspaces,
      [key]: {
        data,
        selectedSessionId: codexHostWorkspaceEntry(state, ref)?.selectedSessionId ?? null,
      },
    },
    seenTurns: hydrateSeenTurns(state.seenTurns, data.sessions),
    outboxes: projectListQueues(state, ref, data),
  }))
}

/**
 * Only a still-current manual send can ask to continue in an unattended session.
 * Automatic sends leave the message paused for review.
 */
export async function sendToCodexHostSession(
  sessionId: string,
  text: string,
  images: TransientImageAttachment[],
  canConfirm: (() => boolean) | undefined,
  afterStop?: Pick<CodexHostStopInput, 'turnId' | 'epoch'>,
  terminalMounts?: string[],
) {
  // Rebuilt for the second attempt: a terminal can be removed while the first one is refused.
  const api = window.cclinkStudio.codexHostWorkspace
  const state = useCodexHostSessionStore.getState
  const workspace =
    codexHostSessionWorkspaceKey(state(), sessionId) ??
    workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef) ??
    ''
  const send = (allow = false) =>
    withHostTerminals(
      sessionId,
      workspace,
      text,
      terminalMounts,
      () =>
        workspace === workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef) &&
        !!state().views[sessionId],
      (terminals) =>
        api.sendMessage({
          sessionId,
          text,
          ...(afterStop ? { afterStop } : {}),
          ...(images.length ? { images } : {}),
          ...terminals,
          ...(allow ? { allowUnattended: true } : {}),
        }),
      // Only a direct user action supplies a confirmation callback.
      !!canConfirm,
    )
  let result = await send()
  if (
    !result.success &&
    result.error.code === 'UNATTENDED' &&
    canConfirm?.() &&
    window.confirm(result.error.message + '。\n\n仍要在这个会话里继续？') &&
    canConfirm()
  )
    result = await send(true)
  if (!result.success && result.error.code === 'DELIVERY_UNKNOWN' && !result.error.pendingMessageId)
    await useCodexHostSessionStore.getState().loadSession(sessionId, true)
  return result
}

function syncNotice(state: CodexHostSessionState, next: CodexHostSessionView) {
  const sessionId = next.session.id
  const previous = state.views[sessionId]
  const old = state.syncNotices[sessionId]
  const sameEpoch = Boolean(previous && next.epoch && next.epoch === previous.epoch)
  // Some hosts reuse item IDs across turns. Only a newly observed row can replace a preview.
  const known = new Map(
    previous?.turns.map((turn) => [
      turn.id,
      new Set(turn.items.filter((item) => item.kind === 'user').map((item) => item.id)),
    ]),
  )
  const messages: string[] = []
  const appended = new Set<string>()
  const remaining = [...(state.localSends[sessionId] ?? [])]
  if (next.removed) for (const entry of remaining.splice(0)) clearTimeout(entry.timer)
  for (const turn of next.turns) {
    const prior = known.get(turn.id)
    for (const item of turn.items) {
      if (item.kind !== 'user') continue
      const id = JSON.stringify([turn.id, item.id])
      messages.push(id)
      if (prior?.has(item.id)) continue
      const index = remaining.findIndex((entry) =>
        entry.turnId ? entry.turnId === turn.id : matchesLocalSend(entry, item, next),
      )
      // A matching history row hides the preview. Only a receipt retires the recovery copy.
      if (index >= 0 && remaining[index].original)
        remaining[index] = { ...remaining[index], projected: true }
      else if (index >= 0) clearTimeout(remaining.splice(index, 1)[0].timer)
      else appended.add(id)
    }
  }
  const result = (notice: SyncNotice) => ({
    localSends: withLocalSends(state.localSends, sessionId, remaining),
    syncNotices: { ...state.syncNotices, [sessionId]: notice },
  })
  if (!previous || !sameEpoch || next.removed) return result({ messageIds: [] })
  const questionReceipts =
    old?.questionReceipts &&
    Object.fromEntries(
      next.interactions.flatMap((item) => {
        const key = hostInteractionKey(sessionId, item)
        const receipt = old.questionReceipts?.[key]
        return item.questions && receipt ? [[key, receipt]] : []
      }),
    )
  const marked = new Set(old?.messageIds)
  const closed = previous.interactions.find(
    (i) =>
      !i.questions &&
      !next.interactions.some((n) => n.requestId === i.requestId) &&
      !settledHere.has(requestKey(sessionId, i.epoch, i.requestId)),
  )
  // It is about the turn it happened in, not about the ones after it.
  const sameTurn = previous.turns.at(-1)?.id === next.turns.at(-1)?.id
  return result({
    messageIds: messages.filter((id) => marked.has(id) || appended.has(id)),
    ...(questionReceipts && Object.keys(questionReceipts).length ? { questionReceipts } : {}),
    closedApproval:
      closed?.title ?? (sameTurn && !next.interactions.length ? old?.closedApproval : undefined),
  })
}

function withOutbox(outboxes: Record<string, Outbox>, id: string, box: Outbox) {
  if (!box.items.length) {
    if (!(box.editingDraft ?? editingLastQueuedMessage(box))) return omit(outboxes, id)
    box = { ...box, pauseReason: EDIT_PAUSE }
  }
  if (box.replacement && (box.pauseReason !== WAIT_FOR_STOP || !box.items[0]?.afterCancellation)) {
    box = { ...box, replacement: undefined, items: pauseReplacements(box.items, true) }
  }
  return { ...outboxes, [id]: box }
}

let started = false
const readRetries = new Map<string, { timer?: ReturnType<typeof setTimeout>; delay: number }>()
useCodexHostSessionStore.subscribe((state, previous) => {
  if (state.outboxes === previous.outboxes && state.views === previous.views) return
  for (const id of readRetries.keys()) {
    if (
      (previous.views[id] && !state.views[id]) ||
      (previous.outboxes[id] && !needsQueueRead(state.outboxes[id]))
    )
      clearReadRetry(id)
  }
})
function clearReadRetry(id: string, reset = true) {
  const retry = readRetries.get(id)
  if (!retry) return
  clearTimeout(retry.timer)
  if (reset) readRetries.delete(id)
  else retry.timer = undefined
}

function busyBackoff(previous?: Outbox['busy']) {
  const delay = nextQueueReadDelay(previous?.delay)
  return { delay, retryAt: Date.now() + delay }
}

export function waitForBusyTurn(id: string) {
  const state = useCodexHostSessionStore.getState()
  if (!needsQueueRead(state.outboxes[id])) return
  state.updateOutbox(id, (box) => ({ ...box, busy: busyBackoff(box.busy) }))
  if (!readRetries.get(id)?.timer) scheduleReadRetry(id)
}

function scheduleReadRetry(id: string, verifyTurn = false) {
  const state = useCodexHostSessionStore.getState()
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  if (
    ref.kind !== 'remote' ||
    ref.transport !== 'codexhost' ||
    state.links[ref.endpointId] !== 'online'
  )
    return
  if (!codexHostTabSession(state, ref, id) && !openedSessions(state, ref).has(id)) return
  // Refreshes before the deadline must neither advance nor postpone it.
  const busy = state.outboxes[id]?.busy
  const remaining = busy ? busy.retryAt - Date.now() : 0
  const delay = busy && remaining > 0 ? busy.delay : nextQueueReadDelay(readRetries.get(id)?.delay)
  clearReadRetry(id)
  const timeout = remaining > 0 ? remaining : delay
  const timer = setTimeout(() => {
    const latest = useCodexHostSessionStore.getState()
    if (
      !sameWorkspaceIdentity(ref, useWorkspaceStore.getState().activeWorkspaceRef) ||
      latest.links[ref.endpointId] !== 'online' ||
      (!needsQueueRead(latest.outboxes[id]) && !openedSessions(latest, ref).has(id))
    ) {
      clearReadRetry(id)
      return
    }
    if (!codexHostWorkspaceEntry(latest, ref)?.data) {
      void latest.loadWorkspace(ref, true)
      return
    }
    void latest.loadSession(id, !verifyTurn, verifyTurn)
  }, timeout)
  timer.unref?.()
  readRetries.set(id, { timer, delay })
}

const pending = new Map<string, ReturnType<typeof setTimeout>>()
const pendingDelay = new Map<string, number>()
const refreshing = new Set<string>()
const dirty = new Map<string, boolean>()
const workspaceListInFlight = new Map<string, () => boolean>()
const workspaceListDirty = new Set<string>()

const FOREGROUND_REFRESH_MS = 150
const BACKGROUND_OPENED_REFRESH_MS = 2000
const LISTED_ACTIVITY_REFRESH_MS = 1000
const BACKGROUND_ACTIVITY_REFRESH_MS = 3000
/** Another project is on screen and this turn is known to run. Its start, end, error and
 * approvals arrive as urgent events, so its growing text only needs an occasional check. */
const BACKGROUND_RUNNING_REFRESH_MS = 15_000

function clearPendingRefresh(sessionId: string, dropDirty = false): void {
  clearTimeout(pending.get(sessionId))
  pending.delete(sessionId)
  pendingDelay.delete(sessionId)
  if (dropDirty) dirty.delete(sessionId)
}

function isForegroundCodexHostSession(state: CodexHostSessionState, sessionId: string): boolean {
  const { tabs, activeTabId } = useTabStore.getState()
  const activeTab = tabs.find((tab) => tab.id === activeTabId)
  if (
    activeTab?.type === 'remote-conversation' &&
    activeTab.remoteConversation?.sessionId === sessionId
  )
    return true
  const active = useWorkspaceStore.getState().activeWorkspaceRef
  if (active?.kind === 'remote' && active.transport === 'codexhost') {
    return codexHostWorkspaceEntry(state, active)?.selectedSessionId === sessionId
  }
  if (!active) {
    return Object.values(state.workspaces).some((entry) => entry.selectedSessionId === sessionId)
  }
  return false
}

function isKnownRunning(state: CodexHostSessionState, sessionId: string): boolean {
  const activity = state.activities[sessionId]
  return Boolean(activity && isRunning(activity.state) && !activity.waiting)
}

/** A queue only moves when the running turn ends, which arrives as an urgent event. */
function needsPromptBackgroundRefresh(state: CodexHostSessionState, sessionId: string): boolean {
  return Boolean(
    state.views[sessionId]?.interactions.length ||
    (state.outboxes[sessionId]?.items.length && !isKnownRunning(state, sessionId)),
  )
}

function isInActiveCodexHostWorkspace(state: CodexHostSessionState, sessionId: string): boolean {
  const active = useWorkspaceStore.getState().activeWorkspaceRef
  if (!active) return true
  if (active.kind !== 'remote' || active.transport !== 'codexhost') return false
  const entry = codexHostWorkspaceEntry(state, active)
  return Boolean(entry?.data?.sessions.some((item) => item.id === sessionId))
}

function scheduleWorkspaceListRefresh(
  key: string,
  ref: RemoteWorkspaceRef,
  recovering = false,
): void {
  const inFlight = workspaceListInFlight.get(key)
  if (inFlight && inFlight()) {
    workspaceListDirty.add(key)
    return
  }
  const current = listTicket(key)
  workspaceListInFlight.set(key, current)
  void window.cclinkStudio.codexHostWorkspace
    .listSessions(listInput(ref))
    .then((result) => {
      const latest = useCodexHostSessionStore.getState()
      if (
        !current() ||
        !result.success ||
        !hasCodexHostStream(latest.links[ref.endpointId]) ||
        result.value.sessions.some((s) => !belongsToRef(s, ref))
      )
        return
      const previous = new Map(
        latest.workspaces[key]?.data?.sessions.map((row) => [row.id, row.updatedAt]),
      )
      const recheck = new Set<string>()
      for (const row of result.value.sessions) {
        const activity = latest.activities[row.id]
        if (!activity || latest.views[row.id] || pending.has(row.id) || refreshing.has(row.id))
          continue
        if (
          (recovering && (activity.waiting || isRunning(activity.state))) ||
          previous.get(row.id) !== row.updatedAt
        )
          recheck.add(row.id)
      }
      setWorkspaceData(ref, result.value)
      void latest.refreshActivities(ref, recheck)
    })
    .catch(() => {
      /* Keep the prior projection until the next refresh. */
    })
    .finally(() => {
      if (workspaceListInFlight.get(key) !== current) return
      workspaceListInFlight.delete(key)
      if (!workspaceListDirty.delete(key)) return
      const nextRef = workspaceRefs.get(key)
      const latest = useCodexHostSessionStore.getState()
      if (nextRef && latest.workspaces[key] && hasCodexHostStream(latest.links[nextRef.endpointId]))
        scheduleWorkspaceListRefresh(key, nextRef)
    })
}

/**
 * Re-reads a foreground session (or one with queued follow-ups / active approvals) at most every
 * 150 ms, background opened sessions every 2 s, listed-only sessions every 1–3 s, and turns
 * known to be running in a project that is not on screen every 15 s;
 * CodexHost notifications are invalidations only.
 */
function scheduleSessionRefresh(sessionId: string, urgent = false): void {
  if (refreshing.has(sessionId)) {
    dirty.set(sessionId, Boolean(dirty.get(sessionId) || urgent))
    return
  }
  const opened = (state: CodexHostSessionState): boolean =>
    Boolean(state.views[sessionId]) || isForegroundCodexHostSession(state, sessionId)
  const initialState = useCodexHostSessionStore.getState()
  // Invalidations during an outage must not bypass the read backoff.
  if (initialState.viewErrors[sessionId] && readRetries.get(sessionId)?.timer) return
  const isOpened = opened(initialState)
  const delay =
    urgent ||
    isForegroundCodexHostSession(initialState, sessionId) ||
    needsPromptBackgroundRefresh(initialState, sessionId)
      ? FOREGROUND_REFRESH_MS
      : !isInActiveCodexHostWorkspace(initialState, sessionId) &&
          isKnownRunning(initialState, sessionId)
        ? BACKGROUND_RUNNING_REFRESH_MS
        : isOpened
          ? BACKGROUND_OPENED_REFRESH_MS
          : isInActiveCodexHostWorkspace(initialState, sessionId)
            ? LISTED_ACTIVITY_REFRESH_MS
            : BACKGROUND_ACTIVITY_REFRESH_MS
  if (pending.has(sessionId)) {
    // Promote an already-scheduled slow background timer when an urgent/foreground event arrives.
    if ((pendingDelay.get(sessionId) ?? delay) <= delay) return
    clearPendingRefresh(sessionId, true)
  }
  pendingDelay.set(sessionId, delay)
  pending.set(
    sessionId,
    setTimeout(() => {
      pending.delete(sessionId)
      pendingDelay.delete(sessionId)
      const store = useCodexHostSessionStore.getState()
      const machine =
        store.views[sessionId]?.session.machineId ??
        Object.values(store.workspaces)
          .find((entry) => entry.data?.sessions.some((item) => item.id === sessionId))
          ?.data?.sessions.find((item) => item.id === sessionId)?.machineId
      if (machine && !hasCodexHostStream(store.links[machine])) return
      refreshing.add(sessionId)
      void (
        opened(store) ? store.loadSession(sessionId, true) : store.refreshActivity(sessionId)
      ).finally(() => {
        refreshing.delete(sessionId)
        const nextUrgent = dirty.get(sessionId)
        if (dirty.delete(sessionId)) scheduleSessionRefresh(sessionId, Boolean(nextUrgent))
      })
    }, delay),
  )
}

/**
 * Starts listening once: follows main-process change notifications and keeps one CodexHost
 * notification stream per machine that has an open CodexHost workspace (ADR 0045 §7).
 */
export function startCodexHostSessionSync(): void {
  if (started) return
  started = true
  useWorkspaceStore.subscribe((state, previous) => {
    if (state.activeWorkspaceRef === previous.activeWorkspaceRef) return
    const store = useCodexHostSessionStore.getState()
    const ref = state.activeWorkspaceRef
    for (const id of readRetries.keys()) clearReadRetry(id)
    for (const [id, box] of Object.entries(store.outboxes)) {
      if (box.replacement && box.replacement.workspaceKey !== workspaceRefKey(ref))
        store.updateOutbox(id, (b) => ({ ...b, pauseReason: '工作空间已切换，新消息已保留' }))
      // A background session may have finished while another project was active.
      // Re-check its real turn on return, including when its panel is closed.
      const view = store.views[id]
      if (
        !box.pauseReason &&
        !box.dispatchId &&
        box.items.length &&
        view &&
        ref.kind === 'remote' &&
        ref.transport === 'codexhost' &&
        belongsToRef(view.session, ref)
      )
        scheduleSessionRefresh(id)
    }
    // Promote any throttled background refresh when returning to a CodexHost workspace.
    if (
      ref?.kind === 'remote' &&
      ref.transport === 'codexhost' &&
      hasCodexHostStream(store.links[ref.endpointId])
    ) {
      const entry = codexHostWorkspaceEntry(store, ref)
      for (const { id } of entry?.data?.sessions ?? [])
        if (pending.has(id)) scheduleSessionRefresh(id, id === entry?.selectedSessionId)
      const selectedId = entry?.selectedSessionId
      if (selectedId && pending.has(selectedId)) scheduleSessionRefresh(selectedId, true)
    }
  })
  useTabStore.subscribe((state, previous) => {
    if (state.activeTabId === previous.activeTabId) return
    const tab = state.tabs.find((item) => item.id === state.activeTabId)
    const sessionId =
      tab?.type === 'remote-conversation' ? tab.remoteConversation?.sessionId : undefined
    const ref = tab?.workspaceRef
    if (
      sessionId &&
      pending.has(sessionId) &&
      ref?.kind === 'remote' &&
      ref.transport === 'codexhost' &&
      hasCodexHostStream(useCodexHostSessionStore.getState().links[ref.endpointId])
    )
      scheduleSessionRefresh(sessionId, true)
  })
  window.cclinkStudio.codexHostWorkspace.onSessionChanged((event) => {
    const store = useCodexHostSessionStore.getState()
    const prevLink = store.links[event.machineId]
    const recovering =
      hasCodexHostStream(event.link) &&
      ((!hasCodexHostStream(prevLink) && prevLink !== undefined) ||
        (event.sessionIds === 'all' &&
          (prevLink === undefined ||
            event.refreshFiles ||
            (event.deferBackground && !store.deferBackground[event.machineId]))))
    if (
      recovering ||
      hasCodexHostStream(event.link) !== hasCodexHostStream(store.links[event.machineId])
    ) {
      invalidateCodexHostModels(event.machineId)
    }
    const sessionsToRestore = new Set(
      [...workspaceRefs.values()].flatMap((ref) =>
        ref.endpointId === event.machineId ? [...openedSessions(store, ref)] : [],
      ),
    )
    for (const [id, box] of Object.entries(store.outboxes)) {
      if (
        box.items.length &&
        (store.views[id]?.session.machineId === event.machineId ||
          (!store.views[id] &&
            Object.values(store.workspaces).some((entry) =>
              entry.data?.sessions.some(
                (row) => row.id === id && row.machineId === event.machineId,
              ),
            )))
      )
        sessionsToRestore.add(id)
    }
    if (!hasCodexHostStream(event.link) || recovering) {
      for (const [id, action] of Object.entries(store.pendingActions)) {
        if (action.kind === 'model' && store.views[id]?.session.machineId === event.machineId)
          useCodexHostSessionStore.setState((state) =>
            state.pendingActions[id] === action
              ? { pendingActions: omit(state.pendingActions, id) }
              : state,
          )
      }
      for (const [id, job] of Object.entries(store.handoffs))
        if (job.input.ref.endpointId === event.machineId && job.phase === 'reserved')
          cancelHostSwitch(id)
    }
    if (!hasCodexHostStream(event.link)) {
      for (const [key, ref] of workspaceRefs)
        if (ref.endpointId === event.machineId) {
          activityPasses.delete(key)
          workspaceListInFlight.delete(key)
          workspaceListDirty.delete(key)
          listTicket(key)
          for (const item of store.workspaces[key]?.data?.sessions ?? []) {
            clearPendingRefresh(item.id, true)
          }
        }
      for (const id of sessionsToRestore) {
        clearReadRetry(id)
        clearPendingRefresh(id, true)
        readsLanded.set(id, (readsStarted.get(id) ?? 0) + 1)
      }
      for (const view of Object.values(store.views)) {
        if (view.session.machineId === event.machineId) clearPendingRefresh(view.session.id, true)
      }
    }
    useCodexHostSessionStore.setState((state) => ({
      deferBackground: { ...state.deferBackground, [event.machineId]: !!event.deferBackground },
      localOffline: { ...state.localOffline, [event.machineId]: !!event.localOffline },
      restoring: !hasCodexHostStream(event.link)
        ? {
            ...state.restoring,
            ...Object.fromEntries([...sessionsToRestore].map((id) => [id, false])),
          }
        : recovering
          ? {
              ...state.restoring,
              ...Object.fromEntries([...sessionsToRestore].map((id) => [id, true])),
            }
          : state.restoring,
      interruptedAt:
        event.link !== 'idle' && event.link !== 'connecting' && !hasCodexHostStream(event.link)
          ? { ...state.interruptedAt, [event.machineId]: Date.now() }
          : state.interruptedAt,
      links: { ...state.links, [event.machineId]: event.link },
      fileRevisions: event.refreshFiles
        ? {
            ...state.fileRevisions,
            [event.machineId]: (state.fileRevisions[event.machineId] ?? 0) + 1,
          }
        : state.fileRevisions,
      retries: {
        ...state.retries,
        [event.machineId]: event.localOffline
          ? undefined
          : event.retryAt
            ? { at: event.retryAt, limited: !!event.rateLimited }
            : event.link === 'offline' || event.link === 'reconnecting'
              ? state.retries[event.machineId]
              : undefined,
      },
    }))
    if (!hasCodexHostStream(event.link))
      for (const id of sessionsToRestore) {
        const box = store.outboxes[id]
        if (box?.dispatchId && store.steering[id]?.status !== 'pending') {
          store.updateOutbox(id, (b) => ({
            ...b,
            pauseReason: queueGate({ pauseReason: b.pauseReason, interruptedDelivery: true })
              .pauseReason,
          }))
        }
        if (box?.replacement)
          store.updateOutbox(id, (b) => ({
            ...b,
            pauseReason: '连接中断，停止未确认，请核对后继续',
          }))
      }
    if (!hasCodexHostStream(event.link)) return
    const reloaded = new Set<string>()
    if (recovering) {
      for (const [key, ref] of workspaceRefs) {
        if (ref.endpointId === event.machineId) {
          workspaceListInFlight.delete(key)
          workspaceListDirty.delete(key)
          listTicket(key)
          // The refresh below only updates a loaded list. Redo an interrupted first load in
          // full: it also creates the entry and picks the session to open.
          const listOnly = firstLoads.get(key)
          if (listOnly !== undefined && !codexHostWorkspaceEntry(store, ref)?.data) {
            reloaded.add(key)
            void store.loadWorkspace(ref, listOnly)
          }
        }
      }
      for (const id of sessionsToRestore) {
        if (event.link === 'checking' && needsQueueRead(store.outboxes[id])) continue
        clearPendingRefresh(id, true)
        readsLanded.set(id, (readsStarted.get(id) ?? 0) + 1)
        void store.loadSession(id, true)
      }
    }
    const latest = useCodexHostSessionStore.getState()
    const refresh = new Set(event.sessionIds === 'all' ? [] : event.sessionIds)
    const checked = prevLink === 'checking' && event.link === 'online'
    if (checked || event.sessionIds === 'all') {
      for (const view of Object.values(latest.views)) {
        if (view.session.machineId !== event.machineId) continue
        const id = view.session.id
        const box = latest.outboxes[id]
        if (
          (checked && needsQueueRead(box)) ||
          (event.sessionIds === 'all' &&
            (sessionsToRestore.has(id) ||
              view.activeTurnId ||
              view.interactions.length ||
              latest.held[id] ||
              box?.items.length))
        )
          refresh.add(id)
      }
    }
    const listed = new Set(
      Object.values(store.workspaces).flatMap(
        (entry) => entry.data?.sessions.filter((s) => !s.archivedAt).map((s) => s.id) ?? [],
      ),
    )
    for (const id of refresh) {
      if (recovering && sessionsToRestore.has(id)) continue
      if (sessionsToRestore.has(id) || latest.views[id] || listed.has(id))
        scheduleSessionRefresh(
          id,
          (checked && needsQueueRead(latest.outboxes[id])) ||
            !event.contentOnly ||
            event.urgent === true,
        )
    }
    if (
      event.contentOnly ||
      event.deferBackground ||
      (event.sessionIds !== 'all' && event.sessionIds.length === 0 && !event.refreshFiles)
    )
      return
    for (const [key, ref] of workspaceRefs) {
      if (ref.endpointId === event.machineId && store.workspaces[key] && !reloaded.has(key)) {
        scheduleWorkspaceListRefresh(key, ref, recovering)
      }
    }
  })
  let watchRevision = 0
  const syncWatch = (refs: RemoteWorkspaceRef[]): void => {
    const open = refs.filter((ref) => ref.transport === 'codexhost')
    const keys = new Set(open.map(workspaceRefKey))
    for (const key of workspaceRefs.keys()) {
      if (!keys.has(key)) {
        workspaceRefs.delete(key)
        firstLoads.delete(key)
        workspaceListInFlight.delete(key)
        workspaceListDirty.delete(key)
        listTicket(key)
      }
    }
    const machineIds = [...new Set(open.map((ref) => ref.endpointId))]
    const revision = ++watchRevision
    void Promise.resolve(window.cclinkStudio.codexHostWorkspace.watch({ machineIds, refs: open }))
      .then(() => {
        if (revision !== watchRevision) return
        for (const ref of open) {
          const key = workspaceRefKey(ref)!
          const store = useCodexHostSessionStore.getState()
          const previous = workspaceRefs.get(key)
          if (previous && !sameWorkspaceIdentity(previous, ref)) firstLoads.delete(key)
          workspaceRefs.set(key, ref)
          // loadWorkspace registers firstLoads synchronously. A panel or a reconnect may
          // already own this request. Failed initial loads stay registered until recovery.
          const { agentPanelMode, agentContentMode } = useUIStore.getState()
          const panelWillLoad =
            sameWorkspaceIdentity(ref, useWorkspaceStore.getState().activeWorkspaceRef) &&
            agentPanelMode !== 'hidden' &&
            agentContentMode === 'chat'
          if (!panelWillLoad && !codexHostWorkspaceEntry(store, ref)?.data && !firstLoads.has(key))
            void store.loadWorkspace(ref, true)
        }
      })
      .catch(() => {
        /* The next watch or connection event can retry. */
      })
  }
  syncWatch(useOpenProjectsStore.getState().openRemoteWorkspaceRefs)
  useOpenProjectsStore.subscribe((state, previous) => {
    if (state.openRemoteWorkspaceRefs !== previous.openRemoteWorkspaceRefs) {
      syncWatch(state.openRemoteWorkspaceRefs)
    }
  })
}

const HANDOFF_PAUSE = '交接期间暂停，消息留在原段，请核对后继续'
type HostSwitch = {
  input: CodexHostHandoffInput
  /** Segment where the user initiated the switch; equals `input.sessionId` for direct handoff. */
  fromSessionId: string
  ownerEpoch?: string
  ownerTurnId?: string
  sourceHarness: string
  boundary: number
  phase: 'reserved' | 'sending' | 'unknown'
  reservation: HandoffReservation<CodexHostHandoffInput['target']>
  draft?: Draft
  current: () => boolean
  open: (id: string) => void
}

const host = useCodexHostSessionStore

// A reservation may outlive the panel, but never its project or chat grant.
useWorkspaceStore.subscribe((next, previous) => {
  if (sameWorkspaceIdentity(next.activeWorkspaceRef, previous.activeWorkspaceRef)) return
  for (const [id, job] of Object.entries(host.getState().handoffs))
    if (job.phase === 'reserved' && !sameWorkspaceIdentity(next.activeWorkspaceRef, job.input.ref))
      cancelHostSwitch(id)
})
host.subscribe((next, previous) => {
  if (next.workspaces === previous.workspaces) return
  for (const id of Object.keys(next.pendingHarnesses)) {
    const row = Object.values(next.workspaces)
      .flatMap((entry) => entry.data?.sessions ?? [])
      .find((item) => item.id === id)
    if (row?.archivedAt || row?.handoff || row?.handoffUnavailable || row?.worktree)
      clearPendingHostHarness(id)
  }
  for (const [id, job] of Object.entries(next.handoffs)) {
    if (job.phase !== 'reserved') continue
    const data = codexHostWorkspaceEntry(next, job.input.ref)?.data
    const row = data?.sessions.find((item) => item.id === id)
    if (
      !data?.chatEnabled ||
      !row ||
      row.archivedAt ||
      row.handoffUnavailable ||
      row.worktree ||
      row.harness !== job.sourceHarness
    )
      cancelHostSwitch(id)
  }
})

// Invalidate even if no panel is mounted, including a round trip through full access.
useSettingsStore.subscribe((next, previous) => {
  if (next.settings.permissionMode === previous.settings.permissionMode) return
  const expire = <T extends { acknowledgedGeneration?: number }>(choices: Record<string, T>) =>
    Object.fromEntries(
      Object.entries(choices).map(([key, choice]) => [
        key,
        choice.acknowledgedGeneration === undefined
          ? choice
          : { ...choice, acknowledgedGeneration: undefined },
      ]),
    )
  host.setState((state) => ({
    draftHarness: expire(state.draftHarness),
    pendingHarnesses: expire(state.pendingHarnesses),
  }))
})
function clearSwitch(id: string, job: HostSwitch) {
  host.setState((s) => (s.handoffs[id] === job ? { handoffs: omit(s.handoffs, id) } : s))
}
export function cancelHostSwitch(id: string) {
  const current = host.getState().handoffs[id]
  if (current?.phase === 'reserved') clearSwitch(id, current)
}

const EMPTY_TURNS_BLOCK = '请先完成一轮对话，再切换 AI'
const NO_COMPLETED_TURN_BLOCK = '尚无已完成轮次，请继续原会话或新建会话'

type StagedSendCheck = {
  submitting?: CodexHostSessionState['pendingActions'][string]
  beforeConsent?: boolean
}

export function switchBlock(
  id: string,
  ref: RemoteWorkspaceRef,
  settling = false,
  check?: StagedSendCheck,
) {
  const s = host.getState()
  const view = s.views[id]
  const entry = codexHostWorkspaceEntry(s, ref)
  const info = entry?.data
  const listed = info?.sessions.find((row) => row.id === id)
  const latest = view?.turns.at(-1)
  // An already staged draft may open the ordinary consent dialog. Dispatch still requires chatEnabled.
  if (!info || (!info.chatEnabled && !(check?.beforeConsent && s.pendingHarnesses[id])))
    return '请先开启这台主机的对话授权'
  if (
    s.links[ref.endpointId] !== 'online' ||
    !view?.epoch ||
    view.session.archivedAt ||
    view.removed ||
    s.restoring[id] ||
    s.viewErrors[id] ||
    !listed ||
    listed.archivedAt ||
    listed.harness !== view.session.harness ||
    entry?.error ||
    info.cached ||
    info.listError ||
    !belongsToRef(view.session, ref)
  )
    return '请先核对连接和会话状态'
  // A deleted predecessor cannot supply a pivot. A completed turn of this segment
  // is still a valid source, subject to the same live boundary checks below.
  if (
    view.session.handoffUnavailable ||
    (listed.handoffUnavailable &&
      !(
        listed.handoffSourceDeleted &&
        view.session.handoff &&
        !view.activeTurnId &&
        view.turns.some((turn) => turn.state === 'completed')
      ))
  )
    return '原段不可见或尚未加载，请先核对交接来源'
  if (view.historyIncomplete) return '会话历史尚未加载完整，请刷新后再切换'
  if (latest?.state === 'running-elsewhere') return '另一端正在执行，请等待本轮结束'
  if (listed.worktree || view.session.worktree)
    return '独立 worktree 中的派生会话暂不支持切换算力位'
  if (
    !settling &&
    (s.handoffs[id] ||
      Object.values(s.handoffs).some(
        (job) => job.input.sessionId === id && job.phase === 'unknown',
      ))
  )
    return '请先处理当前交接'
  if (view.interactions.length) return '请先处理原段的审批或提问'
  if (
    s.held[id] ||
    view.delivery?.state === 'unknown' ||
    s.awaitingRead[id] ||
    (s.pendingActions[id] && s.pendingActions[id] !== check?.submitting) ||
    s.outboxes[id]?.dispatchId ||
    s.outboxes[id]?.replacement ||
    ['pending', 'unknown'].includes(s.steering[id]?.status ?? '')
  )
    return '请先核对上一条操作'
  if (!latest) return view.activeTurnId ? '本轮状态未确认，暂不能切换' : EMPTY_TURNS_BLOCK
  if (view.activeTurnId === latest.id && latest.state === 'running') return
  if (view.activeTurnId || !['completed', 'interrupted', 'failed'].includes(latest.state))
    return '本轮状态未确认，暂不能切换'
  if (!view.turns.some((t) => t.state === 'completed')) return NO_COMPLETED_TURN_BLOCK
}

export type HandoffPivot =
  | { kind: 'loading'; sourceId: string }
  | { kind: 'blocked'; reason: string }
  | {
      kind: 'ready'
      sourceId: string
      sourceHarness: CodexHostHandoffInput['target']
      sourceEpoch: string
      sourceTurnId: string
      completedTurnId: string
      isEmptySegment: boolean
    }

/**
 * When a handed-off segment has no completed turn of its own yet, keep switching within the
 * same conversation by reusing its verified predecessor instead of starting a blank new session.
 */
function isHandoffTarget(harness: string): harness is CodexHostHandoffInput['target'] {
  return harness === 'codex' || harness === 'claude-code' || harness === 'antigravity'
}

export function resolveHandoffPivot(
  id: string,
  ref: RemoteWorkspaceRef,
  settling = false,
): HandoffPivot | undefined {
  const s = host.getState()
  const view = s.views[id]
  const info = codexHostWorkspaceEntry(s, ref)?.data
  const listed = info?.sessions.find((row) => row.id === id && !row.archivedAt)
  const edge = listed?.handoff ?? view?.session.handoff
  if (!edge) return
  if (
    listed?.handoffUnavailable ||
    view?.session.handoffUnavailable ||
    !view ||
    !onlyUnfinishedTurns(view)
  )
    return
  if (
    !view.epoch ||
    (listed?.handoff &&
      view.session.handoff &&
      (listed.handoff.sourceId !== view.session.handoff.sourceId ||
        listed.handoff.boundary !== view.session.handoff.boundary ||
        listed.handoff.sourceHarness !== view.session.handoff.sourceHarness))
  )
    return { kind: 'blocked', reason: '交接来源已变化，请刷新后核对' }
  const block = switchBlock(id, ref, settling)
  if (block !== EMPTY_TURNS_BLOCK && block !== NO_COMPLETED_TURN_BLOCK) return
  if (!isHandoffTarget(edge.sourceHarness))
    return { kind: 'blocked', reason: '前段会话不支持连续切换，请先核对原段' }
  const sourceRow = info?.sessions.find(
    (row) => row.id === edge.sourceId && !row.archivedAt && row.harness === edge.sourceHarness,
  )
  if (!sourceRow) return { kind: 'blocked', reason: '前段会话不可用，请先核对原段' }
  if (s.viewErrors[edge.sourceId])
    return { kind: 'blocked', reason: '无法核对前段会话，请刷新后重试' }
  const sourceView = s.views[edge.sourceId]
  if (!sourceView || sourceView.historyIncomplete)
    return { kind: 'loading', sourceId: edge.sourceId }
  const sourceBlock = switchBlock(edge.sourceId, ref)
  if (sourceBlock) return { kind: 'blocked', reason: '前段会话暂不能交接：' + sourceBlock }
  if (sourceView.activeTurnId)
    return { kind: 'blocked', reason: '前段会话仍在执行中，请先查看原段' }
  const sourceLast = sourceView.turns.at(-1)
  const completedIndex = sourceView.turns.map((turn) => turn.state).lastIndexOf('completed')
  if (
    !sourceView.epoch ||
    !sourceLast ||
    completedIndex < 0 ||
    completedIndex + 1 !== edge.boundary
  )
    return { kind: 'blocked', reason: '前段会话轮次已变化，请返回原段核对后再切换' }
  return {
    kind: 'ready',
    sourceId: edge.sourceId,
    sourceHarness: edge.sourceHarness,
    sourceEpoch: sourceView.epoch,
    sourceTurnId: sourceLast.id,
    completedTurnId: sourceView.turns[completedIndex]!.id,
    isEmptySegment: (view?.turns.length ?? 0) === 0,
  }
}

/** True only when a standalone session (without handoff history) has no completed turn yet. */
export function canStartNewHostSession(
  id: string,
  ref: RemoteWorkspaceRef,
  check?: StagedSendCheck,
): boolean {
  const s = host.getState()
  const entry = codexHostWorkspaceEntry(s, ref)
  const listed = entry?.data?.sessions.find((row) => row.id === id)
  const view = s.views[id]
  if (
    !view ||
    !listed ||
    listed.harness !== view.session.harness ||
    entry?.error ||
    entry?.data?.cached ||
    entry?.data?.listError ||
    !onlyUnfinishedTurns(view) ||
    view.session.worktree ||
    listed.handoff ||
    listed.handoffUnavailable ||
    view.session.handoff ||
    view.session.handoffUnavailable
  )
    return false
  return switchBlock(id, ref, false, check) === NO_COMPLETED_TURN_BLOCK
}

export async function selectHostSessionModel(
  ref: RemoteWorkspaceRef,
  sessionId: string,
  model: string,
  isCurrent: () => boolean,
): Promise<boolean> {
  const state = host.getState()
  const view = state.views[sessionId]
  if (
    !view ||
    !belongsToRef(view.session, ref) ||
    state.restoring[sessionId] ||
    state.pendingHarnesses[sessionId] ||
    state.links[ref.endpointId] !== 'online' ||
    !isCurrent()
  )
    return false
  const finish = state.beginAction(sessionId, 'model')
  if (!finish) return false
  const owner = host.getState().pendingActions[sessionId]
  let refresh = false
  try {
    const result = await window.cclinkStudio.codexHostWorkspace.selectModel({
      ref,
      sessionId,
      model,
    })
    const latest = host.getState()
    if (latest.pendingActions[sessionId] !== owner || !isCurrent()) return false
    if (!result.success) throw new Error(result.error.message)
    // Project a confirmed receipt only until the next snapshot. An intervening read wins.
    if (latest.views[sessionId] === view && result.value.effectiveModel) {
      host.setState({
        views: {
          ...latest.views,
          [sessionId]: {
            ...view,
            effectiveModel: result.value.effectiveModel,
            resolvedModelLabel: result.value.resolvedModelLabel,
          },
        },
      })
    }
    refresh = true
    return true
  } finally {
    const current = host.getState()
    const ownsAction = current.pendingActions[sessionId] === owner
    finish()
    // A turn may have ended while queue dispatch was waiting for this switch.
    if (
      ownsAction &&
      current.links[ref.endpointId] === 'online' &&
      (refresh || current.outboxes[sessionId]?.items.length)
    )
      void current.loadSession(sessionId, true)
  }
}

export function clearPendingHostHarness(sessionId: string): void {
  if (!host.getState().pendingHarnesses[sessionId]) return
  host.setState((state) => ({ pendingHarnesses: omit(state.pendingHarnesses, sessionId) }))
}

function lastUserItem(view?: CodexHostSessionView) {
  if (!view) return
  for (let i = view.turns.length - 1; i >= 0; i--) {
    const items = view.turns[i]!.items
    for (let j = items.length - 1; j >= 0; j--) {
      const item = items[j]!
      if (item.kind === 'user') return item
    }
  }
  return
}

function hasPinnedTabForSession(sessionId: string, ref: RemoteWorkspaceRef): boolean {
  return useTabStore
    .getState()
    .tabs.some(
      (tab) =>
        tab.type === 'remote-conversation' &&
        tab.remoteConversation?.sessionId === sessionId &&
        tab.workspaceRef &&
        sameWorkspaceIdentity(ref, tab.workspaceRef),
    )
}

function onlyUnfinishedTurns(view: CodexHostSessionView): boolean {
  return (
    !view.historyIncomplete &&
    view.turns.every((turn) => turn.state === 'interrupted' || turn.state === 'failed')
  )
}

function pruneUnusedEmptyHandoff(sessionId: string, ref: RemoteWorkspaceRef): void {
  const state = host.getState()
  const view = state.views[sessionId]
  const listed = codexHostWorkspaceEntry(state, ref)?.data?.sessions.find(
    (row) => row.id === sessionId,
  )
  const block = switchBlock(sessionId, ref)
  if (
    !view ||
    !onlyUnfinishedTurns(view) ||
    !(listed?.handoff ?? view.session.handoff) ||
    listed?.handoffUnavailable ||
    view.session.handoffUnavailable ||
    (block !== EMPTY_TURNS_BLOCK && block !== NO_COMPLETED_TURN_BLOCK)
  )
    return
  pruneUnreferencedSession(sessionId, ref, false)
}

export function pruneSupersededUnfinishedSession(sessionId: string, ref: RemoteWorkspaceRef): void {
  if (canStartNewHostSession(sessionId, ref)) pruneUnreferencedSession(sessionId, ref, true)
}

function pruneUnreferencedSession(
  sessionId: string,
  ref: RemoteWorkspaceRef,
  notify: boolean,
): void {
  const state = host.getState()
  const entry = codexHostWorkspaceEntry(state, ref)
  const kept: string[] = []
  if (state.drafts[sessionId]?.text) kept.push('草稿')
  if (
    state.drafts[sessionId]?.images.length ||
    imageImportBlockReason('codexhost:' + workspaceRefKey(ref) + ':' + sessionId)
  )
    kept.push('图片')
  if (state.outboxes[sessionId]?.items.length) kept.push('排队消息')
  if (state.terminalMounts[sessionId]?.length) kept.push('终端挂载')
  if (hasPinnedTabForSession(sessionId, ref)) kept.push('固定标签')
  if (kept.length) {
    if (notify)
      useToastStore.getState().show('原中断会话仍有' + kept.join('、') + '，已保留在列表中', 'info')
    return
  }
  const activity = state.activities[sessionId]
  const view = state.views[sessionId]
  if (
    entry?.selectedSessionId === sessionId ||
    entry?.error ||
    entry?.data?.cached ||
    entry?.data?.listError ||
    activityRunning.has(sessionId) ||
    activity?.waiting ||
    activity?.removed ||
    isRunning(activity?.state) ||
    activity?.state === 'completed' ||
    (activity?.turnId && activity.turnId !== view?.turns.at(-1)?.id) ||
    (activity?.epoch && activity.epoch !== view?.epoch) ||
    state.pendingHarnesses[sessionId] ||
    state.localSends[sessionId]?.length ||
    (readsStarted.get(sessionId) ?? 0) > (readsLanded.get(sessionId) ?? 0)
  )
    return
  void state
    .removeSession(sessionId)
    .catch(() => useToastStore.getState().show('原会话未能收起，已保留在列表中', 'info'))
}

function transferDraftBetweenSegments(
  fromId: string,
  toId: string,
  expectedDraft: Draft | undefined,
  includeLastUserTurn: boolean,
  notifyQueue = false,
): void {
  const state = host.getState()
  const notices: string[] = []
  const targetDraft = state.drafts[toId]
  const hasTargetDraft = Boolean(targetDraft?.text.trim() || targetDraft?.images.length)
  if (expectedDraft?.text.trim()) {
    if (!hasTargetDraft) {
      state.updateDraft(toId, () => ({ text: expectedDraft.text, images: [] }))
      state.updateDraft(fromId, (d) => ({ ...d, text: '' }))
    } else {
      notices.push('目标已有草稿，原稿保留在原段')
    }
  } else {
    if (expectedDraft?.text) state.updateDraft(fromId, (d) => ({ ...d, text: '' }))
    if (includeLastUserTurn) {
      const view = state.views[fromId]
      const userItem = lastUserItem(view)
      const userText = userItem ? visibleHostText(view, userItem.text) : ''
      const userImageCount = userItem
        ? Math.max(userItem.images ?? 0, userItem.imageAssetIds?.length ?? 0)
        : 0
      if (userText.trim()) {
        if (hasTargetDraft) notices.push('目标已有草稿，未带入上一轮输入')
        else state.updateDraft(toId, () => ({ text: userText, images: [] }))
      }
      if (userImageCount > 0)
        notices.push('原段中的 ' + userImageCount + ' 张图片未带入，需要时请重新添加')
    }
  }
  if (expectedDraft?.images.length) notices.push('图片保留在原段，需要时请重新添加')
  const queuedCount = host.getState().outboxes[fromId]?.items.length ?? 0
  if (queuedCount > 0 && (includeLastUserTurn || notifyQueue))
    notices.push('原段中的 ' + queuedCount + ' 条排队消息保留在原段')
  if (host.getState().terminalMounts[fromId]?.length)
    notices.push('终端挂载保留在原段，需要时请重新挂载')
  if (notices.length) useToastStore.getState().show(notices.join('；'), 'info')
}

/** Switches back from an unfinished handed-off segment to its predecessor, keeping drafts. */
export function returnToHandoffSource(input: {
  ref: RemoteWorkspaceRef
  sessionId: string
  sourceId: string
  current: () => boolean
  open: (id: string) => void
}): boolean {
  const { ref, sessionId, sourceId, current, open } = input
  if (!current()) return false
  const pivot = resolveHandoffPivot(sessionId, ref)
  if (pivot?.kind !== 'ready' || pivot.sourceId !== sourceId) return false
  const state = host.getState()
  if (!codexHostTabSession(state, ref, sourceId)) return false
  pauseHandoffQueue(sessionId)
  transferDraftBetweenSegments(
    sessionId,
    sourceId,
    state.drafts[sessionId],
    !pivot.isEmptySegment,
    true,
  )
  open(sourceId)
  pruneUnusedEmptyHandoff(sessionId, ref)
  return true
}

/**
 * Stages an in-place runtime switch on a 0-completed-turn standalone session. Keeps the current
 * scene on screen without creating a second Thread until the user actually sends, and restores
 * the original runtime when the user switches back.
 */
export function stagePendingHostHarness(input: {
  ref: RemoteWorkspaceRef
  sessionId: string
  option: CodexHostHarnessOption
  acknowledgedGeneration?: number
  canSwitch?: () => boolean
}): boolean {
  const { ref, sessionId, option, acknowledgedGeneration, canSwitch } = input
  if (!option.ready || !canStartNewHostSession(sessionId, ref) || canSwitch?.() === false)
    return false
  const s = host.getState()
  const listed = codexHostWorkspaceEntry(s, ref)?.data?.sessions.find((row) => row.id === sessionId)
  const originalHarness = listed?.harness ?? s.views[sessionId]?.session.harness
  if (!originalHarness) return false

  if (option.id === originalHarness) {
    clearPendingHostHarness(sessionId)
    return true
  }

  host.setState((state) => ({
    pendingHarnesses: {
      ...state.pendingHarnesses,
      [sessionId]: {
        id: option.id,
        name: option.name,
        ...(state.pendingHarnesses[sessionId]?.id === option.id
          ? { model: state.pendingHarnesses[sessionId].model }
          : {}),
        path: ref.path,
        epoch: s.views[sessionId]?.epoch,
        turnId: s.views[sessionId]?.turns.at(-1)?.id,
        acknowledgedGeneration,
      },
    },
  }))

  const latest = host.getState()
  const currentDraft = latest.drafts[sessionId]
  const hasCurrentDraft = Boolean(currentDraft?.text.trim() || currentDraft?.images.length)
  const notices: string[] = []

  if (hasCurrentDraft) {
    if (currentDraft!.images.length && !CODEXHOST_IMAGE_HARNESSES.includes(option.id)) {
      notices.push(option.name + ' 仅支持文字，发送前请先移除草稿中的图片')
    }
  } else {
    const userItem = lastUserItem(latest.views[sessionId])
    const userText = editableRemoteText(userItem?.text ?? '', remoteScopes(ref).get(sessionId))
    const userImageCount = userItem
      ? Math.max(userItem.images ?? 0, userItem.imageAssetIds?.length ?? 0)
      : 0
    if (userText.trim()) {
      latest.updateDraft(sessionId, () => ({ text: userText, images: [] }))
    }
    if (userImageCount > 0) {
      notices.push('原轮次中的 ' + userImageCount + ' 张图片未带入，需要时请重新添加')
    }
  }

  const queuedCount = latest.outboxes[sessionId]?.items.length ?? 0
  if (queuedCount > 0) {
    latest.updateOutbox(sessionId, (box) => ({
      ...box,
      pauseReason: box.pauseReason ?? '已切换 AI，队列暂停在原会话',
    }))
    notices.push('原会话中的 ' + queuedCount + ' 条排队消息将保留在原会话')
  }
  if (notices.length) {
    useToastStore.getState().show(notices.join('；'), 'info')
  }
  return true
}

function pauseHandoffQueue(id: string) {
  const state = host.getState()
  if (state.outboxes[id]?.items.length)
    state.updateOutbox(id, (box) => ({ ...box, pauseReason: box.pauseReason ?? HANDOFF_PAUSE }))
}

export async function requestHostSwitch(
  input: CodexHostHandoffInput,
  current: () => boolean,
  open: (id: string) => void,
  fromSessionId = input.sessionId,
) {
  const id = input.sessionId
  const ownerId = fromSessionId
  const s = host.getState()
  if (!current()) return
  if (ownerId === id) {
    const view = s.views[id]
    if (
      switchBlock(id, input.ref) ||
      view?.epoch !== input.epoch ||
      view.turns.at(-1)?.id !== input.turnId
    )
      return
  } else {
    const pivot = resolveHandoffPivot(ownerId, input.ref)
    if (
      pivot?.kind !== 'ready' ||
      pivot.sourceId !== id ||
      pivot.sourceEpoch !== input.epoch ||
      pivot.sourceTurnId !== input.turnId ||
      pivot.completedTurnId !== input.completedTurnId ||
      input.target === pivot.sourceHarness ||
      s.handoffs[id] ||
      s.pendingActions[id]
    )
      return
  }
  const source = s.views[id]!
  const owner = s.views[ownerId]!
  const boundary = source.activeTurnId
    ? source.turns.length
    : source.turns.findLastIndex((turn) => turn.state === 'completed') + 1
  if (
    source.turns[boundary - 1]?.id !== input.completedTurnId ||
    source.session.harness === input.target ||
    owner.session.harness === input.target
  )
    return
  const job: HostSwitch = {
    input,
    ownerEpoch: owner.epoch,
    ownerTurnId: owner.turns.at(-1)?.id,
    sourceHarness: source.session.harness,
    boundary,
    fromSessionId: ownerId,
    current,
    open,
    draft: s.drafts[ownerId],
    reservation: reserveHandoff(input.turnId, [input.target]),
    phase: 'reserved',
  }
  host.setState({ handoffs: { ...s.handoffs, [ownerId]: job } })
  pauseHandoffQueue(ownerId)
  if (ownerId !== id) pauseHandoffQueue(id)
  await settleHostSwitch(ownerId)
}

async function settleHostSwitch(ownerId: string) {
  const state = host.getState()
  const job = state.handoffs[ownerId]
  if (job?.phase !== 'reserved') return
  const { input } = job
  const pivoted = job.fromSessionId !== input.sessionId
  const view = state.views[input.sessionId]
  const latest = view?.turns.at(-1)
  const verdict = settleHandoff(
    job.reservation,
    view?.activeTurnId ?? latest?.id,
    view?.activeTurnId ? 'running' : latest?.state === 'completed' ? 'succeeded' : 'failed',
    true,
  )
  const fallback =
    input.completedTurnId !== input.turnId &&
    latest?.id === input.turnId &&
    (latest.state === 'failed' || latest.state === 'interrupted')
  if (
    !pivoted &&
    view?.epoch === input.epoch &&
    verdict === 'wait' &&
    !view.removed &&
    !view.session.archivedAt &&
    !view.session.handoffUnavailable &&
    latest?.state !== 'running-elsewhere'
  )
    return
  const pivot = pivoted ? resolveHandoffPivot(ownerId, input.ref, true) : undefined
  const block = pivoted
    ? pivot?.kind === 'ready' &&
      pivot.sourceId === input.sessionId &&
      pivot.sourceEpoch === input.epoch &&
      pivot.sourceTurnId === input.turnId &&
      pivot.completedTurnId === input.completedTurnId
      ? undefined
      : pivot?.kind === 'blocked'
        ? pivot.reason
        : '前段会话状态已变化，已取消交接'
    : switchBlock(input.sessionId, input.ref, true)
  if (view?.epoch !== input.epoch || (!fallback && verdict !== 'switch') || block) {
    clearSwitch(ownerId, job)
    useToastStore.getState().show(block ?? '轮次已变化或未成功完成，已取消交接', 'info')
    return
  }
  const finishOwner = state.beginAction(ownerId)
  if (!finishOwner) {
    clearSwitch(ownerId, job)
    return
  }
  const finishSource = pivoted ? state.beginAction(input.sessionId) : undefined
  if (pivoted && !finishSource) {
    finishOwner()
    clearSwitch(ownerId, job)
    useToastStore.getState().show('前段会话正在处理其他操作，已取消交接', 'info')
    return
  }
  const finish = () => {
    finishSource?.()
    finishOwner()
  }
  const sending: HostSwitch = { ...job, phase: 'sending' }
  host.setState({ handoffs: { ...state.handoffs, [ownerId]: sending } })
  let openedPivoted = false
  try {
    const reply = await window.cclinkStudio.codexHostWorkspace.handoff(input)
    if (host.getState().handoffs[ownerId] !== sending) return
    if (!reply.success) {
      if (reply.error.code !== 'HANDOFF_UNKNOWN') {
        clearSwitch(ownerId, sending)
        useToastStore.getState().show(reply.error.message, 'error')
        return
      }
    } else if (matchesHandoff(sending, reply.value)) {
      clearSwitch(ownerId, sending)
      await openHandoffTarget(sending, reply.value)
        .then((opened) => {
          openedPivoted = pivoted && opened
        })
        .catch(() => {
          useToastStore.getState().show('交接已完成，打开新段失败。请刷新项目会话后打开。', 'error')
        })
      return
    }
  } catch {
    /* The RPC may have reached the Host. A read is the only safe retry. */
  } finally {
    finish()
    if (openedPivoted) pruneUnusedEmptyHandoff(ownerId, input.ref)
  }
  if (host.getState().handoffs[ownerId] === sending)
    host.setState((s) => ({
      handoffs: { ...s.handoffs, [ownerId]: { ...sending, phase: 'unknown' } },
    }))
}

function matchesHandoff(job: HostSwitch, target: CodexHostSessionSummary) {
  const { input } = job
  return (
    target.id !== input.sessionId &&
    target.id !== job.fromSessionId &&
    target.harness === input.target &&
    belongsToRef(target, input.ref) &&
    !target.handoffUnavailable &&
    target.handoff?.sourceId === input.sessionId &&
    target.handoff.sourceHarness === job.sourceHarness &&
    target.handoff.boundary === job.boundary
  )
}

async function openHandoffTarget(
  job: HostSwitch,
  target: CodexHostSessionSummary,
): Promise<boolean> {
  const { ref, sessionId: sourceId } = job.input
  const ownerId = job.fromSessionId
  await host.getState().loadWorkspace(ref, true)
  const state = host.getState()
  const entry = codexHostWorkspaceEntry(state, ref)
  const owner = state.views[ownerId]
  const source = state.views[sourceId]
  const listedTarget = entry?.data?.sessions.find((row) => row.id === target.id)
  if (
    !job.current() ||
    !entry?.data?.chatEnabled ||
    entry.error ||
    entry.data.cached ||
    entry.data.listError ||
    state.links[ref.endpointId] !== 'online' ||
    !owner ||
    owner.epoch !== job.ownerEpoch ||
    owner.turns.at(-1)?.id !== job.ownerTurnId ||
    owner.activeTurnId ||
    owner.interactions.length ||
    (ownerId !== sourceId &&
      (!onlyUnfinishedTurns(owner) ||
        owner.session.handoffUnavailable ||
        entry.data.sessions.find((row) => row.id === ownerId)?.handoff?.sourceId !== sourceId)) ||
    source?.epoch !== job.input.epoch ||
    source.turns.at(-1)?.id !== job.input.turnId ||
    source.turns[job.boundary - 1]?.id !== job.input.completedTurnId ||
    source.turns[job.boundary - 1]?.state !== 'completed' ||
    !codexHostTabSession(state, ref, ownerId) ||
    !codexHostTabSession(state, ref, sourceId) ||
    state.drafts[ownerId] !== job.draft ||
    !listedTarget ||
    !matchesHandoff(job, listedTarget) ||
    !codexHostTabSession(state, ref, target.id)
  ) {
    useToastStore.getState().show('交接已完成，请在项目会话中打开新段。原稿保留在原段。', 'info')
    return false
  }
  const pivoted = ownerId !== sourceId
  const includeLastUser = pivoted && (state.views[ownerId]?.turns.length ?? 0) > 0
  transferDraftBetweenSegments(ownerId, target.id, job.draft, includeLastUser, pivoted)
  job.open(target.id)
  return true
}

export async function reconcileHostSwitch(
  ownerId: string,
  current: () => boolean,
  open: (id: string) => void,
) {
  const s = host.getState()
  const job = s.handoffs[ownerId]
  if (job?.phase !== 'unknown' || !current()) return
  const pivoted = job.fromSessionId !== job.input.sessionId
  const finishOwner = s.beginAction(ownerId)
  if (!finishOwner) return
  const finishSource = pivoted ? s.beginAction(job.input.sessionId) : undefined
  if (pivoted && !finishSource) {
    finishOwner()
    useToastStore.getState().show('前段会话正在处理其他操作，请稍后再核对', 'info')
    return
  }
  const finish = () => {
    finishSource?.()
    finishOwner()
  }
  let openedPivoted = false
  try {
    const result = await window.cclinkStudio.codexHostWorkspace.reconcileHandoff({
      sessionId: job.input.sessionId,
    })
    if (host.getState().handoffs[ownerId] !== job) return
    if (!result.success) throw Error(result.error.message)
    if (!result.value.every((row) => matchesHandoff(job, row)))
      throw Error('交接来源或交接点不匹配，请刷新后重新核对')
    if (!result.value.length) throw Error('尚未找到匹配的目标，请稍后核对，未再次创建')
    clearSwitch(ownerId, job)
    if (
      result.value.length === 1 &&
      current() &&
      window.confirm('已找到同一来源和交接点的目标，打开该段？')
    ) {
      const opened = await openHandoffTarget({ ...job, current, open }, result.value[0]!)
      openedPivoted = pivoted && opened
    } else {
      await s.loadWorkspace(job.input.ref, true)
      if (current() && result.value.length > 1) {
        const candidates = result.value.map(
          (row, i) => i + 1 + '. ' + row.title + ' · ' + row.id.slice(-8),
        )
        window.alert(
          '找到多个匹配段，未自动打开。请在项目会话中核对分支。\n' + candidates.join('\n'),
        )
      }
    }
  } catch (e) {
    useToastStore.getState().show(e instanceof Error ? e.message : '核对失败', 'error')
  } finally {
    finish()
    if (openedPivoted) pruneUnusedEmptyHandoff(ownerId, job.input.ref)
  }
}

// A rejected IPC promise is different from a typed refusal returned by the Host.
export class HostReceiptMissing extends Error {}

export async function withHostTerminals<T>(
  key: string,
  workspace: string,
  text: string,
  submitted: string[] | undefined,
  current: () => boolean,
  send: (input: { terminalMounts?: string[] }) => Promise<T>,
  manual = true,
) {
  const saving = checkpointRemoteSend('codexhost', key, manual)
  if (saving) {
    await saving
    if (!current()) throw Error('工作空间已切换，请返回原会话后继续')
  }
  const mounted = allowedTerminalMounts(key, submitted)
  const problem = remoteReferenceError(text, mounted, workspace, 'codexhost')
  if (problem) throw Error(problem)
  const verified = remoteDispatchGuard(workspace, key.startsWith('new:') ? '' : key)
  if (verified && !verified()) throw Error('正在核对专属会话，请核对后重试')
  const access = await inlineTerminalGrants(
    text,
    key,
    key.startsWith('new:') ? 'pending-remote' : key,
    mounted,
    current,
  )
  try {
    if (verified && (!verified() || !current())) throw Error('专属会话已切换，请核对后重试')
    const keys = [
      ...new Set([
        ...terminalMountKeys(allowedTerminalMounts(key, submitted)),
        ...access.grants.values(),
      ]),
    ]
    try {
      return await send(withTerminals(keys))
    } catch {
      throw new HostReceiptMissing('未收到远程发送回执，请核对原会话')
    }
  } finally {
    await access.release()
  }
}
