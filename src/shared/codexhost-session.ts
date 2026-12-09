/**
 * Renderer-safe shapes of CodexHost conversations inside a remote workspace (ADR 0045 §3).
 *
 * CodexHost owns the conversation; Studio keeps only an index of the sessions it created and
 * shows projections of CodexHost snapshots. Never tokens, scope Threads or raw protocol bodies.
 */

/** Explicit remote conversation allowlist, independent of Studio and Bot runtimes. */
export const CODEXHOST_SESSION_HARNESSES = ['codex', 'antigravity', 'claude-code'] as const
export type CodexHostSessionHarness = (typeof CODEXHOST_SESSION_HARNESSES)[number]

export const CODEXHOST_HARNESS_LABEL: Record<CodexHostSessionHarness, string> = {
  codex: 'Codex',
  antigravity: 'agy',
  'claude-code': 'Claude Code',
}

/** Event-stream connection to one computer. */
export type CodexHostLinkState =
  | 'idle'
  | 'connecting'
  | 'online'
  | 'reconnecting'
  | 'offline'
  | 'auth-failed'

export interface CodexHostSessionSummary {
  /** The CodexHost Thread id. */
  id: string
  machineId: string
  workspacePath: string
  title: string
  harness: CodexHostSessionHarness
  createdAt: number
  updatedAt: number
}

export interface CodexHostWorkspaceSessions {
  remoteHost?: string
  claudeReady?: boolean
  machineName: string
  /** Studio-side gate: the user confirmed the whole-computer risk for chatting on this machine. */
  chatEnabled: boolean
  link: CodexHostLinkState
  sessions: CodexHostSessionSummary[]
}

export type CodexHostTurnState =
  | 'running'
  | 'waiting-question'
  | 'waiting-approval'
  | 'stopping'
  | 'completed'
  | 'interrupted'
  | 'failed'
  /** Ended, but CodexHost cannot tell how (never shown as success). */
  | 'unknown'

/** Why a turn was interrupted, when Studio knows it. */
export type CodexHostInterruptReason = 'stopped' | 'denied' | 'host-restart'

export type CodexHostItemView =
  | { kind: 'user'; id: string; text: string }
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
  | { kind: 'other'; id: string; label: string }

export interface CodexHostTurnView {
  id: string
  state: CodexHostTurnState
  interruptReason?: CodexHostInterruptReason
  error?: string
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
export interface CodexHostInteractionView {
  epoch?: string
  requestId: string
  turnId?: string
  title: string
  description: string
  /** Empty when this question requires the Host Web interface. */
  questions?: CodexHostQuestion[]
  actionIdSchema?: boolean
  native: boolean
  actions: CodexHostInteractionAction[]
}

export interface CodexHostSessionView {
  epoch?: string
  session: CodexHostSessionSummary
  link: CodexHostLinkState
  turns: CodexHostTurnView[]
  interactions: CodexHostInteractionView[]
  activeTurnId?: string
  /** The Thread no longer exists on that computer. */
  removed?: boolean
}

/** Main → renderer: something changed; re-read what is shown. Never content. */
export interface CodexHostSessionChangedEvent {
  machineId: string
  link: CodexHostLinkState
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
    'online',
    'reconnecting',
    'offline',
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
  }
}
