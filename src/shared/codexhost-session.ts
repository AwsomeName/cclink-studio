/**
 * Renderer-safe shapes of CodexHost conversations inside a remote workspace (ADR 0045 §3).
 *
 * CodexHost owns the conversations and their list (ADR 0058); Studio keeps a cache, marks the
 * sessions it created, and shows projections. Never tokens, scope Threads or raw protocol bodies.
 */

import { MAX_AGENT_MESSAGE_LENGTH } from './agent-protocol'

export const MAX_CODEXHOST_MESSAGE_LENGTH = MAX_AGENT_MESSAGE_LENGTH
export const MAX_CODEXHOST_TERMINAL_MOUNTS = 8
/** Pinned sessions one list request may name. */
export const MAX_PINNED_SESSIONS = 200
export const HARNESS_ID_PATTERN = /^(?=.{1,128}$)[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u
export type CodexHostSessionHarness = string

export type CodexHostModelServiceTier = 'priority' | 'ultrafast'

export interface CodexHostModelRef {
  id: string
  serviceTier?: CodexHostModelServiceTier
}

const CODEXHOST_CONTROL_CHAR = /[\x00-\x1f\x7f]/

/** Formats a CodexHost ModelRef using the Host's canonical string form (`id` or `id tier`). */
export function formatCodexHostModelRef(ref: CodexHostModelRef): string {
  return ref.serviceTier ? `${ref.id} ${ref.serviceTier}` : ref.id
}

/** Parses either a canonical CodexHost model string (`id` / `id priority` / `id ultrafast`) or `{ id, serviceTier? }`. */
export function parseCodexHostModelRef(value: unknown): CodexHostModelRef | null {
  let rawId: unknown
  let tier: unknown
  if (typeof value === 'string') {
    if (value.length > 144 || CODEXHOST_CONTROL_CHAR.test(value)) return null
    const parts = value.trim().split(/ +/)
    if (parts.length > 2) return null
    ;[rawId, tier] = parts
  } else if (value && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>
    rawId = record['id']
    tier = record['serviceTier']
  }
  if (typeof rawId !== 'string' || CODEXHOST_CONTROL_CHAR.test(rawId)) return null
  const id = rawId.trim()
  // Embedded whitespace would change the meaning of the ref after a string round trip.
  if (!id || id.length > 128 || /\s/u.test(id) || id.startsWith('codexhost/plugin-v1@')) return null
  if (tier === undefined) return { id }
  if (tier === 'priority' || tier === 'ultrafast') return { id, serviceTier: tier }
  return null
}

export interface CodexHostHarnessOption {
  id: string
  name: string
  ready: boolean
  reason?: string
  fork?: boolean
  verified: boolean
}

export function clipCodexHostText(value: string, max = 64_000): string {
  return value.length > max ? `${value.slice(0, max)}…` : value
}

export const NATIVE_CODEX_OPTION: Readonly<CodexHostHarnessOption> = {
  id: 'codex',
  name: 'Codex',
  ready: true,
  verified: true,
}

export const CODEXHOST_HARNESS_LABEL: Record<CodexHostSessionHarness, string> = {
  codex: 'Codex',
  antigravity: 'agy',
  'claude-code': 'Claude Code',
}

/** Event-stream connection to one computer. */
export type CodexHostLinkState =
  | 'idle'
  | 'connecting'
  | 'checking'
  | 'online'
  | 'reconnecting'
  | 'offline'
  | 'incompatible'
  | 'identity-mismatch'
  | 'auth-failed'

// A read-only RPC check leaves the event stream and its subscriptions intact.
export function hasCodexHostStream(link: CodexHostLinkState | undefined): boolean {
  return link === 'online' || link === 'checking'
}

export type CodexHostSessionOrigin = 'codex-desktop' | 'codexhost' | 'studio' | 'other'

export const CODEXHOST_ORIGIN_LABEL: Record<CodexHostSessionOrigin, string> = {
  'codex-desktop': 'Codex Desktop',
  codexhost: 'CodexHost',
  studio: 'CCLink Studio',
  other: '其他客户端',
}

/** Only scoped IDs and counters cross IPC. The Host's preview is private. */
export interface CodexHostHandoff {
  sourceId: string
  sourceHarness: string
  boundary: number
  included: number
  omitted: number
  createdAt: number
}

/** Who gave this session its task, as that computer records it (`codexhost delegate`). */
export interface CodexHostDelegation {
  /** Scoped id of the parent; it may be archived, or older than the loaded pages. */
  parentId?: string
  /** An external client without a parent Thread, for Hosts that report one. */
  client?: string
}

export interface CodexHostHistoryPage {
  turns: CodexHostTurnView[]
  before?: number
}

export interface CodexHostSessionSummary {
  /** Host edge, scoped to this workspace. Only Studio-created forks have turn anchors. */
  branch?: { sourceId: string; turnId?: string; boundaryTurnId?: string }
  handoff?: CodexHostHandoff
  handoffUnavailable?: boolean
  /** A verified edge whose predecessor the Host explicitly reports as deleted. */
  handoffSourceDeleted?: true
  /** Created as a child by Studio. Independent of the Host thread tree. */
  studioDelegated?: true
  delegation?: CodexHostDelegation
  /** Name of the managed git worktree a delegated session works in, never its path. */
  worktree?: string
  /** Opaque Studio session id at the IPC boundary. The Host adapter retains the raw Thread id. */
  id: string
  machineId: string
  workspacePath: string
  title: string
  harnessName?: string
  harness: CodexHostSessionHarness
  /** Client that created the Thread, as that computer reports it. */
  origin?: CodexHostSessionOrigin
  createdAt: number
  updatedAt: number
  /** Studio-only note, archive mark and read cursor; the Thread on that computer is untouched. */
  annotation?: string
  archivedAt?: number
  /** Latest completed turn viewed in Studio (`''` = tracked, nothing viewed yet). */
  seenTurnId?: string
}

export interface CodexHostWorkspaceSessions {
  canHandoff?: boolean
  remoteHost?: string
  harnesses?: CodexHostHarnessOption[]
  machineName: string
  /** Studio-side gate: the user confirmed the whole-computer risk for chatting on this machine. */
  chatEnabled: boolean
  link: CodexHostLinkState
  /** User Threads of this project on that computer, whichever client created them. */
  sessions: CodexHostSessionSummary[]
  /** Older sessions can be loaded with `more`. */
  hasMore?: boolean
  /** Shown from the last sync; that computer has not confirmed it yet. */
  cached?: boolean
  /** Why the list could not be read from that computer. */
  listError?: string
}

export type CodexHostTurnState =
  | 'running'
  /** Started by another client (e.g. Codex Desktop) that CodexHost cannot observe. */
  | 'running-elsewhere'
  | 'waiting-question'
  | 'waiting-approval'
  | 'stopping'
  | 'completed'
  | 'interrupted'
  | 'failed'
  /** Ended, but CodexHost cannot tell how (never shown as success). */
  | 'unknown'

export const isCodexHostTurnRunning = (state?: CodexHostTurnState) =>
  state !== undefined &&
  ['running', 'running-elsewhere', 'waiting-question', 'waiting-approval', 'stopping'].includes(
    state,
  )

export function managesCodexHostApproval(view: CodexHostSessionView) {
  return view.approval?.mode === 'full' && !view.approval.protected
}

/** Why a turn was interrupted, when Studio knows it. */
export type CodexHostInterruptReason = 'stopped' | 'denied' | 'host-restart'

export type CodexHostItemView =
  | { kind: 'user'; id: string; text: string; images?: number; imageAssetIds?: (string | null)[] }
  | { kind: 'assistant'; id: string; text: string }
  | {
      kind: 'command'
      id: string
      command: string
      status: string
      exitCode?: number
      output?: string
    }
  | { kind: 'file-change'; id: string; paths: string[]; status: string }
  | { kind: 'reasoning'; id: string; text: string }
  /** Any other step of the AI; `status` only when that computer reports one. */
  | { kind: 'other'; id: string; label: string; detail?: string; status?: string }

export interface CodexHostTurnView {
  id: string
  state: CodexHostTurnState
  startedAt?: number
  interruptReason?: CodexHostInterruptReason
  error?: string
  quota?: 'exhausted' | 'review'
  /** Too much to read in full: steps, and messages the user added mid-turn, are left out. */
  summaryOnly?: boolean
  items: CodexHostItemView[]
}

export interface CodexHostInteractionAction {
  id: string
  label: string
  effect: string
  /** Native Codex `cancel`: answering with it interrupts the whole turn, not just this step. */
  stopsTurn: boolean
}

export interface CodexHostQuestion {
  id: string
  prompt: string
  choices: string[]
  multiple: boolean
  freeText: boolean
  optional: boolean
}
/** Host JSON-RPC IDs are opaque. A number and its decimal string are different requests. */
export type CodexHostRequestId = string | number

export interface CodexHostInteractionView {
  epoch?: string
  requestId: CodexHostRequestId
  turnId?: string
  title: string
  description: string
  /** Empty when this question requires the Host Web interface. */
  questions?: CodexHostQuestion[]
  actionIdSchema?: boolean
  native: boolean
  actions: CodexHostInteractionAction[]
}

export interface CodexHostDelivery {
  /** Set only when a unique user item in the snapshot matches this client message ID. */
  turnId?: string
  messageId: string
  state: 'unknown' | 'accepted'
}

export interface CodexHostSessionView {
  forkBlock?: 'protected' | 'unsupported'
  fork?: boolean
  historyIncomplete?: boolean
  delivery?: CodexHostDelivery
  approval?: { mode: string; owned: boolean; outcome: string; notice?: string; protected?: boolean }
  epoch?: string
  /** Effective model reported by CodexHost snapshot configuration (`id` or `id tier`). */
  effectiveModel?: string
  /** Human-readable resolved model label reported by CodexHost snapshot configuration. */
  resolvedModelLabel?: string
  /** Context window of this Thread, when its Host reports one. */
  contextUsage?: import('./agent-protocol').AgentContextUsageSnapshot
  session: CodexHostSessionSummary
  link: CodexHostLinkState
  turns: CodexHostTurnView[]
  interactions: CodexHostInteractionView[]
  activeTurnId?: string
  /** The Thread no longer exists on that computer. */
  removed?: boolean
  /** Explicit missing-thread response, unlike a temporarily unloaded thread. */
  threadDeleted?: true
}

/** Main → renderer: something changed; re-read what is shown. Never content. */
export interface CodexHostSessionChangedEvent {
  machineId: string
  link: CodexHostLinkState
  /** The provider invalidated its file scopes after a reset or a reconnect. */
  refreshFiles?: boolean
  /** During rapid drops, refresh the selected conversation before background files and lists. */
  deferBackground?: boolean
  localOffline?: boolean
  /** Only present during a scheduled backoff. */
  retryAt?: number
  rateLimited?: boolean
  /** Streamed content/progress change of already-listed threads: lists do not need to re-read. */
  contentOnly?: boolean
  /** State transition (approval, turn start/completion) that even background sessions should read promptly. */
  urgent?: boolean
  /** Sessions whose CodexHost state changed; `all` after a reconnect with reset. */
  sessionIds: string[] | 'all'
}

export function parseCodexHostSessionChangedEvent(
  value: unknown,
): CodexHostSessionChangedEvent | null {
  if (!value || typeof value !== 'object') return null
  const event = value as Record<string, unknown>
  const links: CodexHostLinkState[] = [
    'idle',
    'connecting',
    'checking',
    'online',
    'reconnecting',
    'offline',
    'incompatible',
    'identity-mismatch',
    'auth-failed',
  ]
  if (typeof event['machineId'] !== 'string') return null
  if (!links.includes(event['link'] as CodexHostLinkState)) return null
  const ids = event['sessionIds']
  if (ids !== 'all' && !(Array.isArray(ids) && ids.every((id) => typeof id === 'string'))) {
    return null
  }
  return {
    machineId: event['machineId'],
    link: event['link'] as CodexHostLinkState,
    sessionIds: ids as string[] | 'all',
    ...(typeof event['retryAt'] === 'number' && Number.isFinite(event['retryAt'])
      ? { retryAt: event['retryAt'] }
      : {}),
    ...(hasCodexHostStream(event['link'] as CodexHostLinkState) && event['refreshFiles'] === true
      ? { refreshFiles: true }
      : {}),
    ...(event['deferBackground'] === true ? { deferBackground: true } : {}),
    ...(event['localOffline'] === true ? { localOffline: true } : {}),
    ...(event['rateLimited'] === true ? { rateLimited: true } : {}),
    ...(event['contentOnly'] === true ? { contentOnly: true } : {}),
    ...(event['urgent'] === true ? { urgent: true } : {}),
  }
}

/**
 * Remote runtimes that may receive images. Codex takes them natively; CodexHost hands the others
 * a file it saved under the remote `~/.codex/attachments`, which they may ask approval to read.
 */
export const CODEXHOST_IMAGE_HARNESSES: readonly string[] = ['codex', 'antigravity', 'claude-code']
