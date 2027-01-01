import type {
  CapabilityBinding,
  RemoteCapabilityContextPort,
} from '../../shared/custom-capability/capability-prompt'
import { branchTitle } from '../../shared/conversation-branch'
import {
  branchHistory,
  forkErrors,
  forkParams,
  throughReply,
  verifyForkConfiguration,
  verifyForkHistory,
} from './codexhost-branch'
import { isDeepStrictEqual } from 'node:util'
import type { AgentModelCatalog, AgentRuntimeModelOption } from '../../shared/agent-model'
import { agyModelPool } from '../agent-core/backends/agy-backend'
import {
  prepareRemotePrompt,
  withRemoteArtifactHint,
  publishSuggestion,
  type RemoteSuggestionSource,
  type PromptSuggestionTarget,
} from '../agent-core/backends/prompt-suggestion'
import { recordMainDiagnosticLog } from '../diagnostics/main-diagnostic-log'
import { codexHostContextUsage } from './codexhost-context-usage'
import { handoffOf, historyPage, inspectHandoff } from './codexhost-handoff'
import { inspectCodexHostHarness } from './codexhost-probe'
import type { CodexHostRoutes } from './codexhost-routes'
import {
  decideCodexHostStreamEvent,
  readCodexHostEventLine,
  type CodexHostStreamDecision,
} from './codexhost-stream-events'
import { CodexHostRetry } from './codexhost-retry'
import type { CodexHostSessionNotifications } from './codexhost-session-notifications'
import { sessionKey } from './codexhost-session-key'
import type { ParsedNewSessionAction } from '../agent-core/backends/session-open-protocol'
import type { PermissionMode } from '../../shared/settings-constants'
import type {
  RemoteTurnRequest,
  RemoteToolAuthorizationPlan,
} from '../agent-core/tools/agent-tool-authorization-broker'
import { homeCommand, matchesHomeCommand } from './codexhost-home'
import { approvalIdentity, hostOperation, fingerprint } from './codexhost-approval'
import { TurnSupplements, steerParams } from '../agent-core/turn-supplements'
import { MAX_SUPPLEMENT_LENGTH } from '../../shared/agent-protocol'
import type {
  CodexHostBranchInput,
  CodexHostHandoffInput,
  CodexHostHistoryInput,
  CodexHostResponseInput,
  CodexHostSendReceipt,
  CodexHostSteerInput,
  CodexHostStopInput,
  CodexHostSteerResult,
  CodexHostReviewInput,
} from '../../shared/ipc/codexhost-workspace'
import { randomUUID } from 'node:crypto'
import { messageSummary } from '../../shared/message-parts'
import {
  CODEXHOST_HARNESS_LABEL,
  MAX_CODEXHOST_MESSAGE_LENGTH as MAX_MESSAGE_CHARS,
  CODEXHOST_IMAGE_HARNESSES,
  HARNESS_ID_PATTERN,
  NATIVE_CODEX_OPTION,
  formatCodexHostModelRef,
  parseCodexHostModelRef,
  type CodexHostHarnessOption,
  type CodexHostInteractionView,
  type CodexHostModelRef,
  type CodexHostRequestId,
  type CodexHostDelivery,
  type CodexHostInterruptReason,
  hasCodexHostStream,
  type CodexHostLinkState,
  type CodexHostSessionChangedEvent,
  type CodexHostSessionHarness,
  type CodexHostSessionSummary,
  type CodexHostSessionView,
  type CodexHostWorkspaceSessions,
} from '../../shared/codexhost-session'
import type { TransientImageAttachment } from '../../shared/image-attachment'
import {
  remoteWorkspaceRef,
  workspaceRefKey,
  type RemoteWorkspaceRef,
} from '../../shared/workspace-ref'
import {
  CODEXHOST_REQUEST_TIMEOUT_MS,
  CodexHostClient,
  CodexHostIdentityError,
  verifyCodexHostRpc,
  CodexHostError,
  networkCodeOf,
  record,
  text,
  type CodexHostEventCursor,
  type CodexHostClientOptions,
} from './codexhost-client'
import { RelayFailure } from './relay-v2-transport'
import type { CodexHostConnection } from './codexhost-connection-store'
import type { CodexHostConnections } from './codexhost-remote-provider'
import { parseCodexHostOrigin } from './codexhost-origin'
import { SnapshotTurns, knownTurns, restoreTurns } from './codexhost-snapshot-turns'
import { CodexHostMessageImages } from './codexhost-message-images'
import {
  liveApprovalTurn,
  projectSnapshot,
  withTerminalContext,
} from './codexhost-session-projection'
import type { CodexHostSessionStore } from './codexhost-session-store'
import { RECENT_TURNS, readOlderTurns, readTurnPage } from './codexhost-turn-history'
import {
  CodexHostThreadDirectory,
  isUserThread,
  threadDeleted,
  UNTITLED_SESSION,
  type CodexHostThreadList,
} from './codexhost-thread-directory'

/**
 * Conversations of CodexHost remote workspaces (ADR 0045 §3, §6, §7; ADR 0058).
 *
 * CodexHost is the source of truth: the list is that computer's own Threads of the project,
 * whichever client created them. This service marks the ones Studio created, gates every method that makes an AI run behind the per-machine chat switch, and watches the
 * Host's change notifications so the renderer re-reads what changed (Web edits included).
 * Tokens stay here. Quitting Studio never interrupts a remote turn.
 */

/** Without events for this long, the stream is considered stuck and reopened. */
const STREAM_IDLE_MS = 90_000
/** Reconnecting this long without success shows the machine as offline. */
const OFFLINE_AFTER_MS = 15_000
const STABLE_MS = 60_000
/** Older turns can be reused while the snapshot window and its cursor stay the same. */
const HISTORY_TTL_MS = 5 * 60_000
/** A session Studio just created may take this long to show up in the Host's list. */
const LISTING_GRACE_MS = 120_000
/** Coalesce high-frequency streaming deltas per machine so renderer IPC is not flooded. */
const CONTENT_NOTIFY_MS = 100
/** Coalesce repeated in-band same-epoch lag resets so recovery does not self-amplify. */
const LAG_RESET_NOTIFY_MS = 1500
/** An unfinished turn this fresh is taken for one running in another client, not a dead one. */
const ELSEWHERE_MS = 30 * 60_000
/** Codex modes that stay inside a sandbox; any other may act without asking. */
const CONFINED_MODES = new Set([':read-only', ':workspace'])

export interface CodexHostSessionServiceOptions {
  notifications?: CodexHostSessionNotifications
  bindTerminalMounts?: (keys: string[], conversationId: string, ref: RemoteWorkspaceRef) => void
  terminalContext?: (
    keys: string[],
    conversationId: string,
    ref: RemoteWorkspaceRef,
  ) => readonly { output: string }[]
  routes?: CodexHostRoutes
  capabilities?: RemoteCapabilityContextPort
  promptSuggestion?: RemoteSuggestionSource
  onNewSessionAction?: (event: {
    workspaceKey: string
    sourceConversationId: string
    action: ParsedNewSessionAction
    permissionMode: PermissionMode
  }) => void
  permissionMode?: () => PermissionMode | undefined
  authorize?: (input: RemoteTurnRequest) => Promise<RemoteToolAuthorizationPlan>
  connections: CodexHostConnections
  store: CodexHostSessionStore
  /** Where the last known remote lists are kept for offline use; omitted: memory only. */
  userDataPath?: string
  emit: (event: CodexHostSessionChangedEvent) => void
  createClient?: (
    connection: CodexHostConnection,
    onHostFailure: NonNullable<CodexHostClientOptions['onHostFailure']>,
  ) => CodexHostClient
  invalidateFileAccess?: (machineId: string) => void
  onChatDisabled?: (machineId: string) => void
  onTurnSettled?: (machineId: string, workspacePaths: string[]) => void
  networkOnline?: () => boolean
  onResume?: (wake: () => void) => () => void
  random?: () => number
  now?: () => number
}

interface MachineLink {
  selecting?: boolean
  replayThrough?: CodexHostEventCursor
  probe?: Promise<void>
  lastDisconnect?: string
  lastSend?: string
  lastManual?: number
  localOffline?: boolean
  resets?: number
  lagResets?: number
  handoffReady?: boolean
  handoffConnection?: Pick<CodexHostConnection, 'origin' | 'token' | 'studioPeer'>
  handoffScope?: AbortController
  supportsKnownTurns?: boolean
  usageUnsupported?: boolean
  recent?: SnapshotTurns
  steady?: boolean
  deferBackground?: boolean
  attempt?: AbortController
  retries: number
  state: CodexHostLinkState
  controller: AbortController
  cursor?: CodexHostEventCursor
  retryNow?: () => void
  retryAt?: number
  rateLimited?: boolean
  offlineTimer?: ReturnType<typeof setTimeout>
  timer?: ReturnType<typeof setTimeout>
  contentNotifyTimer?: ReturnType<typeof setTimeout>
  contentNotifyIds?: Set<string>
  lagResyncTimer?: ReturnType<typeof setTimeout>
  lagResyncPending?: boolean
}

interface OwnedTurn {
  suggestion?: PromptSuggestionTarget
  allowNewSession?: boolean
  workspaceKey?: string
  id: string
  epoch?: string
  machineId: string
  workspacePath: string
  mode: PermissionMode
  messages: string[]
  controller: AbortController
  replies: Map<CodexHostRequestId, { digest: string; result: Promise<boolean>; remaining?: number }>
  /** Reads started before this turn was bound; only a later one can prove that it is gone. */
  boundAtRead: number
  /** A snapshot has shown this turn running. */
  seen?: boolean
}

interface SessionRuntime {
  delivery?: CodexHostDelivery
  pendingImages?: ReturnType<CodexHostMessageImages['submitted']>
  unresolvedHandoff?: {
    input: CodexHostHandoffInput
    previous: Set<string>
    checked: Map<string, CodexHostSessionSummary['handoff']>
    checkedScope?: AbortController
    targetId?: string
    receipt?: CodexHostSessionSummary['handoff']
    checkReadiness?: boolean
    boundary: number
  }
  turnRevision?: number
  switchingModel?: boolean
  submitting?: boolean
  home?: { command: string; turnId?: string }
  history?: {
    epoch: string
    cursor: string
    windowIds: string
    until: number
    pages: Promise<Record<string, unknown>[]>
  }
  /** Turn that was active at `epoch`; a new epoch interrupts it (Host restart). */
  activeTurn?: { id: string; epoch: string; mode?: PermissionMode }
  hasPendingWork?: boolean
  supplements?: {
    turnId: string
    epoch: string
    pending?: boolean
    receipts: TurnSupplements<CodexHostSteerResult>
  }
  reasons: Map<string, CodexHostInterruptReason>
  stopping: Set<string>
  confirmedStop?: string
  /** A turn another client is probably running: looked at again on every poll. */
  elsewhere?: string
  /** The user accepted that this session's AI may act without asking (this run of Studio). */
  unattendedAccepted?: boolean
  /** The user sent a message here in this run of Studio; false for a read-only review. */
  participated?: boolean
  /** Turns started here, plus follow-up turns covered by full access (ADR 0080). */
  starting?: Promise<unknown>
  automaticTurn?: OwnedTurn
  approval?: CodexHostSessionView['approval']
  refresh?: ReturnType<typeof setTimeout>
  notificationRevision?: number
  retrying?: boolean
  recovery?: { key: string; reads: number }
  refreshRevision: number
  readsStarted: number
  readsLanded: number
  generation?: number
  contextUsage?: CodexHostSessionView['contextUsage']
  readingUsage?: boolean
}

export class CodexHostSessionError extends Error {
  constructor(
    readonly code:
      | 'CHAT_DISABLED'
      | 'NOT_FOUND'
      | 'OFFLINE'
      | 'STALE'
      | 'FAILED'
      | 'HOME_UNCONFIRMED'
      | 'DELIVERY_UNKNOWN'
      | 'THREAD_UNKNOWN'
      | 'HANDOFF_UNKNOWN'
      /** A turn is running: CodexHost would merge the message into it. */
      | 'BUSY'
      /** Another program on that computer holds the Thread open for writing. */
      | 'BUSY_ELSEWHERE'
      /** The session's permission lets the AI act without asking; the user has to accept. */
      | 'UNATTENDED',
    message: string,
    readonly delivery?: { createdSessionId?: string; pendingMessageId?: string },
    /** Main-process only. An earlier lost receipt blocked this call before submission. */
    readonly previousDeliveryUnknown = false,
  ) {
    super(message)
  }
}

// Stage names are constants. Never include Host replies, thread IDs or exception text.
async function handoffStage<T>(
  stage: string,
  action: () => Promise<T>,
  classify?: (value: T) => 'ok' | 'unavailable' | 'mismatch',
): Promise<T> {
  const start = performance.now()
  let result = 'ok'
  try {
    const value = await action()
    result = classify?.(value) ?? 'ok'
    return value
  } catch (error) {
    result =
      error instanceof CodexHostSessionError || error instanceof CodexHostError
        ? error.code
        : 'error'
    throw error
  } finally {
    recordMainDiagnosticLog('info', [
      '[CodexHost handoff]',
      { stage, result, durationMs: Math.round(performance.now() - start) },
    ])
  }
}

export class CodexHostSessionService {
  private readonly links = new Map<string, MachineLink>()
  private readonly runtimes = new Map<string, SessionRuntime>()
  private readonly directory: CodexHostThreadDirectory
  /** File, directory and conversation calls all report a broken Web → Host channel here. */
  readonly createClient = (connection: CodexHostConnection): CodexHostClient => {
    if (connection.routePending) throw new CodexHostError('unreachable', '正在检查已保存的连接地址')
    const attempt = this.links.get(connection.id)?.attempt
    const onHostFailure: CodexHostClientOptions['onHostFailure'] = (failure) => {
      if (!attempt || attempt.signal.aborted) return
      if (['auth', 'local-token-rejected', 'rate-limited'].includes(failure.code))
        attempt.abort(failure)
      else if (failure.code === 'not-ready') this.disconnectAttempt(connection.id, attempt)
      else if (!connection.studioPeer && !this.links.get(connection.id)?.probe)
        void this.recheckRpc(connection.id, attempt, client)
    }
    const client: CodexHostClient =
      this.options.createClient?.(connection, onHostFailure) ??
      new CodexHostClient({ ...connection, onHostFailure })
    return client
  }

  /** Manual picker and settings reads share the watched machine's checks and cooldown. */
  canProbe(machineId: string) {
    const link = this.links.get(machineId)
    return !link || link.state === 'online'
  }

  async verifyProjects(connection: CodexHostConnection) {
    this.checkAccess(connection.id)
    const link = this.links.get(connection.id)
    const client = this.createClient(connection)
    if (!link) return verifyCodexHostRpc(client)
    if (!link.attempt || link.attempt.signal.aborted || !hasCodexHostStream(link.state))
      throw new CodexHostError('not-ready', '正在恢复连接，请稍后刷新')
    const attempt = link.attempt
    try {
      await this.probe(link, client, attempt)
      if (attempt.signal.aborted) throw new CodexHostError('cancelled', '连接已变化')
    } catch (error) {
      if (
        error instanceof CodexHostError &&
        (error.code === 'timeout' || error.code === 'unreachable')
      )
        attempt.abort(error)
      throw error
    }
  }

  private probe(link: MachineLink, client: CodexHostClient, attempt: AbortController) {
    return (link.probe ??= verifyCodexHostRpc(client, attempt.signal).finally(() => {
      if (link.attempt === attempt) link.probe = undefined
    }))
  }

  // A slow snapshot alone is not a disconnect. Confirm with the same read-only
  // handshake as runLink, once per stream even if several requests fail together.
  private async recheckRpc(machineId: string, attempt: AbortController, client: CodexHostClient) {
    const link = this.links.get(machineId)
    if (link?.attempt !== attempt || attempt.signal.aborted || link.state !== 'online') return
    this.setLinkState(machineId, link, 'checking', [])
    try {
      await this.probe(link, client, attempt)
      if (link.attempt === attempt && !attempt.signal.aborted)
        this.setLinkState(machineId, link, 'online', [])
    } catch (error) {
      // Let runLink handle auth failures and Retry-After just as on initial connection.
      attempt.abort(error)
    }
  }

  private disconnectAttempt(machineId: string, attempt?: AbortController): void {
    const link = this.links.get(machineId)
    if (attempt && link?.attempt === attempt && hasCodexHostStream(link.state))
      attempt.abort('host-disconnected')
  }

  private readonly now: () => number
  private disposed = false
  private readonly offResume?: () => void
  private readonly images = new CodexHostMessageImages()
  private readonly watchedMachines = new Set<string>()
  private readonly pinnedMachines = new Map<string, number>()
  private readonly subscribers = new Set<(event: CodexHostSessionChangedEvent) => void>()
  /** Threads that emitted a turn or approval event before directory listed or linked them. */
  private readonly pendingFollowUpThreads = new Map<string, Map<string, 'unlisted' | 'unlinked'>>()

  private notifyChange(event: CodexHostSessionChangedEvent): void {
    this.options.emit(event)
    if (!this.subscribers.size) return
    const projected = this.projectEvent(event)
    for (const listener of this.subscribers) {
      try {
        listener(projected)
      } catch {
        /* listener errors must never disturb session event delivery */
      }
    }
  }

  readMessageImage(scope: string, assetId: string) {
    if (this.disposed || !this.runtimes.has(scope)) return
    const session = this.session(scope)
    if (!this.options.connections.get(session.machineId)) return
    return this.images.read(sessionKey(session), assetId)
  }

  constructor(private readonly options: CodexHostSessionServiceOptions) {
    this.now = options.now ?? Date.now
    this.offResume = options.onResume?.(() => {
      for (const [id, link] of this.links) {
        const connection = options.connections.get(id)
        if (
          !connection ||
          connection.studioPeer ||
          parseCodexHostOrigin(connection.origin).kind === 'loopback'
        )
          continue
        if (options.routes?.managed(id)) {
          options.routes.networkChanged(id)
          continue
        }
        if (link.state === 'online' && link.attempt) {
          void this.recheckRpc(id, link.attempt, this.createClient(connection))
        } else if (!link.rateLimited) link.retryNow?.()
      }
    })
    this.directory = new CodexHostThreadDirectory({
      userDataPath: options.userDataPath,
      now: this.now,
      client: (machineId) => this.createClient(this.connection(machineId)),
      hasBranch: (key) => options.store.hasBranch(key),
      worktreeForks: (machine, path) => options.store.worktreeForks(machine, path),
      isHidden: (key) => options.store.isHidden(key),
      // Existing directory reads need cancellation even before capability discovery.
      handoffSignal: (id, purpose) =>
        purpose === 'recheck' || this.handoffAvailable(id)
          ? this.links.get(id)?.handoffScope?.signal
          : undefined,
      reachable: (machineId) =>
        !['reconnecting', 'offline', 'incompatible', 'identity-mismatch', 'auth-failed'].includes(
          this.links.get(machineId)?.state ?? 'idle',
        ),
      changed: (machineId, sessionIds) => {
        this.notifyChange({
          machineId,
          link: this.links.get(machineId)?.state ?? 'idle',
          sessionIds,
        })
        this.scheduleDiscoveredFollowUps(machineId, sessionIds)
      },
      onActive: (row) => {
        const key = sessionKey(row)
        const runtime = this.runtimes.get(key)
        if (
          !runtime?.automaticTurn &&
          !runtime?.hasPendingWork &&
          !runtime?.elsewhere &&
          !this.options.store.isHidden(key) &&
          this.coversFollowUps(row)
        )
          this.schedulePendingRead(key, row.machineId, true)
      },
      alsoPoll: (machineId) =>
        [...this.runtimes]
          .filter(([id, runtime]) => runtime.elsewhere && this.machineOf(id) === machineId)
          .map(([id]) => this.session(id).id),
      describeError: (error) => {
        if (error instanceof CodexHostError && error.code === 'incompatible')
          return '对端 CodexHost 版本过旧，只能显示本机 Studio 创建的会话'
        return error instanceof Error ? error.message : '无法读取远端会话列表'
      },
    })
  }

  /** Most recently active Studio session of a workspace: the first file-scope choice (§4). */
  studioScopeThread(ref: RemoteWorkspaceRef): string | undefined {
    return this.options.store.list(ref.endpointId, ref.path)[0]?.id
  }

  async listWorkspace(
    ref: RemoteWorkspaceRef,
    options: { more?: boolean; pinned?: readonly string[] } = {},
  ): Promise<CodexHostWorkspaceSessions> {
    const connection = this.connection(ref.endpointId)
    const list = options.more
      ? await this.remote(connection, () => this.directory.more(connection.id, ref.path))
      : await this.directory.list(connection.id, ref.path, options.pinned)
    return {
      canHandoff: this.handoffAvailable(connection.id),
      machineName: connection.name,
      ...(parseCodexHostOrigin(connection.origin).kind === 'loopback'
        ? {}
        : {
            remoteHost: connection.studioPeer ? connection.name : new URL(connection.origin).host,
          }),
      chatEnabled: this.options.store.isChatEnabled(connection.id),
      link: this.links.get(connection.id)?.state ?? 'idle',
      sessions: this.mergeSessions(connection.id, ref.path, list).filter(
        (row) => row.annotation !== 'studio:daily-report',
      ),
      hasMore: list.hasMore,
      cached: list.cached,
      ...(list.error ? { listError: list.error } : {}),
    }
  }

  /**
   * That computer decides which sessions exist. Studio's own index only bridges the moment
   * before a new session is listed, and the time the list cannot be read at all.
   */
  private mergeSessions(
    machineId: string,
    path: string,
    list: CodexHostThreadList,
  ): CodexHostSessionSummary[] {
    const { store } = this.options
    const listed = new Set(list.sessions.map((session) => session.id))
    const own = store
      .list(machineId, path)
      .filter(
        (session) =>
          !listed.has(session.id) &&
          (list.cached || this.now() - session.updatedAt < LISTING_GRACE_MS),
      )
    const keyedRows: Array<{ key: string; row: CodexHostSessionSummary }> = []
    for (const session of list.sessions) {
      const key = sessionKey(session)
      if (store.isHidden(key)) continue
      keyedRows.push({ key, row: this.describe(session, key) })
    }
    for (const session of own) {
      keyedRows.push({ key: sessionKey(session), row: { ...session, origin: 'studio' } })
    }
    keyedRows.sort((a, b) => b.row.updatedAt - a.row.updatedAt)
    // Archiving is Studio's own mark. The renderer needs the edge to keep the segments one session.
    const visible = new Map(keyedRows.map(({ key, row }) => [key, row]))
    return keyedRows.map(({ row }) => {
      if (!row.handoff) return row
      const source = visible.get(row.handoff.sourceId)
      // describe() may use a local display label while Host ownership is still unresolved.
      if (source && this.directory.get(row.handoff.sourceId)?.harness === row.handoff.sourceHarness)
        return row
      const deleted =
        !source && !store.isHidden(row.handoff.sourceId) && this.directory.sourceDeleted(row)
      return {
        ...row,
        handoff: undefined,
        handoffUnavailable: true,
        ...(deleted && { handoffSourceDeleted: true as const }),
      }
    })
  }

  /** A listed Thread with what only Studio knows: its own notes, and that it created it. */
  private describe(
    remote: CodexHostSessionSummary,
    key = sessionKey(remote),
  ): CodexHostSessionSummary {
    const own = this.options.store.get(key)
    const sources = this.handoffSources(remote, key)
    let title = remote.title
    if (title === UNTITLED_SESSION) {
      title = own?.title || UNTITLED_SESSION
      for (const source of sources) {
        if (title !== UNTITLED_SESSION) break
        if (this.options.store.isHidden(source)) continue
        const listed = this.directory.get(source)?.title
        title =
          listed && listed !== UNTITLED_SESSION
            ? listed
            : this.options.store.get(source)?.title || UNTITLED_SESSION
      }
    }
    return this.options.store.withNotes(
      {
        ...remote,
        title,
        ...(own ? { origin: 'studio' } : {}),
        ...(own && remote.harness === 'external'
          ? { harness: own.harness, harnessName: own.harnessName }
          : {}),
      },
      sources,
      key,
    )
  }

  /** Earlier segments of the same conversation, nearest first. */
  private handoffSources(session: CodexHostSessionSummary, key = sessionKey(session)): string[] {
    const keys: string[] = []
    const seen = new Set([key])
    let source = session.handoff?.sourceId
    while (source && !seen.has(source)) {
      seen.add(source)
      keys.push(source)
      source = this.directory.get(source)?.handoff?.sourceId
    }
    return keys
  }

  private machineOf(id: string): string | null {
    const candidates = this.owners(id)
    return candidates.length === 1 ? candidates[0]!.machineId : null
  }

  private owners(id: string, machineId?: string) {
    const unique = new Map<string, CodexHostSessionSummary>()
    for (const row of [...this.options.store.matches(id), ...this.directory.matches(id)])
      if (!machineId || row.machineId === machineId) unique.set(sessionKey(row), row)
    return [...unique.values()]
  }

  studioSessionId(machineId: string, id: string) {
    const rows = this.owners(id, machineId)
    if (rows.length !== 1)
      throw new CodexHostSessionError('STALE', '会话所属项目不明确，请重新选择')
    return sessionKey(rows[0]!)
  }

  projectEvent(event: CodexHostSessionChangedEvent): CodexHostSessionChangedEvent {
    const link = this.links.get(event.machineId)
    if (link?.deferBackground && hasCodexHostStream(event.link))
      event = { ...event, deferBackground: true }
    if (link?.localOffline) event = { ...event, localOffline: true }
    if (event.sessionIds === 'all') return event
    const ids = new Set<string>()
    for (const id of event.sessionIds) {
      const rows = this.owners(id, event.machineId)
      if (!rows.length) {
        const { contentOnly: _, urgent: __, ...rest } = event
        return { ...rest, sessionIds: 'all' }
      }
      for (const row of rows) ids.add(sessionKey(row))
    }
    return { ...event, sessionIds: [...ids] }
  }

  linkDiagnostics(machineId: string) {
    const link = this.links.get(machineId)
    return {
      state: link?.state ?? 'idle',
      epoch: link?.cursor?.epoch,
      retries: link?.retries ?? 0,
      lastDisconnect: link?.lastDisconnect,
      lastSend: link?.lastSend,
      resets: link?.resets ?? 0,
      lagResets: link?.lagResets ?? 0,
      sessions: this.directory.diagnostics(machineId),
    }
  }

  private async discover(
    machineId: string,
    selectedId?: string,
    refresh: boolean | 'if-needed' = false,
    signal?: AbortSignal,
    check?: () => void,
  ) {
    const connection = this.connection(machineId)
    const client = this.createClient(connection)
    check?.()
    const { plugins } = record(
      await this.remote(connection, () =>
        client.call('codexhost/harness/plugins/list', {}, { signal }),
      ),
    )
    check?.()
    const names = new Map([['codex', 'Codex']])
    for (const plugin of Array.isArray(plugins) ? plugins : []) {
      const { id, name, kind } = record(plugin)
      if (names.size >= 129) break
      if (
        typeof id !== 'string' ||
        !HARNESS_ID_PATTERN.test(id) ||
        kind !== undefined ||
        names.has(id) ||
        id.includes(connection.token)
      )
        continue
      names.set(
        id,
        Object.hasOwn(CODEXHOST_HARNESS_LABEL, id)
          ? CODEXHOST_HARNESS_LABEL[id]!
          : (typeof name === 'string' &&
              !name.includes(connection.token) &&
              name.trim().slice(0, 100)) ||
              id,
      )
    }
    const entries = [...names].filter(
      ([id]) => id !== 'codex' && (!selectedId || selectedId === id),
    )
    const external = await Promise.all(
      entries.map(async ([id, name]) => {
        const inspect = async (fresh: boolean, budget = 8000) => {
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), budget)
          const request = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
          const read = async () => {
            try {
              return await inspectCodexHostHarness(client, id, { signal: request }, fresh)
            } catch (error) {
              if (controller.signal.aborted) throw new CodexHostError('timeout', '远端检测超时')
              throw error
            }
          }
          try {
            if (refresh !== 'if-needed') return await read()
            return await handoffStage(fresh ? 'refresh' : 'cache', read, (observation) =>
              inspectSessionOption(id, name, observation).ready ? 'ok' : 'unavailable',
            )
          } catch (error) {
            if (
              !fresh &&
              refresh === 'if-needed' &&
              (controller.signal.aborted ||
                (error instanceof CodexHostError && error.code === 'remote-error'))
            )
              return { status: 'error' as const }
            throw error
          } finally {
            clearTimeout(timer)
          }
        }
        try {
          const cached = await inspect(refresh === true, refresh === 'if-needed' ? 2000 : 8000)
          const option = inspectSessionOption(id, name, cached)
          if (refresh !== 'if-needed' || option.ready || cached.status === 'not-logged-in')
            return option
          signal?.throwIfAborted()
          return inspectSessionOption(id, name, await inspect(true))
        } catch (error) {
          if (
            error instanceof CodexHostError &&
            (error.code === 'auth' || error.code === 'local-token-rejected')
          )
            throw this.mapError(error, connection)
          const option = inspectSessionOption(id, name, { status: 'error' })
          if (error instanceof CodexHostError && error.code === 'timeout')
            option.reason = '远端检测超时'
          return option
        }
      }),
    )
    return selectedId ? external : [NATIVE_CODEX_OPTION, ...external]
  }

  private currentHandoffLink(id: string, link: MachineLink): boolean {
    const current = this.options.connections.get(id)
    const bound = link.handoffConnection
    return Boolean(
      current &&
      bound &&
      !current.studioPeer &&
      !bound.studioPeer &&
      current.origin === bound.origin &&
      current.token === bound.token &&
      link.state === 'online' &&
      link.attempt &&
      !link.attempt.signal.aborted &&
      link.handoffScope &&
      !link.handoffScope.signal.aborted,
    )
  }

  private handoffAvailable(id: string): boolean {
    const link = this.links.get(id)
    return !!link?.handoffReady && this.currentHandoffLink(id, link)
  }

  async checkHandoff(ref: RemoteWorkspaceRef, sessionId?: string) {
    const link = this.links.get(ref.endpointId)
    if (!link?.handoffScope || !this.currentHandoffLink(ref.endpointId, link)) return false
    const { signal } = link.handoffScope
    if (link.handoffReady === undefined) {
      const client = this.createClient(this.connection(ref.endpointId))
      const manifest = await client.manifest({ signal }).catch(() => undefined)
      if (!manifest || signal.aborted || !this.currentHandoffLink(ref.endpointId, link))
        return false
      link.handoffReady = manifest.version === '0.55.0'
      if (link.handoffReady) this.directory.inspectOpen(ref.endpointId)
    } else if (link.handoffReady) this.directory.inspectNext(ref.endpointId, ref.path)
    if (sessionId && link.handoffReady) {
      // A failed metadata read leaves the segment blocked, not the entire AI menu.
      await this.directory.inspectSelected(ref.endpointId, ref.path, sessionId).catch(() => {})
      if (signal.aborted || !this.currentHandoffLink(ref.endpointId, link)) return false
    }
    return link.handoffReady
  }

  async reportingRuntime(ref: RemoteWorkspaceRef, order: readonly string[], signal: AbortSignal) {
    const { client } = this.chatClient(ref.endpointId)
    for (const id of order) {
      signal.throwIfAborted()
      const info = await inspectCodexHostHarness(client, id, { signal }, false, ref.path).catch(
        () => null,
      )
      if (info?.status !== 'ready') continue
      const mode = reportPermission(id, info.permissionModes)
      if (!mode) continue
      const catalog = parseCodexHostModelCatalog(id, info, this.now())
      return { harness: id, mode, model: catalog.defaultModelId ?? undefined }
    }
    throw Error('主机没有支持后台免审批的可用算力位')
  }
  async listHarnesses(
    machineId: string,
    refresh = false,
    check?: () => void,
  ): Promise<CodexHostHarnessOption[]> {
    return (await this.discover(machineId, undefined, refresh, undefined, check)).map(
      ({ id, name, ready, verified, reason, fork }) => ({
        ...(fork === false ? { fork } : {}),
        id,
        name,
        ready,
        verified,
        reason,
      }),
    )
  }

  private invalidate(runtime: SessionRuntime) {
    runtime.generation = (runtime.generation ?? 0) + 1
    if (runtime.supplements) runtime.supplements.pending = false
    this.retireTurn(runtime, runtime.refreshRevision)
  }

  // A terminal snapshot retires ownership, but newer reads (including a fired timer) stay valid.
  private retireTurn(runtime: SessionRuntime, refreshRevision: number) {
    runtime.confirmedStop = undefined
    runtime.automaticTurn?.controller.abort()
    runtime.starting = undefined
    runtime.automaticTurn = undefined
    runtime.recovery = undefined
    if (runtime.refreshRevision === refreshRevision) {
      clearTimeout(runtime.refresh)
      runtime.refresh = undefined
    }
  }

  private clearRuntime(id: string, forgetMachine = false) {
    const runtime = this.runtimes.get(id)
    if (!runtime) return
    this.invalidate(runtime)
    for (const link of this.links.values()) link.recent?.forget(id)
    this.images.forget(id)
    // A missing Thread (including "not loaded") says nothing about an outstanding write.
    if (!forgetMachine && runtime.submitting && runtime.unresolvedHandoff) return
    this.runtimes.delete(id)
    if (!forgetMachine && runtime.unresolvedHandoff)
      this.runtime(id).unresolvedHandoff = runtime.unresolvedHandoff
  }

  permissionsChanged(machineId?: string) {
    if (machineId) this.pendingFollowUpThreads.delete(machineId)
    else this.pendingFollowUpThreads.clear()
    for (const [id, runtime] of this.runtimes)
      if (!machineId || this.machineOf(id) === machineId) {
        this.invalidate(runtime)
        if (runtime.activeTurn) runtime.activeTurn.mode = undefined
        runtime.approval = undefined
      }
  }

  connectionBusy(machineId: string): boolean {
    for (const [id, runtime] of this.runtimes) {
      if (
        this.machineOf(id) === machineId &&
        (runtime.submitting ||
          runtime.switchingModel ||
          runtime.starting ||
          runtime.automaticTurn ||
          runtime.hasPendingWork ||
          runtime.stopping.size)
      )
        return true
    }
    return false
  }

  credentialsChanged(machineId: string): void {
    this.permissionsChanged(machineId)
    for (const id of this.runtimes.keys())
      if (this.machineOf(id) === machineId) this.images.forget(id)
    const link = this.links.get(machineId)
    if (!link) return
    this.stopLink(machineId, link)
    if (!this.options.connections.get(machineId)) {
      // Removal uses the same notification as replacement. The old project may still be open.
      this.notifyChange({ machineId, link: 'idle', sessionIds: [] })
      return
    }
    this.startLink(machineId)
  }

  /** Called after the user confirmed the whole-computer risk in Studio (a Studio-side gate). */
  setChatEnabled(machineId: string, enabled: boolean): void {
    this.connection(machineId)
    this.options.store.setChatEnabled(machineId, enabled)
    if (!enabled) {
      this.options.onChatDisabled?.(machineId)
      this.permissionsChanged(machineId)
    }
  }

  isChatEnabled(machineId: string): boolean {
    return this.options.store.isChatEnabled(machineId)
  }

  subscribe(listener: (event: CodexHostSessionChangedEvent) => void): () => void {
    this.subscribers.add(listener)
    return () => {
      this.subscribers.delete(listener)
    }
  }

  /**
   * Holds an active event stream for a machine during background cross-host delegation without
   * conflicting with the UI's `watch()` calls.
   */
  pinMachine(machineId: string): () => void {
    // An offline or rate-limited link must stay pinned, or waiting could never see it recover.
    if (this.disposed || !this.options.connections.get(machineId)) return () => {}
    this.pinnedMachines.set(machineId, (this.pinnedMachines.get(machineId) ?? 0) + 1)
    this.syncWatchedLinks()
    let released = false
    return () => {
      if (released) return
      released = true
      const next = (this.pinnedMachines.get(machineId) ?? 1) - 1
      if (next <= 0) this.pinnedMachines.delete(machineId)
      else this.pinnedMachines.set(machineId, next)
      if (!this.disposed) this.syncWatchedLinks()
    }
  }

  async ensureMachineOnline(
    machineId: string,
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<void> {
    this.connection(machineId)
    const timeoutMs = options.timeoutMs ?? 15_000
    const checkState = (): 'ready' | 'wait' | 'fail' => {
      const state = this.links.get(machineId)?.state ?? 'idle'
      if (state === 'online') return 'ready'
      if (state === 'auth-failed' || state === 'incompatible' || state === 'identity-mismatch')
        return 'fail'
      return 'wait'
    }
    const failError = () => {
      const state = this.links.get(machineId)?.state ?? 'offline'
      if (state === 'auth-failed')
        return new CodexHostSessionError('FAILED', '远程主机令牌失效，请更新连接')
      if (state === 'incompatible')
        return new CodexHostSessionError('FAILED', '远程 CodexHost 版本不兼容，请先更新')
      if (state === 'identity-mismatch')
        return new CodexHostSessionError('FAILED', '远程主机身份不匹配，请重新配对')
      return new CodexHostSessionError('OFFLINE', '无法连接到远程 CodexHost 主机，请确认对端在线')
    }

    const first = checkState()
    if (first === 'ready') return
    if (first === 'fail') throw failError()
    await this.prepareMachine(machineId)
    // Preparing may take seconds: never start a stream for a removed machine or a closed service.
    this.connection(machineId)
    if (this.disposed) throw failError()
    if (!this.links.has(machineId)) this.startLink(machineId)
    const afterPrepare = checkState()
    if (afterPrepare === 'ready') return
    if (afterPrepare === 'fail') throw failError()

    await new Promise<void>((resolve, reject) => {
      let settled = false
      const done = (error?: Error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        off()
        options.signal?.removeEventListener('abort', onAbort)
        if (error) reject(error)
        else resolve()
      }
      const onAbort = () => done(new CodexHostSessionError('OFFLINE', '已取消等待远程主机连接'))
      if (options.signal?.aborted) {
        onAbort()
        return
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })
      const timer = setTimeout(() => done(failError()), timeoutMs)
      const off = this.subscribe((event) => {
        if (event.machineId !== machineId) return
        const state = checkState()
        if (state === 'ready') done()
        else if (state === 'fail') done(failError())
      })
      // Re-check immediately in case state transitioned before subscribing.
      const recheck = checkState()
      if (recheck === 'ready') done()
      else if (recheck === 'fail') done(failError())
    })
  }

  private syncWatchedLinks(): void {
    if (this.disposed) return
    const wanted = new Set<string>()
    for (const id of this.watchedMachines) {
      if (this.options.connections.get(id)) wanted.add(id)
    }
    for (const id of this.pinnedMachines.keys()) {
      if (this.options.connections.get(id)) wanted.add(id)
    }
    for (const [id, link] of this.links) {
      if (!wanted.has(id)) this.stopLink(id, link)
    }
    for (const id of wanted) if (!this.links.has(id)) this.startLink(id)
  }

  /**
   * Keeps one notification stream per machine that has an open CodexHost workspace and closes
   * the others (§7).
   */
  watch(machineIds: string[], refs?: RemoteWorkspaceRef[]): void {
    if (refs) this.options.notifications?.setOpen(refs)
    if (refs)
      this.directory.keepOpen(refs.map((ref) => ({ machineId: ref.endpointId, path: ref.path })))
    this.watchedMachines.clear()
    for (const id of machineIds) this.watchedMachines.add(id)
    this.syncWatchedLinks()
  }

  private readonly continuing = new Set<string>()

  async startReview(input: CodexHostReviewInput, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const { connection, client } = this.chatClient(input.machineId)
    const thread = record(
      (
        await this.remote(connection, () =>
          client.chat('thread/start', {
            projectlessWorkspace: { prompt: 'Studio 文字评审' },
            permissions: ':read-only',
            approvalPolicy: 'never',
          }),
        )
      )['thread'],
    )
    const id = text(thread['id'])
    const cwd = text(thread['cwd'])
    if (!id || id.length > 128 || !cwd || this.owners(id, connection.id).length)
      throw new CodexHostSessionError('FAILED', '未取得独立远端会话，未发送材料')
    const snapshot = await this.remote(connection, () => client.snapshot(id))
    signal?.throwIfAborted()
    const mode = text(record(snapshot['configuration'])['effectivePermissionModeId'])
    const turns = record(snapshot['turnsPage'])['data']
    const actual = text(record(snapshot['thread'])['id'])
    if (
      (actual && actual !== id) ||
      snapshot['activeTurnId'] ||
      (Array.isArray(turns) && turns.length)
    )
      throw new CodexHostSessionError('FAILED', '远端未确认独立的只读环境，未发送材料')
    if (mode !== ':read-only')
      throw new CodexHostSessionError(
        'FAILED',
        mode ? '远端权限不再是只读，未发送材料' : '远端没有报告只读配置，未发送材料',
      )
    this.requireChat(connection.id)
    const current = this.connection(connection.id)
    if (current.origin !== connection.origin || current.token !== connection.token)
      throw new CodexHostSessionError('FAILED', '主机已变化，请重新确认')
    const now = this.now()
    const key = sessionKey({ id, machineId: connection.id, workspacePath: cwd })
    this.runtime(key).participated = false
    this.options.store.annotate(key, { participation: 'protected' })
    this.options.store.upsert({
      id,
      machineId: connection.id,
      workspacePath: cwd,
      title: 'Studio 文字评审',
      harnessName: 'Codex',
      harness: 'codex',
      createdAt: now,
      updatedAt: now,
    })
    try {
      const result = await this.remote(connection, () =>
        client.chat('turn/start', {
          threadId: id,
          clientUserMessageId: randomUUID(),
          approvalPolicy: 'never',
          sandboxPolicy: { type: 'readOnly' },
          input: [{ type: 'text', text: input.text }],
        }),
      )
      return { sessionId: id, turnId: text(record(result['turn'])['id']) ?? text(result['turnId']) }
    } catch {
      // A lost acknowledgement does not prove rejection. Never repeat the write.
      return { sessionId: id }
    }
  }

  async listModels(input: {
    ref: RemoteWorkspaceRef
    harness: CodexHostSessionHarness
    force?: boolean
  }): Promise<AgentModelCatalog> {
    const connection = this.connection(input.ref.endpointId)
    const { attempt, resets } = this.links.get(connection.id) ?? {}
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15_000)
    try {
      this.checkAccess(connection.id)
      this.assertSendConnection(connection, attempt, '连接已变化，请刷新后核对远端模型')
      const inspection = await inspectCodexHostHarness(
        this.createClient(connection),
        input.harness,
        { signal: controller.signal },
        Boolean(input.force),
        input.ref.path,
      )
      this.assertSendConnection(connection, attempt, '连接已变化，请刷新后核对远端模型')
      if (this.links.get(connection.id)?.resets !== resets)
        throw new CodexHostSessionError('STALE', '主机状态已重置，请重新读取模型目录')
      return parseCodexHostModelCatalog(input.harness, inspection, this.now())
    } catch (error) {
      const unsupported =
        error instanceof CodexHostError &&
        (error.detail.rpcCode === -32601 || error.detail.rpcCode === -32602)
      return {
        runtimeKey: input.harness,
        status: unsupported ? 'unavailable' : 'failed',
        models: [],
        ...(unsupported ? { supportsLiveSwitch: false } : {}),
        error: unsupported
          ? '该远端 CodexHost 版本暂不支持读取此算力位的模型目录'
          : controller.signal.aborted
            ? '读取远端模型目录超时，请点击刷新重试'
            : this.mapError(error, connection, attempt).message,
        fetchedAt: this.now(),
      }
    } finally {
      clearTimeout(timer)
    }
  }

  async selectModel(input: {
    sessionId: string
    ref: RemoteWorkspaceRef
    model: string
  }): Promise<{ effectiveModel?: string; resolvedModelLabel?: string }> {
    const session = this.session(input.sessionId)
    const key = sessionKey(session)
    if (
      session.archivedAt ||
      session.machineId !== input.ref.endpointId ||
      session.workspacePath !== input.ref.path ||
      input.ref.transport !== 'codexhost'
    ) {
      throw new CodexHostSessionError('STALE', '仅可切换当前项目的未归档远端会话模型')
    }
    const modelRef = parseCodexHostModelRef(input.model)
    if (!modelRef) {
      throw new CodexHostSessionError('FAILED', '无效的模型标识')
    }
    const { connection, client } = this.chatClient(session.machineId)
    const { attempt, resets } = this.links.get(connection.id) ?? {}
    this.assertSendConnection(connection, attempt, '连接已变化，请刷新后核对远端模型')
    const runtime = this.runtime(key)
    if (runtime.switchingModel || runtime.submitting || runtime.starting)
      throw new CodexHostSessionError('BUSY', '会话正在提交操作，请稍后再切换模型')
    runtime.switchingModel = true
    try {
      const response = record(
        await client.chat('codexhost/thread/model/select', {
          threadId: session.id,
          model: modelRef,
        }),
      )
      this.assertSendConnection(connection, attempt, '连接已变化，请刷新后核对远端模型')
      this.requireChat(connection.id)
      if (
        this.runtimes.get(key) !== runtime ||
        this.links.get(connection.id)?.resets !== resets ||
        this.session(key).archivedAt
      )
        throw new CodexHostSessionError('STALE', '会话已变化，请重新核对当前模型')
      const effectiveRef = parseCodexHostModelRef(response['effectiveModel'])
      const resolvedModelLabel = text(response['resolvedModelLabel'])
      runtime.refreshRevision += 1
      this.emitSession(session)
      if (response['effectiveModel'] != null && !effectiveRef)
        throw new CodexHostSessionError('FAILED', '远端返回的模型标识无效，请刷新会话核对')
      return {
        ...(effectiveRef ? { effectiveModel: formatCodexHostModelRef(effectiveRef) } : {}),
        ...(resolvedModelLabel ? { resolvedModelLabel } : {}),
      }
    } catch (error) {
      if (error instanceof CodexHostError) {
        if (error.detail.rpcCode === -32601) {
          throw new CodexHostSessionError(
            'FAILED',
            '该远端 CodexHost 版本不支持在已有会话中切换模型',
          )
        }
        if (
          error.code === 'remote-error' &&
          /sessionBusy|(?<!no )active turn/i.test(error.message)
        ) {
          throw new CodexHostSessionError('BUSY', '远端当前正在生成回复，请待本轮结束后再切换模型')
        }
        if (error.detail.rpcCode === -32602) {
          throw new CodexHostSessionError('FAILED', '远端不接受该模型选择，请刷新模型列表后重试')
        }
      }
      const failure = this.mapError(error, connection, attempt)
      if (failure instanceof CodexHostSessionError && failure.code === 'OFFLINE')
        this.emitSession(session)
      throw failure
    } finally {
      runtime.switchingModel = false
    }
  }

  async createSession(
    input: {
      capability?: CapabilityBinding
      studioDelegation?: true
      delegatedMode?: PermissionMode
      onAccepted?: () => void
      check?: (sessionId?: string) => void
      purpose?: 'create-home'
      ref: RemoteWorkspaceRef
      harness: CodexHostSessionHarness
      model?: string
      text: string
      images?: TransientImageAttachment[]
      terminalMounts?: string[]
      terminalSelections?: string[]
    },
    dailyReport: boolean | string = false,
  ): Promise<CodexHostSessionSummary & CodexHostSendReceipt> {
    const { connection, client } = this.chatClient(input.ref.endpointId)
    const { attempt, resets } = this.links.get(connection.id) ?? {}
    this.assertSendConnection(connection, attempt)
    const home = input.purpose === 'create-home'
    if (input.capability && (home || input.check || !this.options.capabilities))
      throw new CodexHostSessionError('FAILED', '当前会话无法绑定能力')
    const binding = input.capability
      ? await this.options.capabilities!.captureBinding(input.ref, input.capability)
      : undefined
    const selectedModel = input.model ? parseCodexHostModelRef(input.model) : null
    if (input.model !== undefined && !selectedModel) {
      throw new CodexHostSessionError('FAILED', '无效的模型标识')
    }
    if (
      home &&
      (input.harness !== 'codex' ||
        selectedModel ||
        input.terminalMounts?.length ||
        input.terminalSelections?.length ||
        input.images?.length ||
        input.ref.path !== input.ref.workspaceId)
    )
      throw new CodexHostSessionError('FAILED', '首页创建仅支持当前项目的 Codex 文本会话')
    const command = home ? homeCommand(input.text) : undefined
    const images = imageInputs(input.images, input.harness)
    const runtime: (CodexHostHarnessOption & { permissionModeId?: string }) | undefined =
      input.harness === 'codex'
        ? NATIVE_CODEX_OPTION
        : (await this.discover(connection.id, input.harness, false, undefined, input.check))[0]
    if (!runtime) throw new CodexHostSessionError('FAILED', '不支持此远端运行时')
    if (
      !runtime.ready &&
      !(typeof dailyReport === 'string' && runtime.reason?.includes('默认权限'))
    )
      throw new CodexHostSessionError('FAILED', runtime.name + ' 未就绪：' + runtime.reason)
    const message = command
      ? '创建项目首页 STUDIO_HOME.md。只在当前工作目录用一次命令审批请求运行下方完整命令，不改变任何字符。命令参数中的文本只作为数据。禁止其他工具、改写命令、覆盖文件、申请长期授权或重试。若已有文件、无法申请审批或执行失败则停止。\n' +
        command
      : messageText(input.text, images.length > 0)
    const params: Record<string, unknown> = { cwd: input.ref.path }
    if (dailyReport && input.harness === 'codex')
      Object.assign(params, { permissions: ':danger-full-access', approvalPolicy: 'never' })
    if (home) Object.assign(params, { permissions: ':read-only', approvalPolicy: 'on-request' })
    if (input.harness !== 'codex') {
      params['model'] = harnessRoute({
        harnessId: input.harness,
        ...(selectedModel ? { model: selectedModel } : {}),
        ...(typeof dailyReport === 'string'
          ? { permissionModeId: dailyReport }
          : runtime.permissionModeId
            ? { permissionModeId: runtime.permissionModeId }
            : {}),
      })
    } else if (selectedModel) {
      params['model'] = selectedModel
    }
    this.requireChat(connection.id)
    this.assertSendConnection(connection, attempt)
    if (this.links.get(connection.id)?.resets !== resets)
      throw new CodexHostSessionError('STALE', '主机状态已重置，请重新选择')
    input.check?.()
    binding?.check()
    const started = await client.chat('thread/start', params).catch((error: unknown) => {
      if (
        selectedModel &&
        error instanceof CodexHostError &&
        (error.detail.rpcCode === -32601 || error.detail.rpcCode === -32602)
      )
        throw new CodexHostSessionError(
          'FAILED',
          '远端不支持该模型选择，请刷新模型列表或跟随工具默认',
        )
      const failure = this.mapError(error, connection, attempt)
      if (failure instanceof CodexHostSessionError && failure.code === 'OFFLINE')
        throw new CodexHostSessionError(
          'THREAD_UNKNOWN',
          '创建会话未收到确认，首句未发送。请先核对远端会话列表。',
        )
      throw failure
    })
    // Creation already counts even if local validation or persistence fails.
    input.onAccepted?.()
    const threadId = text(record(started['thread'])['id'])
    if (!threadId)
      throw new CodexHostSessionError(
        'THREAD_UNKNOWN',
        '没有收到会话编号，首句未发送。请先核对远端会话列表。',
      )
    if (threadId.length > 128 || this.owners(threadId, connection.id).length)
      throw new CodexHostSessionError('STALE', '远端返回的会话编号无效或已存在')
    if (home) {
      const snapshot = await this.remote(connection, () => client.snapshot(threadId))
      const thread = record(snapshot.thread)
      const prior = record(snapshot.turnsPage).data
      const current = this.connection(connection.id)
      if (
        thread.cwd !== input.ref.path ||
        thread.id !== threadId ||
        snapshot.activeTurnId ||
        (Array.isArray(prior) && prior.length > 0) ||
        record(snapshot.configuration).effectivePermissionModeId !== ':read-only' ||
        current.token !== connection.token ||
        current.origin !== connection.origin ||
        this.owners(threadId, connection.id).length
      )
        throw new CodexHostSessionError('FAILED', '未确认远端项目或只读权限，未发送草稿')
    }
    const now = this.now()
    const session: CodexHostSessionSummary = {
      id: threadId,
      machineId: connection.id,
      workspacePath: input.ref.path,
      title: home ? '创建项目首页 STUDIO_HOME.md' : titleOf(message || '图片', runtime.name),
      harnessName: runtime.name,
      harness: input.harness,
      createdAt: now,
      updatedAt: now,
    }
    await this.requireOwnCwd(session, record(started.thread))
    // Saved before the first turn: a failed send still leaves a session the user can retry in.
    this.options.store.upsert(session)
    this.options.store.annotate(sessionKey(session), {
      seenTurnId: '',
      ...(input.studioDelegation && { studioDelegated: true as const }),
      ...(dailyReport ? { annotation: 'studio:daily-report' } : {}),
      ...(home ? { participation: 'home' as const } : {}),
    })
    if (command) this.runtime(sessionKey(session)).home = { command }
    try {
      // The renderer moves grants to createdSessionId even if the first turn fails preflight.
      if (input.terminalMounts?.length)
        this.options.bindTerminalMounts?.(input.terminalMounts, sessionKey(session), input.ref)
      this.assertSendConnection(connection, attempt)
      if (this.links.get(connection.id)?.resets !== resets)
        throw new CodexHostSessionError('STALE', '主机状态已重置，首句未发送')
      const turnId = await this.startTurn(connection, client, session, message, images, {
        delegatedMode: input.delegatedMode,
        check: input.check,
        home: command,
        capability: binding?.binding,
        capabilityRef: input.ref,
        terminalMounts: input.terminalMounts,
        terminalSelections: input.terminalSelections,
      })
      await binding?.commit(sessionKey(session))
      return { ...this.options.store.withNotes(session), turnId }
    } catch (error) {
      if (!command) {
        const failure = this.mapError(error, connection)
        throw new CodexHostSessionError(
          failure instanceof CodexHostSessionError ? failure.code : 'FAILED',
          failure.message,
          {
            createdSessionId: sessionKey(session),
            ...(failure instanceof CodexHostSessionError ? failure.delivery : {}),
          },
        )
      }
      throw new CodexHostSessionError(
        'HOME_UNCONFIRMED',
        '未收到远端确认，请核对创建会话和项目文件。',
      )
    }
  }

  private assertSendConnection(
    connection: CodexHostConnection,
    attempt?: AbortController,
    staleMessage = '连接已变化，消息未发送，请核对会话后重试',
  ) {
    const current = this.connection(connection.id)
    const link = this.links.get(connection.id)
    if (
      current.token !== connection.token ||
      current.origin !== connection.origin ||
      link?.attempt !== attempt ||
      attempt?.signal.aborted ||
      (link && link.state !== 'online')
    )
      throw new CodexHostSessionError('STALE', staleMessage)
  }

  resolveDelivery(sessionId: string, messageId: string) {
    const runtime = this.runtimes.get(sessionKey(this.session(sessionId)))
    if (!runtime?.delivery) return
    if (runtime.delivery.state !== 'unknown' || runtime.delivery.messageId !== messageId)
      throw new CodexHostSessionError('STALE', '消息状态已变化，请刷新原会话')
    if (this.options.store.pendingMessageId(sessionId) === messageId)
      this.options.store.annotate(sessionId, { pendingMessageId: undefined })
    runtime.delivery = undefined
    runtime.pendingImages = undefined
  }

  private ordinaryThread(key: string, readOnly = false) {
    const row = this.session(key)
    const store = this.options.store
    if (
      sessionKey(row) !== key ||
      (row.archivedAt && !readOnly) ||
      store.isHidden(key) ||
      store.relayOwner(key) ||
      !Object.hasOwn(CODEXHOST_HARNESS_LABEL, row.harness)
    )
      throw new CodexHostSessionError('STALE', '仅可交接当前项目的普通会话')
    return row
  }

  private async verifyHandoffThread(
    client: CodexHostClient,
    row: CodexHostSessionSummary,
    signal?: AbortSignal,
  ) {
    const thread = record(
      record(
        await client.call('thread/read', { threadId: row.id, includeTurns: false }, { signal }),
      ).thread,
    )
    signal?.throwIfAborted()
    if (
      thread.id !== row.id ||
      !text(thread.cwd) ||
      !isUserThread(thread, !!row.handoff) ||
      thread.archived === true ||
      heldElsewhere(text(thread.nativeSendError)) ||
      (thread.modelProvider === 'codexhost') !== (row.harness !== 'codex')
    )
      throw new CodexHostSessionError('STALE', '请先核对原会话、执行者和写入状态')
    // A new external target can be the first row listed under a canonical alias.
    // Keep the Host's filtered-list proof for unknown spellings (e.g. Darwin /private).
    if (
      row.handoff &&
      !this.directory.get(sessionKey(row)) &&
      !(await this.directory.ownsCwd(row.machineId, row.workspacePath, text(thread.cwd)!))
    ) {
      signal?.throwIfAborted()
      const list = await handoffStage('alias', () =>
        this.directory.refresh(row.machineId, row.workspacePath, true),
      )
      if (
        !list.sessions.some(
          (item) => item.id === row.id && item.harness === row.harness && !item.worktree,
        )
      )
        throw new CodexHostSessionError('NOT_FOUND', '这个会话不属于当前项目')
    }
    await this.requireOwnCwd(row, thread)
    return thread
  }

  private isLegacyCreateHome(key: string) {
    return (
      this.options.store.participation(key) === 'protected' &&
      this.options.store.get(key)?.title === '创建项目首页 STUDIO_HOME.md'
    )
  }

  private isUpgradableHome(key: string) {
    return this.options.store.participation(key) === 'home' || this.isLegacyCreateHome(key)
  }

  private isProtectedParticipation(key: string) {
    const participation = this.options.store.participation(key)
    return participation === 'protected' || participation === 'home'
  }

  /**
   * Read-only review sessions from older Studio runs had no persisted `participation`
   * annotation. Keep them protected across restarts without blocking ordinary `:read-only`
   * project sessions where the user actively sent messages from Studio.
   */
  private isLegacyReadOnlyReview(
    key: string,
    runtime: SessionRuntime | undefined,
    mode: string | undefined,
  ) {
    return (
      mode === ':read-only' &&
      runtime?.participated !== true &&
      this.options.store.participation(key) !== 'sent'
    )
  }

  // A read-only permission profile also occurs in ordinary, untrusted directories.
  // Only the session's purpose determines protection from branching.
  private protectedFromBranching(key: string, runtime: SessionRuntime) {
    return !!runtime.home || this.isProtectedParticipation(key)
  }

  async branchSession({ sessionId: key, turnId }: CodexHostBranchInput) {
    const source = this.session(key)
    const { store } = this.options
    const { connection, client } = this.chatClient(source.machineId)
    const { attempt, resets } = this.links.get(connection.id) ?? {}
    const runtime = this.runtime(key)
    const generation = runtime.generation
    const current = () => {
      this.requireChat(connection.id)
      this.assertSendConnection(connection, attempt, '连接已变化，请核对远端会话列表')
      const row = this.session(key)
      if (
        sessionKey(row) !== key ||
        row.archivedAt ||
        store.isHidden(key) ||
        store.relayOwner(key) ||
        this.protectedFromBranching(key, runtime)
      )
        throw new CodexHostSessionError('STALE', '仅可从未归档的普通会话创建分支')
      if (
        this.links.get(connection.id)?.resets !== resets ||
        this.runtimes.get(key) !== runtime ||
        runtime.generation !== generation ||
        row.harness !== source.harness
      )
        throw new CodexHostSessionError('STALE', '原会话已变化，请刷新后核对')
      if (
        runtime.starting ||
        runtime.switchingModel ||
        runtime.stopping.size ||
        runtime.supplements?.pending ||
        runtime.elsewhere ||
        runtime.unresolvedHandoff ||
        runtime.delivery?.state === 'unknown' ||
        store.pendingMessageId(key)
      )
        throw new CodexHostSessionError('BUSY', '请先核对待确认投递、运行中的操作或交接')
    }
    current()
    if (runtime.submitting)
      throw new CodexHostSessionError('BUSY', '正在提交操作，请勿重复创建分支')
    runtime.submitting = true
    let submitted = false
    try {
      const native = source.harness === 'codex'
      const inspect = async (row: CodexHostSessionSummary) => {
        const snapshot = await client.snapshot(row.id)
        const thread = record(snapshot.thread)
        const configuration = record(snapshot.configuration)
        const parent = text(thread.parentThreadId)
        if (
          thread.id !== row.id ||
          !text(thread.cwd) ||
          thread.archived === true ||
          thread.attachedToThreadId ||
          !isUserThread(
            thread,
            true,
            parent && row.delegation?.parentId === sessionKey({ ...row, id: parent })
              ? parent
              : undefined,
          ) ||
          (thread.modelProvider === 'codexhost') === native
        )
          throw Error('远端会话、目录或执行者不匹配')
        if (heldElsewhere(text(thread.nativeSendError))) throw busyElsewhere()
        if (
          snapshot.activeTurnId != null ||
          ['active', 'running'].includes(String(record(thread.status).type)) ||
          !Array.isArray(snapshot.interactions) ||
          snapshot.interactions.length
        )
          throw new CodexHostSessionError('BUSY', '请等待当前轮次、审批和提问处理完毕')
        const queued = record(snapshot.queue).items
        if (Array.isArray(queued) && queued.length)
          throw new CodexHostSessionError('BUSY', '请先处理远端待发送消息')
        if (!native && !(await this.directory.confirmHarness(client, row, attempt?.signal)))
          throw Error('远端 AI 身份未确认')
        return { snapshot, thread, configuration }
      }
      const before = await inspect(source)
      await this.requireOwnCwd(source, before.thread)
      if (record(before.configuration.history).fork === false) throw Error('当前远端 AI 不支持分支')
      const expected = throughReply(
        await branchHistory(client, source.id, before.snapshot, attempt?.signal),
        turnId,
      )
      const params = forkParams(source.id, turnId, native, before.configuration)
      current()
      const existing = new Set([
        ...this.directory.ids(source.machineId, source.workspacePath),
        ...store.list(source.machineId, source.workspacePath).map((r) => r.id),
      ])
      submitted = true
      const response = await client.chat('thread/fork', params).catch((error: unknown) => {
        if (error instanceof CodexHostError && error.code === 'remote-error') {
          submitted = false
          const message = forkErrors.get(error.detail.rpcCode ?? 0)
          if (message) throw new CodexHostSessionError('FAILED', message)
        }
        throw error
      })
      current()
      const receipt = record(response.thread)
      const id = text(receipt.id)
      if (
        !id ||
        id !== receipt.id ||
        id.length > 128 ||
        /[\x00-\x1f\x7f]/u.test(id) ||
        id === source.id ||
        existing.has(id) ||
        store.get(sessionKey({ ...source, id })) ||
        (receipt.cwd != null && receipt.cwd !== before.thread.cwd) ||
        (receipt.forkedFromId != null && receipt.forkedFromId !== source.id)
      )
        throw Error('分支编号、目录或来源核验失败')
      const now = this.now()
      const child: CodexHostSessionSummary = {
        id,
        machineId: source.machineId,
        workspacePath: source.workspacePath,
        title: branchTitle(source.title, store.branchCount(key, turnId) + 1),
        harness: source.harness,
        harnessName: source.harnessName,
        createdAt: now,
        updatedAt: now,
        ...(source.worktree ? { worktree: source.worktree } : {}),
      }
      const after = await inspect(child)
      if (after.thread.cwd !== before.thread.cwd || after.thread.forkedFromId !== source.id)
        throw Error('分支目录或来源核验失败')
      verifyForkConfiguration(before.configuration, after.configuration)
      const boundaryTurnId = verifyForkHistory(
        expected,
        await branchHistory(client, id, after.snapshot, attempt?.signal),
      )
      current()
      store.upsert({ ...child, title: UNTITLED_SESSION })
      store.annotate(sessionKey(child), {
        title: child.title,
        branch: { sourceId: key, turnId, boundaryTurnId },
        ...(source.worktree ? { worktreeFork: true } : {}),
      })
      this.directory.rememberFork(child, after.thread)
      return this.session(sessionKey(child))
    } catch (error) {
      const failure = this.mapError(error, connection, attempt)
      if (submitted)
        throw new CodexHostSessionError(
          'THREAD_UNKNOWN',
          '分支可能已创建，未切换。' + failure.message + '。请先核对远端会话列表',
        )
      throw failure
    } finally {
      runtime.submitting = false
    }
  }

  handoff(input: CodexHostHandoffInput) {
    return handoffStage('total', () => this.performHandoff(input))
  }

  private async performHandoff(input: CodexHostHandoffInput) {
    const { sessionId: key, ref, target } = input
    const source = this.ordinaryThread(key)
    const { connection, client } = this.chatClient(source.machineId)
    const link = this.links.get(connection.id)
    const attempt = link?.attempt
    const scope = link?.handoffScope
    const resets = link?.resets
    const runtime = this.runtime(key)
    const generation = runtime.generation
    const uncertain = () =>
      new CodexHostSessionError('HANDOFF_UNKNOWN', '交接结果待核对，草稿已保留。请勿重复创建。')
    if (runtime.unresolvedHandoff) throw uncertain()
    // The Host would create the target in that worktree, where this project cannot find it again.
    if (source.handoffUnavailable)
      throw new CodexHostSessionError('STALE', '原段不可见或尚未加载，请先核对交接来源')
    if (source.worktree)
      throw new CodexHostSessionError('FAILED', '独立 worktree 中的派生会话暂不支持切换算力位')
    if (
      !link ||
      !attempt ||
      !scope ||
      !this.handoffAvailable(connection.id) ||
      ref.endpointId !== source.machineId ||
      ref.path !== source.workspacePath ||
      ref.transport !== 'codexhost' ||
      target === source.harness ||
      !Object.hasOwn(CODEXHOST_HARNESS_LABEL, target)
    )
      throw new CodexHostSessionError('STALE', '请检查当前项目和主机的交接支持')
    if (
      runtime.submitting ||
      runtime.starting ||
      runtime.home ||
      runtime.delivery?.state === 'unknown' ||
      runtime.stopping.size ||
      runtime.elsewhere
    )
      throw new CodexHostSessionError('BUSY', '先核对正在执行或等待确认的操作')
    const sourceCheck = new AbortController()
    const signal = AbortSignal.any([sourceCheck.signal, scope.signal])
    const current = (requireListed = true) => {
      this.assertSendConnection(connection, attempt)
      this.requireChat(connection.id)
      const row = this.ordinaryThread(key)
      if (
        signal.aborted ||
        link.resets !== resets ||
        this.runtimes.get(key) !== runtime ||
        runtime.generation !== generation ||
        !this.handoffAvailable(connection.id) ||
        link.handoffScope !== scope ||
        row.harness !== source.harness ||
        row.worktree ||
        row.handoffUnavailable ||
        (requireListed && !this.directory.get(key))
      )
        throw new CodexHostSessionError('STALE', '会话状态已变化，请刷新后重试')
    }
    current(false)
    runtime.submitting = true
    const stop = this.directory.watchRemoval(key, sourceCheck)
    try {
      const [before, options] = await Promise.all([
        handoffStage('directory', () => this.directory.refresh(connection.id, ref.path, true)),
        target === 'codex'
          ? undefined
          : handoffStage(
              'readiness',
              () => this.discover(connection.id, target, 'if-needed', signal),
              ([option]) => (option?.verified && option.ready ? 'ok' : 'unavailable'),
            ),
      ])
      current()
      if (target !== 'codex' && (!options?.[0]?.verified || !options[0].ready))
        throw new CodexHostSessionError('FAILED', options?.[0]?.reason || '目标 AI 未就绪')
      const listed = this.mergeSessions(connection.id, ref.path, before).find(
        (row) => row.id === source.id,
      )
      if (
        !listed ||
        listed.harness !== source.harness ||
        (listed.handoffUnavailable && !listed.handoffSourceDeleted) ||
        listed.worktree ||
        !before.sessions.some((row) => row.id === source.id)
      )
        throw new CodexHostSessionError('STALE', '主机列表未确认原会话')
      // Check the live boundary last. The same verified thread/read selects snapshot vs history.
      const revision = runtime.turnRevision
      const index = await handoffStage('source', async () => {
        const view = await this.readSession(key, true, 'handoff')
        const last = view.turns.at(-1)
        const index = view.turns.map((t) => t.state).lastIndexOf('completed')
        if (
          runtime.elsewhere ||
          view.epoch !== input.epoch ||
          view.historyIncomplete ||
          view.removed ||
          view.activeTurnId ||
          view.interactions.length ||
          last?.id !== input.turnId ||
          !['completed', 'failed', 'interrupted'].includes(last.state) ||
          index < 0 ||
          view.turns[index]?.id !== input.completedTurnId
        )
          throw new CodexHostSessionError(
            'STALE',
            '交接点已变化，请等待本轮成功结束或重新选择已完成轮次',
          )
        return index
      })
      current()
      if (runtime.turnRevision !== revision)
        throw new CodexHostSessionError('STALE', '交接点已变化')
      const pending: NonNullable<SessionRuntime['unresolvedHandoff']> = {
        input,
        previous: new Set([
          ...before.sessions.map((s) => s.id),
          ...this.directory.ids(connection.id, ref.path),
        ]),
        checked: new Map(),
        boundary: index + 1,
      }
      runtime.unresolvedHandoff = pending
      let acknowledged = false
      try {
        const result = await handoffStage('submit', () =>
          client.chat(
            'codexhost/thread/handoff',
            {
              sourceThreadId: source.id,
              lastTurnId: input.completedTurnId,
              targetHarnessId: target,
              rebindGroupMembers: false,
              rebindWatches: false,
            },
            { signal: attempt.signal },
          ),
        )
        acknowledged = true
        const id = text(result.threadId)
        if (!id || id.length > 128 || pending.previous.has(id)) throw uncertain()
        // Retain a late ID for read-only lookup. Only a receipt accepted by the
        // original authorization generation can establish participation.
        pending.targetId = id
        current()
        // The list may still label this target "external" until ownership resolves.
        const receipt = handoffOf(result.handoff, { ...source, id, harness: target })
        if (!this.matchesBoundary(source, pending.boundary, receipt)) throw uncertain()
        pending.receipt = receipt
        const row = this.pendingTarget(source, id, target)
        if (!row) throw uncertain()
        const verified = await this.verifyHandoffTarget(
          client,
          source,
          row,
          pending,
          current,
          signal,
        )
        current()
        if (!verified) throw uncertain()
        runtime.unresolvedHandoff = undefined
        return verified
      } catch (error) {
        if (
          !acknowledged &&
          error instanceof CodexHostError &&
          [-32601, -32602].includes(error.detail.rpcCode ?? 0)
        ) {
          runtime.unresolvedHandoff = undefined
          throw new CodexHostSessionError(
            'FAILED',
            error.detail.rpcCode === -32601
              ? '该主机不支持当前交接请求，仍可继续原会话'
              : '主机拒绝了交接参数，请刷新远端 AI 状态并核对目标。仍可继续原会话。',
          )
        }
        // Losing the source during verification leaves only a read-only candidate.
        if (sourceCheck.signal.aborted || runtime.generation !== generation)
          pending.receipt = undefined
        // A runtime error does not prove the Host failed before creating the target.
        pending.checkReadiness =
          !acknowledged &&
          target !== 'codex' &&
          error instanceof CodexHostError &&
          error.code === 'remote-error'
        throw uncertain()
      }
    } finally {
      stop()
      sourceCheck.abort()
      runtime.submitting = false
    }
  }

  // Host 0.55 may omit a new native Thread from thread/list until its first turn.
  // A receipt ID is only a candidate. Direct reads must match before attach.
  private pendingTarget(
    source: CodexHostSessionSummary,
    id: string,
    harness: CodexHostHandoffInput['target'],
  ): CodexHostSessionSummary | undefined {
    const listed = this.directory.get(sessionKey({ ...source, id }))
    if (listed) return listed.harness === harness ? listed : undefined
    if (this.owners(id, source.machineId).length) return
    const createdAt = this.now()
    return {
      id,
      machineId: source.machineId,
      workspacePath: source.workspacePath,
      harness,
      harnessName: CODEXHOST_HARNESS_LABEL[harness],
      createdAt,
      updatedAt: createdAt,
      title: source.title,
      origin: 'codexhost',
    }
  }

  private matchesBoundary(
    source: CodexHostSessionSummary,
    boundary: number,
    edge: CodexHostSessionSummary['handoff'],
  ): edge is NonNullable<CodexHostSessionSummary['handoff']> {
    return (
      edge?.sourceId === sessionKey(source) &&
      edge.sourceHarness === source.harness &&
      edge.boundary === boundary
    )
  }

  private async verifyHandoffTarget(
    client: CodexHostClient,
    source: CodexHostSessionSummary,
    row: CodexHostSessionSummary,
    pending: NonNullable<SessionRuntime['unresolvedHandoff']>,
    current: () => void,
    scope: AbortSignal,
    inspected?: CodexHostSessionSummary['handoff'],
  ) {
    const { machineId, workspacePath, id, harness } = row
    const key = sessionKey(row)
    const conflict = () =>
      this.options.store.isHidden(key) ||
      this.options.store.relayOwner(key) ||
      this.owners(id, machineId).some(
        (item) => item.workspacePath !== workspacePath || item.worktree || item.harness !== harness,
      )
    if (row.worktree || harness !== pending.input.target || conflict()) return
    const receipt = pending.receipt ?? inspected ?? pending.checked.get(id)
    if (!this.matchesBoundary(source, pending.boundary, receipt)) return
    const check = new AbortController()
    const signal = AbortSignal.any([scope, check.signal])
    const stop = this.directory.watchRemoval(key, check)
    try {
      const [thread, edge, owned] = await Promise.all([
        handoffStage('target', () =>
          this.verifyHandoffThread(client, { ...row, handoff: receipt }, signal),
        ),
        inspected ??
          handoffStage(
            'inspect',
            () => inspectHandoff(client, row, signal),
            (edge) => (isDeepStrictEqual(edge, receipt) ? 'ok' : 'mismatch'),
          ),
        harness === 'codex' ||
          handoffStage(
            'ownership',
            () => this.directory.confirmHarness(client, row, signal),
            (value) => (value ? 'ok' : 'mismatch'),
          ),
      ])
      current()
      if (!owned || !edge || !isDeepStrictEqual(edge, receipt)) return
      if (this.directory.hasError(machineId, workspacePath)) {
        await handoffStage('directory', () =>
          this.directory.refresh(machineId, workspacePath, true),
        )
        current()
      }
      if (signal.aborted || conflict() || !this.directory.attach(row, edge, thread)) return
      const verified = this.ordinaryThread(key)
      if (pending.receipt && pending.targetId === id) this.rememberParticipation(verified)
      return verified
    } finally {
      stop()
      check.abort()
    }
  }

  async reconcileHandoff(key: string) {
    const source = this.ordinaryThread(key)
    const runtime = this.runtime(key)
    const pending = runtime.unresolvedHandoff
    const generation = runtime.generation
    if (!pending || runtime.submitting)
      throw new CodexHostSessionError('STALE', '请刷新会话列表核对交接记录')
    const { connection, client } = this.chatClient(source.machineId)
    const link = this.links.get(connection.id)
    const attempt = link?.attempt
    const scope = link?.handoffScope
    if (!scope) throw new CodexHostSessionError('STALE', '会话状态已变化，请重新核对')
    const sourceCheck = new AbortController()
    const signal = AbortSignal.any([sourceCheck.signal, scope.signal])
    const current = () => {
      this.assertSendConnection(connection, attempt)
      this.requireChat(connection.id)
      if (
        signal.aborted ||
        !link ||
        !this.currentHandoffLink(connection.id, link) ||
        link.handoffScope !== scope ||
        runtime.unresolvedHandoff !== pending ||
        runtime.generation !== generation ||
        this.runtimes.get(key) !== runtime ||
        this.ordinaryThread(key).harness !== source.harness
      )
        throw new CodexHostSessionError('STALE', '会话状态已变化，请重新核对')
    }
    current()
    const stop = this.directory.watchRemoval(key, sourceCheck)
    try {
      const list = await this.directory.refresh(source.machineId, source.workspacePath, true)
      current()
      const candidates = list.sessions.filter(
        (row) =>
          row.harness === pending.input.target &&
          !this.options.store.isHidden(sessionKey(row)) &&
          !pending.previous.has(row.id) &&
          (!pending.targetId || pending.targetId === row.id),
      )
      if (!candidates.length && pending.targetId) {
        const candidate = this.pendingTarget(source, pending.targetId, pending.input.target)
        if (candidate) candidates.push(candidate)
      }
      // Read at most ten new candidates per check. A partial scan cannot establish uniqueness.
      if (pending.checkedScope !== scope) {
        pending.checked.clear()
        pending.checkedScope = scope
      }
      // Across checks, cached matches still require a fresh inspect in this scope.
      const inspected = new Map<string, CodexHostSessionSummary['handoff']>()
      for (const row of candidates) {
        if (pending.receipt || pending.checked.has(row.id)) continue
        if (inspected.size === 10)
          throw new CodexHostSessionError('STALE', '候选较多，请继续核对交接结果，未再次创建')
        const edge = await inspectHandoff(client, row, signal)
        current()
        inspected.set(row.id, edge)
        pending.checked.set(row.id, edge)
      }
      const verified: CodexHostSessionSummary[] = []
      for (const row of candidates) {
        if (!pending.targetId && !this.directory.get(sessionKey(row))) continue
        const match = await this.verifyHandoffTarget(
          client,
          source,
          row,
          pending,
          current,
          signal,
          inspected.get(row.id),
        )
        current()
        if (match) verified.push(match)
      }
      pending.checked.clear()
      if (verified.length) runtime.unresolvedHandoff = undefined
      else if (pending.checkReadiness) {
        // Only probe again on user-requested reconciliation, never resubmit the write.
        const [option] = await this.discover(connection.id, pending.input.target, true)
        current()
        if (!option?.ready)
          throw new CodexHostSessionError(
            'HANDOFF_UNKNOWN',
            '尚未找到交接目标。' +
              (option?.reason || '目标 AI 未就绪') +
              '。原稿已保留，恢复后请再次核对，未重复创建。',
          )
      }
      return verified
    } finally {
      stop()
      if (sourceCheck.signal.aborted || runtime.generation !== generation)
        pending.receipt = undefined
      sourceCheck.abort()
    }
  }

  async handoffHistory(input: CodexHostHistoryInput) {
    const target = this.ordinaryThread(input.sessionId, true)
    const edge = target.handoff
    // An earlier segment may have been archived on its own; its history stays readable.
    const source = this.ordinaryThread(input.sourceId, true)
    if (
      !edge ||
      edge.sourceId !== input.sourceId ||
      edge.sourceHarness !== source.harness ||
      source.workspacePath !== target.workspacePath ||
      source.machineId !== target.machineId ||
      (input.before && input.before > edge.boundary)
    )
      throw new CodexHostSessionError('STALE', '交接来源已变化，请重新打开会话')
    const connection = this.connection(target.machineId)
    const attempt = this.links.get(target.machineId)?.attempt
    const client = this.createClient(connection)
    this.assertSendConnection(connection, attempt)
    return this.remote(connection, async () => {
      await Promise.all([
        this.verifyHandoffThread(client, source),
        this.verifyHandoffThread(client, target),
      ])
      const result = await client.call(
        'codexhost/thread/handoff/history',
        {
          targetThreadId: target.id,
          ...(input.before ? { beforeTurn: input.before } : {}),
        },
        { signal: attempt?.signal },
      )
      this.assertSendConnection(connection, attempt)
      this.ordinaryThread(input.sourceId, true)
      const latest = this.ordinaryThread(input.sessionId, true).handoff
      if (
        latest?.sourceId !== input.sourceId ||
        latest.boundary !== edge.boundary ||
        latest.sourceHarness !== edge.sourceHarness ||
        latest.createdAt !== edge.createdAt
      )
        throw new CodexHostSessionError('STALE', '交接来源已变化')
      return historyPage(result, edge, input.before)
    })
  }

  async sendMessage(input: {
    delegatedMode?: PermissionMode
    onAccepted?: () => void
    check?: (sessionId?: string) => void
    previousTurn?: string
    sessionId: string
    text: string
    images?: TransientImageAttachment[]
    terminalMounts?: string[]
    terminalSelections?: string[]
    allowUnattended?: boolean
    afterStop?: Pick<CodexHostStopInput, 'turnId' | 'epoch'>
  }): Promise<CodexHostSendReceipt> {
    const session = this.session(input.sessionId)
    const { connection, client } = this.chatClient(session.machineId)
    const images = imageInputs(input.images, session.harness)
    const message = messageText(input.text, images.length > 0)
    const runtime = this.runtime(sessionKey(session))
    const link = this.links.get(connection.id)
    const attempt = link?.attempt
    const resets = link?.resets
    // Only the call which actually submitted a turn may claim its pending ID.
    if (runtime.delivery?.state === 'unknown')
      throw new CodexHostSessionError(
        'DELIVERY_UNKNOWN',
        '上一条消息送达待核对，本条未发送，请先核对原会话',
        undefined,
        true,
      )
    if (runtime.switchingModel)
      throw new CodexHostSessionError('STALE', '正在切换模型，请确认结果后再发送')
    if (runtime.submitting || runtime.starting)
      throw new CodexHostSessionError('STALE', '消息正在提交，请勿重复发送')
    this.assertSendConnection(connection, attempt)
    let turnId: string
    runtime.submitting = true
    try {
      if (input.allowUnattended) runtime.unattendedAccepted = true
      if (link) link.lastSend = 'checking-thread'
      try {
        await this.requireFree(
          connection,
          client,
          session,
          input.afterStop,
          input.previousTurn,
          input.check && input.delegatedMode,
        )
        this.assertSendConnection(connection, attempt)
        if (link?.resets !== resets)
          throw new CodexHostSessionError('STALE', '主机状态已重置，消息未发送，请核对原会话')
      } catch (error) {
        if (link)
          link.lastSend =
            error instanceof CodexHostSessionError ? 'preflight-' + error.code : 'preflight-error'
        if (error instanceof CodexHostSessionError && error.code === 'OFFLINE')
          throw new CodexHostSessionError('OFFLINE', '会话核验失败，消息未发送。' + error.message)
        throw error
      }
      runtime.home = undefined
      turnId = await this.startTurn(connection, client, session, message, images, {
        delegatedMode: input.delegatedMode,
        check: input.check,
        terminalMounts: input.terminalMounts,
        terminalSelections: input.terminalSelections,
      })
    } catch (error) {
      if (
        session.harness === 'claude-code' &&
        error instanceof CodexHostSessionError &&
        error.code === 'FAILED' &&
        this.links.get(connection.id)?.state !== 'auth-failed' &&
        !(await this.discover(connection.id, 'claude-code', false, undefined, input.check))[0]
          ?.ready
      ) {
        throw new CodexHostSessionError(
          'FAILED',
          '对端 Claude Code 未就绪或无法核验，请检查 CLI 或新建会话选择其他 AI',
        )
      }
      throw error
    } finally {
      runtime.submitting = false
    }
    input.onAccepted?.()
    this.options.store.touch(sessionKey(session))
    const key = sessionKey(session)
    if (this.options.store.withNotes(session).seenTurnId === undefined)
      this.options.store.annotate(key, { seenTurnId: '' })
    return { turnId }
  }

  /**
   * Continues the same Thread only when that is safe (ADR 0058 §3). `snapshot` makes the Host
   * open the Thread for writing, which Codex allows one program at a time.
   */
  private async requireFree(
    connection: CodexHostConnection,
    client: CodexHostClient,
    session: CodexHostSessionSummary,
    afterStop?: Pick<CodexHostStopInput, 'turnId' | 'epoch'>,
    previousTurn?: string,
    delegatedMode?: PermissionMode,
  ): Promise<void> {
    // A replacement must inspect the actual interruption, even on a cache hit.
    const known =
      afterStop || previousTurn
        ? []
        : knownTurns(this.links.get(connection.id)?.recent?.get(sessionKey(session)))
    const snapshot = await this.remote(connection, () =>
      known.length
        ? client.snapshot(session.id, { knownTurns: known })
        : client.snapshot(session.id),
    )
    const thread = record(snapshot['thread'])
    await this.requireOwnCwd(session, thread)
    if (heldElsewhere(text(thread['nativeSendError']))) throw busyElsewhere()
    if (
      liveApprovalTurn(snapshot) ||
      (Array.isArray(snapshot.interactions) && snapshot.interactions.length)
    )
      throw new CodexHostSessionError('BUSY', '这个会话正在执行，请等它结束后再发送')
    if (snapshot.activeTurnId != null || !Array.isArray(record(snapshot.turnsPage).data))
      throw new CodexHostSessionError('FAILED', '远端会话快照不完整，消息未发送，请刷新会话')
    if (
      previousTurn &&
      projectSnapshot(snapshot, this.runtime(sessionKey(session))).turns.at(-1)?.id !== previousTurn
    )
      throw new CodexHostSessionError('STALE', '远程会话已有其他任务，未追加')
    if (afterStop) {
      const runtime = this.runtime(sessionKey(session))
      const latest = projectSnapshot(snapshot, runtime).turns.at(-1)
      if (
        this.session(sessionKey(session)).archivedAt ||
        record(snapshot.cursor).epoch !== afterStop.epoch ||
        latest?.id !== afterStop.turnId ||
        latest.state !== 'interrupted' ||
        latest.interruptReason !== 'stopped' ||
        runtime.confirmedStop !== afterStop.turnId
      )
        throw new CodexHostSessionError('STALE', '停止状态已变化，新消息保留在队列')
      runtime.confirmedStop = undefined
    }
    this.requireConversationPermission(session, snapshot, delegatedMode)
  }

  private requireConversationPermission(
    session: CodexHostSessionSummary,
    snapshot: Record<string, unknown>,
    permissionMode = this.options.permissionMode?.(),
  ) {
    const mode = text(record(snapshot['configuration'])['effectivePermissionModeId'])
    const own = !session.handoff && this.options.store.get(sessionKey(session)) !== null
    const confined =
      session.harness === 'codex'
        ? // Studio never starts sessions with wider permissions, so a silent Host is fine there.
          mode === undefined
          ? own
          : CONFINED_MODES.has(mode)
        : own || (mode !== undefined && !/bypass|danger|full|yolo|never|auto/i.test(mode))
    if (
      !confined &&
      (permissionMode !== 'full' || (session.handoff && mode === undefined)) &&
      !this.runtime(sessionKey(session)).unattendedAccepted
    )
      throw new CodexHostSessionError(
        'UNATTENDED',
        mode === undefined
          ? 'CodexHost 没有说明这个会话的权限。如果它在那台电脑上被设为完全访问，AI 会不经你确认就修改文件或执行命令'
          : '这个会话的权限不是“只读”或“工作区写入”，AI 可能不经你确认就修改文件或执行命令',
      )
  }

  /** The renderer only names a session; what it works on is checked against that computer. */
  private async requireOwnCwd(
    session: CodexHostSessionSummary,
    thread: Record<string, unknown>,
  ): Promise<void> {
    const cwd = text(thread['cwd'])
    if (thread.id && thread.id !== session.id)
      throw new CodexHostSessionError('STALE', '远端线程与请求不一致')
    if (!cwd) return
    if (!(await this.directory.ownsCwd(session.machineId, session.workspacePath, cwd, session.id)))
      throw new CodexHostSessionError('NOT_FOUND', '这个会话不属于当前项目')
  }

  /**
   * Reading must not take a Thread away from Codex Desktop (ADR 0058 §3): one the Host has not
   * loaded is read from its history; a loaded one from `snapshot`, which also has approvals.
   */
  private async readContent(
    client: CodexHostClient,
    session: CodexHostSessionSummary,
    includeHistory: boolean,
    cache?: SnapshotTurns,
    handoff = false,
  ): Promise<{ snapshot: Record<string, unknown>; elsewhere?: string; fromHistory?: boolean }> {
    let thread: Record<string, unknown> = {}
    if (handoff) thread = await this.verifyHandoffThread(client, session)
    else {
      try {
        thread = record(
          record(await client.call('thread/read', { threadId: session.id, includeTurns: false }))[
            'thread'
          ],
        )
      } catch (error) {
        if (!(error instanceof CodexHostError) || error.code !== 'incompatible') throw error
      }
      await this.requireOwnCwd(session, thread)
    }
    if (record(thread['status'])['type'] !== 'notLoaded') {
      const offered = cache?.get(sessionKey(session))
      const read = async (page: typeof offered) => {
        const snapshot = cache
          ? await client.snapshot(session.id, { knownTurns: knownTurns(page) })
          : await client.snapshot(session.id)
        await this.requireOwnCwd(session, record(snapshot.thread))
        if (handoff && heldElsewhere(text(record(snapshot.thread).nativeSendError)))
          throw busyElsewhere()
        const matches =
          cache &&
          record(snapshot.cursor).epoch === cache.epoch &&
          record(snapshot.thread).id === session.id
        return restoreTurns(snapshot, matches ? page : undefined)
      }
      let snapshot = await read(offered)
      // A malformed delta is never an empty conversation. Retry the read only, once.
      if (!snapshot && offered && this.links.get(session.machineId)?.recent === cache)
        snapshot = await read(undefined)
      if (!snapshot) throw new CodexHostSessionError('FAILED', '远端会话快照不完整，请刷新会话')
      return { snapshot }
    }
    const page = await readTurnPage(client, session.id, includeHistory ? RECENT_TURNS : 1)
    const last = record(Array.isArray(page['data']) ? page['data'][0] : undefined)
    const lastId = text(last['id'])
    const updatedAt = Number(thread['updatedAt']) * 1000
    const elsewhere =
      last['status'] === 'interrupted' &&
      last['completedAt'] == null &&
      this.now() - updatedAt < ELSEWHERE_MS
        ? lastId
        : undefined
    return {
      fromHistory: true,
      snapshot: {
        cursor: { epoch: this.links.get(session.machineId)?.cursor?.epoch },
        turnsPage: page,
        configuration: thread['configuration'],
      },
      ...(elsewhere ? { elsewhere } : {}),
    }
  }

  /** Never delays or fails the conversation: a late or changed value asks for another read. */
  private async refreshContextUsage(
    client: CodexHostClient,
    session: CodexHostSessionSummary,
    runtime: SessionRuntime,
    link: MachineLink,
  ): Promise<void> {
    if (runtime.readingUsage || link.usageUnsupported) return
    runtime.readingUsage = true
    try {
      const usage = codexHostContextUsage(
        await client.call('codexhost/thread/usage/inspect', { threadId: session.id }),
        this.now(),
      )
      const previous = runtime.contextUsage
      if (
        this.disposed ||
        this.links.get(session.machineId) !== link ||
        this.runtimes.get(sessionKey(session)) !== runtime ||
        (usage?.percentage === previous?.percentage && usage?.totalTokens === previous?.totalTokens)
      )
        return
      runtime.contextUsage = usage
      if (hasCodexHostStream(link.state))
        this.emitContentChange(session.machineId, link, session.id, false)
    } catch (error) {
      if (error instanceof CodexHostError && error.code === 'incompatible')
        link.usageUnsupported = true
    } finally {
      runtime.readingUsage = false
    }
  }

  async readSession(
    sessionId: string,
    includeHistory = true,
    mode: boolean | 'handoff' | 'delegation' = true,
  ): Promise<CodexHostSessionView> {
    const automatic = mode === true || mode === 'delegation'
    const session = this.session(sessionId)
    const connection = this.connection(session.machineId)
    const client = this.createClient(connection)
    const watched = this.links.get(connection.id)
    const attempt = watched?.attempt
    const link = watched?.state ?? 'idle'
    if (link === 'auth-failed')
      throw new CodexHostSessionError('FAILED', '令牌失效，请更新登录链接')
    const key = sessionKey(session)
    const runtime = this.runtime(key)
    const generation = runtime.generation
    let snapshot: Record<string, unknown>
    let snapshotTurnCount: number
    let elsewhere: string | undefined
    let historyIncomplete = false
    const ticket = ++runtime.readsStarted
    const refreshRevision = runtime.refreshRevision
    const cache = watched?.recent
    const resets = watched?.resets
    const stale = () =>
      runtime.readsLanded > ticket ||
      runtime.generation !== generation ||
      this.runtimes.get(key) !== runtime ||
      (watched &&
        (watched.attempt !== attempt ||
          attempt?.signal.aborted ||
          watched.resets !== resets ||
          this.links.get(connection.id) !== watched))
    try {
      const content = await this.readContent(
        client,
        session,
        includeHistory,
        cache,
        mode === 'handoff',
      )
      snapshot = content.snapshot
      elsewhere = content.elsewhere
      const page = record(snapshot['turnsPage'])
      const recent = Array.isArray(page['data']) ? page['data'].map(record) : []
      snapshotTurnCount = content.fromHistory ? 0 : recent.length
      const cursor = text(page['nextCursor'])
      if (stale()) throw new CodexHostSessionError('STALE', '会话状态已变化，请刷新后重试')
      // Only a newer reply supersedes this read. Starting another read must not starve updates.
      runtime.readsLanded = ticket
      if (cache && watched?.recent === cache && record(snapshot.thread).id === session.id)
        cache.remember(key, snapshot)
      historyIncomplete = !!cursor && !includeHistory
      if (includeHistory && cursor) {
        const epoch = text(record(snapshot['cursor'])['epoch']) ?? ''
        // An offset cursor can stay at "5" as new turns push the previous fifth turn
        // into history. Reusing the old pages would silently skip those turns.
        const windowIds = JSON.stringify(recent.map((turn) => text(turn.id)))
        let history = runtime.history
        if (
          !history ||
          history.epoch !== epoch ||
          history.cursor !== cursor ||
          history.windowIds !== windowIds ||
          history.until < this.now()
        ) {
          history = {
            epoch,
            cursor,
            windowIds,
            until: this.now() + HISTORY_TTL_MS,
            pages: readOlderTurns(client, session.id, cursor, attempt?.signal),
          }
          runtime.history = history
        }
        const older = await history.pages.catch((error) => {
          if (runtime.history === history) runtime.history = undefined
          if (
            stale() ||
            !(error instanceof CodexHostError) ||
            ['auth', 'local-token-rejected', 'rate-limited', 'not-ready', 'cancelled'].includes(
              error.code,
            )
          )
            throw error
          historyIncomplete = true
          return []
        })
        const ids = new Set(recent.map((turn) => turn['id']))
        snapshot = {
          ...snapshot,
          turnsPage: { data: [...recent, ...older.filter((turn) => !ids.has(turn['id']))] },
        }
      }
    } catch (error) {
      const missing = missingThread(error)
      if (missing) {
        if (stale() || runtime.starting)
          throw new CodexHostSessionError('STALE', '会话状态已变化，请刷新后重试')
        if (missing === 'unloaded') {
          this.invalidate(runtime)
          runtime.approval = undefined
          // Drop stale activity without losing participation, command checks or pending receipts.
          runtime.hasPendingWork = false
          runtime.activeTurn = undefined
          runtime.stopping.clear()
          runtime.elsewhere = undefined
          runtime.retrying = false
          // An unloaded thread can return. Delegation must retry without ending its grant.
          if (mode === 'delegation')
            throw new CodexHostSessionError('STALE', '远端线程暂未加载，请稍后重试')
        } else {
          if (
            this.options.store.participation(key) === 'sent' ||
            this.options.store.pendingMessageId(key)
          )
            this.options.store.annotate(key, {
              participation: undefined,
              pendingMessageId: undefined,
            })
          this.clearRuntime(key)
        }
        return {
          session,
          link,
          turns: [],
          interactions: [],
          removed: true,
          ...(threadDeleted(error) && { threadDeleted: true as const }),
        }
      }
      throw this.mapError(error, connection, attempt)
    }
    if (stale()) throw new CodexHostSessionError('STALE', '会话状态已变化，请刷新后重试')
    if (watched && includeHistory && mode === true)
      void this.refreshContextUsage(client, session, runtime, watched)
    if (runtime.retrying && !runtime.recovery && runtime.refreshRevision === refreshRevision) {
      clearTimeout(runtime.refresh)
      runtime.refresh = undefined
    }
    const epoch = text(record(snapshot['cursor'])['epoch'])
    // A turn that was running under an older epoch was interrupted by the Host restarting.
    if (epoch && runtime.activeTurn && runtime.activeTurn.epoch !== epoch) {
      if (!runtime.reasons.has(runtime.activeTurn.id)) {
        runtime.reasons.set(runtime.activeTurn.id, 'host-restart')
      }
      runtime.activeTurn = undefined
    }
    // A turn Studio knows was stopped here, or cut off by a Host restart, runs nowhere.
    runtime.elsewhere = elsewhere && !runtime.reasons.has(elsewhere) ? elsewhere : undefined
    const pendingMessageId = this.options.store.pendingMessageId(key)
    if (pendingMessageId && !runtime.delivery && !runtime.home && !runtime.starting)
      runtime.delivery = { messageId: pendingMessageId, state: 'unknown' }
    // Host 0.55 can include clientId on the original user item. Only that exact
    // receipt on this thread can settle an ambiguous submit. Text is not evidence.
    if (runtime.delivery?.state === 'unknown') {
      const page = record(snapshot.turnsPage)
      const matches = (Array.isArray(page.data) ? page.data : []).map(record).filter(
        (turn) =>
          text(turn.id) &&
          Array.isArray(turn.items) &&
          turn.items.some((raw: unknown) => {
            const item = record(raw)
            return item.type === 'userMessage' && item.clientId === runtime.delivery?.messageId
          }),
      )
      if (matches.length === 1) {
        if (runtime.pendingImages?.clientId === runtime.delivery.messageId) {
          this.images.confirm(key, text(matches[0].id)!, runtime.pendingImages)
          runtime.pendingImages = undefined
        }
        runtime.delivery = { ...runtime.delivery, state: 'accepted', turnId: text(matches[0].id) }
        if (!runtime.home) this.rememberParticipation(session, true)
        if (watched) watched.lastSend = 'confirmed-by-snapshot'
      }
    }
    const hints = {
      ...runtime,
      snapshotTurnCount,
      projectImages: this.images.project.bind(this.images, key),
    }
    let projected = projectSnapshot(snapshot, hints)
    // A changed event may beat the acknowledgement of turn/start. Don't surface a
    // transient manual card or assume ownership until we know the actual turn ID.
    if (automatic && runtime.starting && projected.interactions.length) {
      await runtime.starting.catch(() => undefined)
      return this.readSession(sessionKey(session), includeHistory, mode)
    }
    if (runtime.automaticTurn?.epoch && epoch && epoch !== runtime.automaticTurn.epoch) {
      this.invalidate(runtime)
      runtime.approval = undefined
    }
    const unadopted = epoch
      ? this.adoptTurn(
          automatic,
          session,
          runtime,
          projected,
          epoch,
          text(record(snapshot.configuration).effectivePermissionModeId),
          ticket,
        )
      : '主机未返回状态版本'
    const turn = runtime.automaticTurn
    if (turn && turn.id === projected.activeTurnId) turn.seen = true
    if (
      turn &&
      runtime.automaticTurn === turn &&
      !projected.activeTurnId &&
      (projected.turns.some(
        (t) =>
          t.id === turn.id && ['completed', 'failed', 'interrupted', 'unknown'].includes(t.state),
      ) ||
        // The Host stores a turn the AI started by itself under a new ID once it ends.
        (turn.seen && !projected.turns.some((t) => t.id === turn.id)))
    ) {
      const last = projected.turns.at(-1)
      if (
        turn.suggestion &&
        epoch &&
        last?.id === turn.id &&
        last.state === 'completed' &&
        !last.summaryOnly &&
        !runtime.stopping.has(turn.id) &&
        !runtime.reasons.has(turn.id) &&
        !projected.interactions.length &&
        projected.suggestion
      )
        publishSuggestion(turn.suggestion, projected.suggestion)
      if (
        turn.allowNewSession &&
        turn.workspaceKey &&
        epoch &&
        last?.id === turn.id &&
        last.state === 'completed' &&
        !last.summaryOnly &&
        !runtime.stopping.has(turn.id) &&
        !runtime.reasons.has(turn.id) &&
        !projected.interactions.length &&
        projected.newSession
      ) {
        const liveMode = this.options.permissionMode?.()
        const effectiveMode: PermissionMode =
          turn.mode === 'strict' || liveMode === 'strict' ? 'strict' : (liveMode ?? turn.mode)
        this.options.onNewSessionAction?.({
          workspaceKey: turn.workspaceKey,
          sourceConversationId: sessionKey(session),
          action: projected.newSession,
          permissionMode: effectiveMode,
        })
      }
      this.retireTurn(runtime, refreshRevision)
    }
    if (
      runtime.home?.turnId &&
      projected.turns.some(
        (t) =>
          t.id === runtime.home?.turnId && ['completed', 'interrupted', 'failed'].includes(t.state),
      )
    )
      runtime.home = undefined
    for (const turn of projected.turns) {
      if (
        turn.id !== projected.activeTurnId &&
        !['running', 'waiting-question', 'waiting-approval', 'stopping'].includes(turn.state)
      ) {
        runtime.stopping.delete(turn.id)
      }
    }
    // Same new-ID case: a turn that is neither running nor listed has ended.
    for (const id of runtime.stopping)
      if (id !== projected.activeTurnId && !projected.turns.some((t) => t.id === id))
        runtime.stopping.delete(id)
    runtime.hasPendingWork = !!projected.activeTurnId || projected.interactions.length > 0
    if (
      runtime.refresh &&
      runtime.refreshRevision === refreshRevision &&
      !runtime.automaticTurn &&
      !runtime.hasPendingWork &&
      !runtime.stopping.size &&
      epoch &&
      runtime.activeTurn?.epoch === epoch &&
      projected.turns.some(
        (t) =>
          t.id === runtime.activeTurn?.id &&
          ['completed', 'interrupted', 'failed'].includes(t.state),
      )
    ) {
      // A read started after the event has already confirmed this exact turn ended.
      clearTimeout(runtime.refresh)
      runtime.refresh = undefined
    }
    // Commit the snapshot before awaiting an approval. A slow reviewer must never write
    // the old busy state back over a newer terminal snapshot.
    if (
      automatic &&
      turn &&
      runtime.automaticTurn === turn &&
      epoch &&
      projected.activeTurnId === turn.id
    ) {
      turn.epoch = epoch
      const handled = new Set<CodexHostRequestId>()
      const answer = async (item: CodexHostInteractionView) => {
        if (
          await this.answerOwned(session, connection, client, runtime, turn, epoch, item, snapshot)
        )
          handled.add(item.requestId)
        // Concurrent reads may share a decision for this turn, but never revive a retired one.
        if (
          runtime.readsLanded > ticket &&
          (runtime.automaticTurn !== turn || runtime.activeTurn?.id !== turn.id)
        )
          throw new CodexHostSessionError('STALE', '会话状态已变化，请刷新后重试')
      }
      if (turn.mode === 'full') await Promise.all(projected.interactions.map(answer))
      else for (const item of projected.interactions) await answer(item)
      if (handled.size) projected = projectSnapshot(snapshot, hints, handled)
    }
    const owned = !!turn && turn.id === projected.activeTurnId && runtime.automaticTurn === turn
    const activeMode = owned
      ? turn.mode
      : runtime.activeTurn &&
          (runtime.activeTurn.id === projected.activeTurnId ||
            (!projected.activeTurnId &&
              projected.interactions.some((item) => item.turnId === runtime.activeTurn?.id)))
        ? runtime.activeTurn.mode
        : undefined
    const effectiveMode = text(record(snapshot.configuration).effectivePermissionModeId)
    const protectedSession =
      !!runtime.home ||
      this.isProtectedParticipation(key) ||
      (!owned && this.isLegacyReadOnlyReview(key, runtime, effectiveMode))
    // Keep Host waiting facts for lifecycle/diagnostics. A UI read must never
    // turn an unverified or unconfirmed full request into a second decision path.
    const pendingFull =
      mode === true &&
      !protectedSession &&
      (activeMode ?? this.options.permissionMode?.()) === 'full' &&
      projected.interactions.some((item) => !item.questions)
    // A Host waiting for an answer need not emit another event. Revisit
    // transient gaps even if the original read came from delegation or IPC.
    const pending = projected.interactions.filter((item) => !item.questions)
    const recoverable =
      pending.length &&
      automatic &&
      !protectedSession &&
      (activeMode ?? this.options.permissionMode?.()) === 'full' &&
      !runtime.elsewhere &&
      !session.archivedAt &&
      this.options.store.isChatEnabled(connection.id) &&
      !runtime.stopping.has(projected.activeTurnId ?? '') &&
      (runtime.supplements?.pending ||
        unadopted === '上一轮尚未确认结束' ||
        !epoch ||
        !projected.activeTurnId ||
        (owned &&
          pending.some((item) => {
            const reply = turn.replies.get(item.requestId)
            return !reply || !!reply.remaining
          })))
    if (recoverable) {
      const identity = fingerprint([
        epoch,
        projected.activeTurnId,
        pending.map((item) => JSON.stringify(item.requestId)).sort(),
      ])
      if (runtime.recovery?.key !== identity) runtime.recovery = { key: identity, reads: 0 }
      if (runtime.recovery.reads < 2 && !runtime.refresh)
        this.schedulePendingRead(key, connection.id, true, runtime.recovery.reads + 1)
    } else if (automatic) {
      if (runtime.recovery && runtime.retrying && runtime.refreshRevision === refreshRevision) {
        clearTimeout(runtime.refresh)
        runtime.refresh = undefined
        runtime.retrying = false
      }
      runtime.recovery = undefined
    }
    const approval = {
      mode: activeMode ?? '未知',
      owned,
      outcome: unadopted ? '未自动应答：' + unadopted : '尚未自动应答',
      ...((owned || !projected.activeTurnId) && runtime.approval),
      ...(protectedSession ? { protected: true } : {}),
      ...(pendingFull
        ? {
            mode: 'full',
            owned,
            outcome: unadopted ? '未自动应答：' + unadopted : '应答未确认',
            notice:
              unadopted === '会话已归档、未开启对话或仅供查看'
                ? '未核实本机参与记录或对话授权，请在 CodexHost 核对当前请求。查看记录和备注不授予代答权限。'
                : unadopted
                  ? '未自动应答：' + unadopted
                  : '远端操作尚未确认，请核对主机状态',
          }
        : {}),
    }
    const noted = this.options.store.withNotes(session)
    const view: CodexHostSessionView = {
      session: noted,
      link,
      epoch,
      ...(projected.effectiveModel ? { effectiveModel: projected.effectiveModel } : {}),
      ...(projected.resolvedModelLabel ? { resolvedModelLabel: projected.resolvedModelLabel } : {}),
      ...(runtime.contextUsage ? { contextUsage: runtime.contextUsage } : {}),
      ...(this.protectedFromBranching(key, runtime) || this.options.store.relayOwner(key)
        ? { fork: false, forkBlock: 'protected' as const }
        : record(record(snapshot.configuration).history).fork === false
          ? { fork: false, forkBlock: 'unsupported' as const }
          : {}),
      ...(historyIncomplete ? { historyIncomplete: true } : {}),
      ...(runtime.delivery ? { delivery: runtime.delivery } : {}),
      approval,
      turns: projected.turns,
      interactions: pendingFull
        ? projected.interactions.filter((item) => item.questions)
        : projected.interactions,
      ...(projected.activeTurnId ? { activeTurnId: projected.activeTurnId } : {}),
    }
    if (!stale() && this.options.notifications && epoch) {
      try {
        if (!this.options.store.isHidden(key) && !this.isUpgradableHome(key)) {
          this.options.notifications.observe(
            { ...view, session: { ...view.session, id: key } },
            epoch,
            automatic,
          )
        }
      } catch {
        recordMainDiagnosticLog('warn', ['[CodexHost] 会话通知处理失败'])
      }
      // A later committed read supersedes a notification-only timer, never an approval retry.
      if (
        runtime.refresh &&
        runtime.notificationRevision === refreshRevision &&
        runtime.refreshRevision === refreshRevision &&
        !runtime.retrying &&
        !runtime.recovery &&
        (automatic || (!runtime.automaticTurn && this.options.permissionMode?.() !== 'full'))
      ) {
        clearTimeout(runtime.refresh)
        runtime.refresh = undefined
        runtime.notificationRevision = undefined
      }
    }
    return view
  }

  /** Studio-side bookkeeping only: the Thread keeps its own title and stays on that computer. */
  updateSession(input: {
    sessionId: string
    title?: string
    annotation?: string
    archived?: boolean
    seenTurnId?: string
  }): CodexHostSessionSummary {
    const session = this.session(input.sessionId)
    if (input.archived) this.invalidate(this.runtime(sessionKey(session)))
    this.options.store.annotate(sessionKey(session), {
      ...(input.title ? { title: input.title } : {}),
      ...(input.annotation !== undefined
        ? { annotation: input.annotation || (session.handoff ? '' : undefined) }
        : {}),
      ...(input.archived !== undefined
        ? { archivedAt: input.archived ? this.now() : undefined }
        : {}),
      ...(input.seenTurnId !== undefined ? { seenTurnId: input.seenTurnId } : {}),
    })
    return this.session(sessionKey(session))
  }

  /** Hides the session in Studio for good; the Thread itself is never deleted (§6). */
  removeSession(sessionId: string): void {
    sessionId = sessionKey(this.session(sessionId))
    this.options.store.annotate(sessionId, { hidden: true })
    this.clearRuntime(sessionId)
  }

  async forgetRemoved(sessionId: string): Promise<void> {
    const view = await this.readSession(sessionId, false, false)
    if (!view.removed) throw new CodexHostSessionError('STALE', '远端会话仍然存在')
    sessionId = sessionKey(view.session)
    this.options.store.forget(sessionId)
    this.directory.forget(sessionId)
    this.clearRuntime(sessionId)
  }

  async steer(input: CodexHostSteerInput): Promise<CodexHostSteerResult> {
    const { sessionId, ref, turnId, epoch } = input
    const session = this.session(sessionId)
    const runtime = this.runtime(sessionKey(session))
    const assertTarget = () => {
      const current = this.session(sessionKey(session))
      if (
        this.disposed ||
        current.archivedAt ||
        current.machineId !== ref.endpointId ||
        current.workspacePath !== ref.path ||
        this.runtimes.get(sessionKey(session)) !== runtime ||
        runtime.elsewhere ||
        runtime.stopping.has(turnId) ||
        runtime.activeTurn?.id !== turnId ||
        runtime.activeTurn.epoch !== epoch
      )
        throw new CodexHostSessionError('STALE', '远端任务已结束或切换，未发送补充')
    }
    assertTarget()
    const { connection, client } = this.chatClient(session.machineId)
    if (runtime.supplements?.turnId !== turnId || runtime.supplements.epoch !== epoch)
      runtime.supplements = { turnId, epoch, receipts: new TurnSupplements<CodexHostSteerResult>() }
    const supplements = runtime.supplements
    return supplements.receipts.submit(input.messageId, async () => {
      const snapshot = await this.remote(connection, () => client.snapshot(session.id))
      const thread = record(snapshot['thread'])
      if (
        text(snapshot['activeTurnId']) !== turnId ||
        text(record(snapshot['cursor'])['epoch']) !== epoch ||
        (thread['id'] && thread['id'] !== session.id)
      )
        throw new CodexHostSessionError('STALE', '远端任务已变化，未发送补充')
      if (heldElsewhere(text(thread['nativeSendError']))) throw busyElsewhere()
      await this.requireOwnCwd(session, thread)
      const external = session.harness !== 'codex' || thread['modelProvider'] === 'codexhost'
      if (external && thread['codexhostSupportsStrictSteer'] !== true)
        throw new CodexHostSessionError('FAILED', '远端版本无法锁定目标任务，请升级 CodexHost')
      assertTarget()
      this.requireConversationPermission(session, snapshot, runtime.activeTurn?.mode)
      this.requireChat(connection.id)
      const owned = runtime.automaticTurn
      const inheritedMode = runtime.activeTurn?.mode
      const generation = runtime.generation
      const current = this.connection(connection.id)
      if (current.token !== connection.token || current.origin !== connection.origin)
        throw new CodexHostSessionError('STALE', '这台电脑的连接已更换')
      supplements.pending = external
      try {
        const content = runtime.home
          ? input.content
          : withRemoteArtifactHint(input.content, (text) => text.length <= MAX_SUPPLEMENT_LENGTH)
        const result = await client.chat('turn/steer', {
          ...steerParams(session.id, turnId, { messageId: input.messageId, content }),
          ...(external ? { codexhostSteerStrictTarget: true } : {}),
        })
        const accepted = text(result['turnId'])
        if (accepted === turnId && (!result['delivery'] || result['delivery'] === 'activeTurn')) {
          if (!runtime.home && runtime.generation === generation)
            this.rememberParticipation(session)
          const owned = runtime.automaticTurn
          if (owned?.id === turnId && owned.epoch === epoch)
            owned.messages = [...owned.messages, input.content].slice(-3)
          return { status: 'received' }
        }
        if (external && result['delivery'] === 'newTurn' && accepted && accepted !== turnId) {
          if (!runtime.home && runtime.generation === generation)
            this.rememberParticipation(session)
          // A supplement keeps the permission of the turn it continues, even in a new turn.
          if (
            owned?.id === turnId &&
            owned.epoch === epoch &&
            runtime.generation === generation &&
            runtime.automaticTurn?.id !== accepted
          ) {
            owned.controller.abort()
            runtime.automaticTurn = {
              ...owned,
              id: accepted,
              suggestion: undefined,
              messages: [...owned.messages, input.content].slice(-3),
              controller: new AbortController(),
              replies: new Map(),
              boundAtRead: runtime.readsStarted,
              seen: false,
            }
          } else if (
            owned?.id !== turnId &&
            inheritedMode &&
            runtime.generation === generation &&
            runtime.activeTurn?.epoch === epoch
          ) {
            runtime.activeTurn = { id: accepted, epoch, mode: inheritedMode }
          }
          return { status: 'received', replacementTurnId: accepted }
        }
      } catch (error) {
        this.mapError(error, connection)
        if (
          error instanceof CodexHostError &&
          ['auth', 'local-token-rejected', 'incompatible'].includes(error.code)
        )
          return { status: 'rejected', error: '远端未接收补充，请检查登录状态和版本' }
      } finally {
        supplements.pending = false
        if (
          external &&
          runtime.generation === generation &&
          this.runtimes.get(sessionKey(session)) === runtime
        )
          this.schedulePendingRead(sessionKey(session), session.machineId, true)
        this.emitSession(session)
      }
      return { status: 'unknown', error: '远端接收未确认，请核对会话，勿重复发送' }
    })
  }

  async interrupt({
    sessionId,
    ref,
    turnId,
    epoch,
    check,
  }: CodexHostStopInput & { check?: () => void }): Promise<void> {
    const session = this.session(sessionId)
    const { connection, client } = this.chatClient(session.machineId)
    const runtime = this.runtime(sessionKey(session))
    if (runtime.elsewhere)
      throw new CodexHostSessionError(
        'BUSY_ELSEWHERE',
        '这一轮由那台电脑上的另一个程序执行，请到那一端停止',
      )
    const assertTarget = () => {
      const current = this.session(sessionKey(session))
      if (
        this.disposed ||
        current.archivedAt ||
        current.machineId !== ref.endpointId ||
        current.workspacePath !== ref.path ||
        this.runtimes.get(sessionKey(session)) !== runtime ||
        runtime.elsewhere ||
        runtime.activeTurn?.id !== turnId ||
        runtime.activeTurn.epoch !== epoch ||
        this.connection(session.machineId).token !== connection.token ||
        this.connection(session.machineId).origin !== connection.origin
      )
        throw new CodexHostSessionError('STALE', '任务已变化，未停止其他任务')
    }
    assertTarget()
    if (runtime.stopping.has(turnId)) return
    this.invalidate(runtime)
    runtime.stopping.add(turnId)
    let restore = () => {}
    try {
      const snapshot = await this.remote(connection, () => client.snapshot(session.id))
      const thread = record(snapshot.thread)
      if (
        snapshot.activeTurnId !== turnId ||
        record(snapshot.cursor).epoch !== epoch ||
        (thread.id && thread.id !== session.id) ||
        heldElsewhere(text(thread.nativeSendError))
      )
        throw new CodexHostSessionError('STALE', '任务已变化，未停止其他任务')
      await this.requireOwnCwd(session, thread)
      assertTarget()
      this.requireChat(connection.id)
      check?.()
      restore = this.tentativeReason(runtime, turnId, 'stopped')
      const generation = runtime.generation
      await client.chat('turn/interrupt', { threadId: session.id, turnId })
      if (runtime.generation === generation) runtime.confirmedStop = turnId
    } catch (error) {
      // A second stop answers "no active turn": the turn has already ended.
      if (error instanceof CodexHostError && /no active turn/i.test(error.message)) return
      runtime.stopping.delete(turnId)
      restore()
      throw this.mapError(error, connection)
    } finally {
      this.emitSession(session)
    }
  }

  async respond(input: CodexHostResponseInput): Promise<void> {
    const session = this.session(input.sessionId)
    const { connection, client } = this.chatClient(session.machineId)
    const runtime = this.runtime(sessionKey(session))
    // Read the current state: the answer must carry the live epoch and a still-pending request.
    const view = await this.readSession(sessionKey(session), false, false)
    const interaction = view.interactions.find((item) => item.requestId === input.requestId)
    if (!interaction || !interaction.epoch || (input.epoch && input.epoch !== interaction.epoch)) {
      throw new CodexHostSessionError('STALE', '这条审批已经处理或失效')
    }
    // A delayed question reply must never become an approval, even when the
    // replacement advertises an action with the same name ("answer").
    if (input.answers !== undefined || input.questionTurnId !== undefined) {
      if (
        !interaction.questions ||
        input.actionId !== 'answer' ||
        !input.epoch ||
        interaction.turnId !== input.questionTurnId
      )
        throw new CodexHostSessionError('STALE', '提问已变化，请刷新后重试')
    }
    if (!interaction.questions && view.approval?.mode === 'full' && !view.approval.protected)
      throw new CodexHostSessionError('STALE', '完全访问下的请求由主进程处理')
    const automatic = runtime.automaticTurn?.replies.get(input.requestId)
    if (automatic && (await automatic.result))
      throw new CodexHostSessionError('STALE', '这条审批已经处理或失效')
    const action = interaction.questions
      ? undefined
      : interaction.actions.find((item) => item.id === input.actionId)
    let result: Record<string, unknown>
    if (interaction.questions) {
      const answers = input.answers
      if (
        !answers ||
        !interaction.questions.length ||
        !Object.keys(answers).length ||
        Object.keys(answers).some((id) => !interaction.questions!.some((q) => q.id === id)) ||
        interaction.questions.some((q) => {
          const values = Object.hasOwn(answers, q.id) ? answers[q.id]! : []
          return (
            (!q.optional && !values.length) ||
            (!q.multiple && values.length > 1) ||
            values.some((v) => !v.trim() || (!q.freeText && !q.choices.includes(v)))
          )
        })
      )
        throw new CodexHostSessionError('FAILED', '请检查问题的回答')
      result = {
        answers: Object.fromEntries(
          Object.entries(answers).map(([id, values]) => [id, { answers: values }]),
        ),
      }
    } else {
      if (!action) throw new CodexHostSessionError('FAILED', '无效的审批选项')
      const home = runtime.home
      if (home && action.effect !== 'deny') {
        const snapshot = await this.remote(connection, () => client.snapshot(session.id))
        if (
          !home.turnId ||
          action.effect !== 'allowOnce' ||
          action.id !== 'accept' ||
          snapshot.activeTurnId !== home.turnId ||
          record(snapshot.cursor).epoch !== interaction.epoch ||
          !matchesHomeCommand(
            snapshot,
            input.requestId,
            session.id,
            home.turnId,
            session.workspacePath,
            home.command,
          )
        )
          throw new CodexHostSessionError('FAILED', '审批命令与确认稿不符，请拒绝该操作')
      }
      result = approvalResponse(interaction, action)
    }
    // Recorded before the answer so the refresh it triggers already shows why the turn ended;
    // undone if CodexHost did not take the answer.
    const restore =
      action?.stopsTurn && interaction.turnId
        ? this.tentativeReason(runtime, interaction.turnId, 'denied')
        : () => {}
    try {
      this.requireChat(connection.id)
      await client.respond({
        epoch: interaction.epoch,
        threadId: session.id,
        requestId: input.requestId,
        result,
      })
    } catch (error) {
      restore()
      if (error instanceof CodexHostError && /generation changed/i.test(error.message)) {
        this.emitSession(session)
        throw new CodexHostSessionError('STALE', 'CodexHost 已重启，正在刷新最新状态')
      }
      throw this.mapError(error, connection)
    }
    this.emitSession(session)
  }

  /** The machine was removed: close its stream and forget its sessions (never remote Threads). */
  forgetMachine(machineId: string): void {
    this.watchedMachines.delete(machineId)
    this.pinnedMachines.delete(machineId)
    this.pendingFollowUpThreads.delete(machineId)
    this.permissionsChanged(machineId)
    const link = this.links.get(machineId)
    if (link) this.stopLink(machineId, link)
    for (const id of this.runtimes.keys())
      if (
        this.machineOf(id) === machineId ||
        this.runtimes.get(id)?.unresolvedHandoff?.input.ref.endpointId === machineId
      )
        this.clearRuntime(id, true)
    this.options.store.forgetMachine(machineId, this.directory.forgetMachine(machineId))
  }

  dispose(): void {
    this.disposed = true
    this.watchedMachines.clear()
    this.pinnedMachines.clear()
    this.pendingFollowUpThreads.clear()
    this.subscribers.clear()
    this.offResume?.()
    this.permissionsChanged()
    for (const [id, link] of this.links) this.stopLink(id, link)
    this.images.clear()
    this.directory.dispose()
  }

  private async startTurn(
    connection: CodexHostConnection,
    client: CodexHostClient,
    session: CodexHostSessionSummary,
    message: string,
    images: CodexHostImageInput[],
    {
      home,
      capability,
      capabilityRef,
      delegatedMode,
      check,
      terminalMounts,
      terminalSelections,
    }: {
      check?: (sessionId?: string) => void
      home?: string
      capability?: CapabilityBinding
      capabilityRef?: RemoteWorkspaceRef
      delegatedMode?: PermissionMode
      terminalMounts?: string[]
      terminalSelections?: string[]
    },
  ) {
    this.requireChat(connection.id)
    const ref = remoteWorkspaceRef(
      {
        endpointId: session.machineId,
        workspaceId: session.workspacePath,
        path: session.workspacePath,
      },
      'codexhost',
    )
    // Resolve only the grants selected for this send, after remote preflight. Keep output
    // out of authorization messages, titles, draft recovery and the queue.
    let promptText = message
    if (terminalMounts?.length || terminalSelections?.length) {
      const context = terminalMounts?.length
        ? this.options.terminalContext?.(terminalMounts, sessionKey(session), ref)
        : []
      if (!context || context.length !== (terminalMounts?.length ?? 0))
        throw new CodexHostSessionError('FAILED', '终端服务不可用，请移除挂载后重试')
      promptText = withTerminalContext(message, context, terminalSelections)
      if (promptText.length > MAX_MESSAGE_CHARS)
        throw new CodexHostSessionError('FAILED', '附加终端输出后消息过长，请缩短输入或移除挂载')
    }
    if (!home && !check && this.options.capabilities) {
      const before = this.links.get(connection.id)
      const attempt = before?.attempt,
        resets = before?.resets
      promptText = await this.options.capabilities.remotePrompt(
        capabilityRef ?? ref,
        sessionKey(session),
        promptText,
        capability,
      )
      if (promptText.length > MAX_MESSAGE_CHARS)
        throw new CodexHostSessionError('FAILED', '附加能力上下文后消息过长，未发送')
      this.requireChat(connection.id)
      this.assertSendConnection(connection, attempt)
      if (this.links.get(connection.id)?.resets !== resets)
        throw new CodexHostSessionError('STALE', '主机状态已变化，消息未发送')
    }
    check?.(sessionKey(session))
    const threadId = session.id
    const runtime = this.runtime(sessionKey(session))
    this.invalidate(runtime)
    runtime.approval = undefined
    const generation = runtime.generation
    // Only the main-process delegation port supplies a check and a captured mode.
    const mode = (check && delegatedMode) || this.options.permissionMode?.()
    const epoch = this.links.get(connection.id)?.cursor?.epoch
    const messageId = randomUUID()
    const link = this.links.get(connection.id)
    const attempt = link?.attempt
    runtime.delivery = undefined
    runtime.pendingImages = undefined
    if (link) link.lastSend = 'submitting'
    const prompt = prepareRemotePrompt(
      promptText,
      check || home || !mode ? undefined : this.options.promptSuggestion,
      sessionKey(session),
      workspaceRefKey(ref)!,
      (text) => text.length <= MAX_MESSAGE_CHARS,
      // Dedicated read-only home requests must never be asked to write files.
      !home && !check,
      !home && !check,
    )
    const receipt = images.length
      ? this.images.submitted(sessionKey(session), messageId, images)
      : undefined
    const starting = client.chat('turn/start', {
      threadId,
      clientUserMessageId: messageId,
      ...(home ? { permissions: ':read-only', approvalPolicy: 'on-request' } : {}),
      input: [...(prompt.text ? [{ type: 'text', text: prompt.text }] : []), ...images],
    })
    runtime.starting = starting
    let id: string | undefined
    try {
      const started = await starting
      id = text(record(started['turn'])['id']) ?? text(started['turnId'])
      if (!id) throw new CodexHostError('protocol', '未收到轮次编号')
      if (receipt && !this.disposed && runtime.generation === generation)
        this.images.confirm(sessionKey(session), id, receipt)
      if (link) link.lastSend = 'accepted'
      if (!home && runtime.generation === generation) this.rememberParticipation(session, true)
    } catch (error) {
      const mapped = this.mapError(error, connection, attempt)
      if (
        error instanceof CodexHostError &&
        (['auth', 'local-token-rejected', 'incompatible', 'rate-limited'].includes(error.code) ||
          (error.code === 'remote-error' &&
            (error.detail.rpcCode !== undefined || heldElsewhere(error.message))))
      ) {
        if (link) link.lastSend = 'rejected'
        throw mapped
      }
      if (link)
        link.lastSend = 'unconfirmed-' + (error instanceof CodexHostError ? error.code : 'error')
      runtime.pendingImages = receipt
      runtime.delivery = { messageId, state: 'unknown' }
      if (!home && runtime.generation === generation) {
        runtime.participated = true
        // An ambiguous send alone never grants participation after a restart.
        // Persist only the receipt ID for an exact match on this scoped thread.
        const key = sessionKey(session)
        if (
          (!this.options.store.get(key) && !this.options.store.participation(key)) ||
          this.isUpgradableHome(key)
        ) {
          try {
            this.options.store.annotate(key, { pendingMessageId: messageId })
          } catch {
            recordMainDiagnosticLog('warn', ['[CodexHost] 未能保存送达核对编号'])
          }
        }
        this.schedulePendingRead(sessionKey(session), session.machineId, true)
      }
      throw new CodexHostSessionError(
        'DELIVERY_UNKNOWN',
        '送达待核对，请查看原会话，避免重复执行。',
        { pendingMessageId: messageId },
      )
    } finally {
      if (runtime.starting === starting) runtime.starting = undefined
    }
    if (home && runtime.home) runtime.home.turnId = id
    if (
      !mode ||
      this.disposed ||
      runtime.generation !== generation ||
      !this.options.store.isChatEnabled(connection.id)
    )
      return id
    runtime.automaticTurn = {
      id,
      suggestion: prompt.target?.(id),
      allowNewSession: prompt.allowNewSession,
      workspaceKey: workspaceRefKey(ref) ?? undefined,
      epoch,
      mode,
      machineId: connection.id,
      workspacePath: session.workspacePath,
      messages: message ? [message] : [],
      controller: new AbortController(),
      replies: new Map(),
      boundAtRead: runtime.readsStarted,
    }
    // A fast Host may have emitted the first approval before turn/start returned.
    this.schedulePendingRead(sessionKey(session))
    return id
  }

  private rememberParticipation(session: CodexHostSessionSummary, allowHomeUpgrade = false) {
    const key = sessionKey(session)
    if (this.isProtectedParticipation(key) && !(allowHomeUpgrade && this.isUpgradableHome(key)))
      return
    this.runtime(key).participated = true
    // Persist a confirmed external send without promoting it to a Studio-created
    // thread (which would also change the silent-Host preflight).
    if (this.options.store.participation(key) !== 'sent') {
      try {
        this.options.store.annotate(key, { participation: 'sent', pendingMessageId: undefined })
      } catch {
        recordMainDiagnosticLog('warn', ['[CodexHost] 未能保存会话参与记录'])
      }
    }
  }

  /**
   * Whether this session, or an ancestor it was delegated or handed off from in the same
   * workspace, was created or worked in from Studio (ADR 0080).
   */
  private participatedInLineage(session: CodexHostSessionSummary): boolean {
    const key = sessionKey(session)
    if (this.isProtectedParticipation(key) || this.options.store.isHidden(key)) return false
    const own = this.runtimes.get(key)?.participated
    if (own !== undefined) return own
    if (this.options.store.participation(key) === 'sent' || this.options.store.get(key) !== null)
      return true
    const seen = new Set([key])
    const queue: string[] = []
    const push = (id: string | undefined) => {
      if (id && !seen.has(id)) {
        seen.add(id)
        queue.push(id)
      }
    }
    push(session.delegation?.parentId)
    push(session.handoff?.sourceId)
    for (let steps = 0; queue.length && steps < 32; steps++) {
      const ancestorKey = queue.shift()!
      const ancestorRuntime = this.runtimes.get(ancestorKey)
      // Explicit read-only review sessions never grant full-access lineage to descendants.
      const participation = this.options.store.participation(ancestorKey)
      if (
        ancestorRuntime?.participated === false ||
        this.isProtectedParticipation(ancestorKey) ||
        this.options.store.isHidden(ancestorKey)
      )
        continue
      const ancestor = this.directory.get(ancestorKey) ?? this.options.store.get(ancestorKey)
      if (
        ancestor &&
        (ancestor.machineId !== session.machineId ||
          ancestor.workspacePath !== session.workspacePath)
      )
        continue
      if (ancestorRuntime?.participated === true || participation === 'sent') return true
      const stored = this.options.store.get(ancestorKey)
      if (
        stored &&
        stored.machineId === session.machineId &&
        stored.workspacePath === session.workspacePath
      )
        return true
      if (ancestor) {
        push(ancestor.delegation?.parentId)
        push(ancestor.handoff?.sourceId)
      }
    }
    return false
  }

  /** Sessions the user works in from Studio, plus their delegated/handed-off descendants. */
  private coversFollowUps(session: CodexHostSessionSummary): boolean {
    return this.options.permissionMode?.() === 'full' && this.participates(session)
  }

  private participates(session: CodexHostSessionSummary): boolean {
    const archived = session.archivedAt ?? this.options.store.withNotes(session).archivedAt
    return (
      !archived &&
      this.options.store.isChatEnabled(session.machineId) &&
      this.participatedInLineage(session)
    )
  }

  private rememberPendingFollowUp(
    machineId: string,
    threadId: string,
    stage: 'unlisted' | 'unlinked',
  ): boolean {
    let map = this.pendingFollowUpThreads.get(machineId)
    if (!map) {
      map = new Map()
      this.pendingFollowUpThreads.set(machineId, map)
    }
    const previous = map.get(threadId)
    const next = previous === 'unlinked' ? 'unlinked' : stage
    map.delete(threadId)
    map.set(threadId, next)
    if (map.size > 64) {
      const oldest = map.keys().next().value
      if (oldest !== undefined) map.delete(oldest)
    }
    return previous !== next
  }

  private scheduleDiscoveredFollowUps(machineId: string, sessionIds: string[] | 'all'): void {
    if (
      this.disposed ||
      this.options.permissionMode?.() !== 'full' ||
      !this.options.store.isChatEnabled(machineId) ||
      !hasCodexHostStream(this.links.get(machineId)?.state)
    )
      return
    const pending = this.pendingFollowUpThreads.get(machineId)
    const ids =
      sessionIds === 'all'
        ? pending
          ? [...pending.keys()]
          : []
        : [...new Set([...sessionIds, ...(pending?.keys() ?? [])])]
    for (const id of ids) {
      const hadPending = pending?.has(id) ?? false
      for (const row of this.owners(id, machineId)) {
        const key = sessionKey(row)
        const existing = this.runtimes.get(key)
        if (!hadPending && !row.delegation && !row.handoff) continue
        if (existing?.elsewhere) continue
        if (!hadPending && existing && !(existing.hasPendingWork && !existing.automaticTurn))
          continue
        if (!this.coversFollowUps(row)) continue
        pending?.delete(id)
        this.schedulePendingRead(key, undefined, true)
      }
    }
    if (pending && !pending.size) this.pendingFollowUpThreads.delete(machineId)
  }

  /**
   * Full access follows the session, not only the turn/start sent from here: the Host opens a new
   * turn when delegated work finishes, and a lost acknowledgement leaves a turn without an owner.
   */
  private adoptTurn(
    automatic: boolean,
    session: CodexHostSessionSummary,
    runtime: SessionRuntime,
    view: ReturnType<typeof projectSnapshot>,
    epoch: string,
    mode: string | undefined,
    ticket: number,
  ): string | undefined {
    const id = view.activeTurnId
    if (!id) return
    const owned = runtime.automaticTurn
    if (runtime.activeTurn?.id !== id) runtime.activeTurn = { id, epoch }
    const active = runtime.activeTurn
    if (owned?.id === id) {
      active.mode = owned.mode
      return
    }
    if (runtime.starting) return '新消息正在发送'
    if (runtime.supplements?.pending && runtime.supplements.epoch === epoch)
      return '补充消息等待确认'
    if (runtime.home) return '首页创建须逐条核对'
    if (runtime.elsewhere) return '由主机上的其他程序执行'
    if (runtime.stopping.has(id)) return '本轮正在停止'
    // Read-only reviews from an earlier run are indexed like any other session.
    if (this.isLegacyReadOnlyReview(sessionKey(session), runtime, mode)) return '只读评审'
    if (!this.participates(session)) return '会话已归档、未开启对话或仅供查看'
    // ADR 0080: only an eligible observation with a known mode binds this Host turn.
    active.mode ??= this.options.permissionMode?.()
    if (active.mode !== 'full') return '本轮未绑定完全访问'
    if (!automatic) return '本次读取不处理审批'
    if (owned && owned.mode !== 'full') {
      const previous = view.turns.find((turn) => turn.id === owned.id)
      // A new active ID is sufficient across full turns, including while
      // history still describes the old one as running. Never upgrade a
      // different, still-live strict/auto turn on ambiguous evidence.
      if (
        previous
          ? view.liveTurnIds.has(owned.id) ||
            !['completed', 'failed', 'interrupted', 'unknown'].includes(previous.state)
          : ticket <= owned.boundAtRead
      )
        return '上一轮尚未确认结束'
    }
    owned?.controller.abort()
    runtime.approval = undefined
    runtime.automaticTurn = {
      id,
      epoch,
      mode: 'full',
      machineId: session.machineId,
      workspacePath: session.workspacePath,
      messages: [],
      controller: new AbortController(),
      replies: new Map(),
      boundAtRead: ticket,
    }
  }

  private schedulePendingRead(id: string, sourceMachineId?: string, followUp = false, retry = 0) {
    const runtime = followUp ? this.runtime(id) : this.runtimes.get(id)
    const turn = runtime?.automaticTurn
    if (!runtime || !(followUp || turn || runtime.hasPendingWork || runtime.stopping.size)) return
    const machineId = turn?.machineId ?? this.machineOf(id)
    const recovery = runtime.recovery
    if (
      !machineId ||
      (sourceMachineId && machineId !== sourceMachineId) ||
      (!hasCodexHostStream(this.links.get(machineId)?.state) &&
        !(recovery && !this.links.has(machineId)))
    )
      return
    // Coalesce events without moving the deadline. An in-flight read covers only prior events.
    runtime.refreshRevision++
    if (runtime.refresh && !runtime.retrying) return
    clearTimeout(runtime.refresh)
    runtime.retrying = retry > 0
    const attempt = this.links.get(machineId)?.attempt
    runtime.refresh = setTimeout(() => {
      runtime.refresh = undefined
      runtime.retrying = false
      if (this.disposed || this.runtimes.get(id) !== runtime) return
      const { generation, refreshRevision, readsLanded } = runtime
      const link = this.links.get(machineId)
      if (retry && (link?.attempt !== attempt || attempt?.signal.aborted || link?.rateLimited))
        return
      if (retry && recovery && runtime.recovery === recovery) recovery.reads++
      void this.readSession(
        id,
        false,
        !!runtime.automaticTurn ||
          runtime.activeTurn?.mode === 'full' ||
          this.options.permissionMode?.() === 'full',
      ).catch((error) => {
        // Retry reads only. A successful read, new event or replacement link wins.
        if (
          retry < 2 &&
          error instanceof CodexHostSessionError &&
          error.code === 'OFFLINE' &&
          !this.disposed &&
          this.runtimes.get(id) === runtime &&
          runtime.generation === generation &&
          runtime.refreshRevision === refreshRevision &&
          runtime.readsLanded === readsLanded &&
          (link || recovery) &&
          this.links.get(machineId) === link &&
          link?.attempt === attempt &&
          !attempt?.signal.aborted &&
          !link?.rateLimited
        )
          this.schedulePendingRead(id, machineId, followUp, retry + 1)
      })
    }, [250, 1000, 3000][retry])
  }

  private async answerOwned(
    session: CodexHostSessionSummary,
    connection: CodexHostConnection,
    client: CodexHostClient,
    runtime: SessionRuntime,
    turn: OwnedTurn,
    epoch: string,
    item: CodexHostInteractionView,
    snapshot: Record<string, unknown>,
  ): Promise<boolean> {
    const valid = () =>
      !this.disposed &&
      this.runtimes.get(sessionKey(session)) === runtime &&
      runtime.automaticTurn === turn &&
      runtime.activeTurn?.id === turn.id &&
      !runtime.elsewhere &&
      !turn.controller.signal.aborted &&
      !runtime.stopping.has(turn.id) &&
      turn.machineId === session.machineId &&
      turn.workspacePath === session.workspacePath &&
      this.options.store.isChatEnabled(connection.id) &&
      this.options.connections.get(connection.id)?.token === connection.token &&
      this.options.connections.get(connection.id)?.origin === connection.origin &&
      (!this.links.get(connection.id)?.cursor ||
        this.links.get(connection.id)?.cursor?.epoch === epoch)
    if (
      !valid() ||
      item.questions ||
      item.turnId !== turn.id ||
      (!runtime.home && this.isProtectedParticipation(sessionKey(session))) ||
      session.archivedAt ||
      heldElsewhere(text(record(snapshot.thread).nativeSendError))
    )
      return false
    const full = turn.mode === 'full'
    const identity = full
      ? approvalIdentity(snapshot, item.requestId, session.id, turn.id)
      : undefined
    const operation = hostOperation(
      snapshot,
      item.requestId,
      session.id,
      turn.id,
      session.workspacePath,
    )
    if (
      runtime.home &&
      (runtime.home.turnId !== turn.id ||
        !matchesHomeCommand(
          snapshot,
          item.requestId,
          session.id,
          turn.id,
          session.workspacePath,
          runtime.home.command,
        ))
    )
      return false
    if (
      !full &&
      (session.harness !== 'codex' || !item.native || !operation || !this.options.authorize)
    ) {
      runtime.approval = { mode: turn.mode, owned: true, outcome: '请求信息不完整或需要本人确认' }
      return false
    }
    const digest = full ? identity?.digest : fingerprint([item.actions, operation, item.questions])
    if (!digest) return false
    const previous = turn.replies.get(item.requestId)
    if (previous && (previous.digest !== digest || !previous.remaining))
      return previous.digest === digest && previous.result
    let remaining = previous?.remaining ?? 3
    let retryOnRead = false
    const decide = async () => {
      let result: Record<string, unknown>
      let outcome = '完全访问'
      let notice: string | undefined
      const authorize = (candidate = operation) =>
        candidate &&
        this.options.authorize?.({
          operation: candidate,
          conversationId: 'codexhost-' + fingerprint([session.machineId, session.id]),
          runId: turn.id,
          permissionMode: turn.mode,
          messages: [...turn.messages],
          signal: turn.controller.signal,
        })
      if (full) {
        const candidates = identity?.commands.map((command) => ({
          toolName: 'Bash' as const,
          params: { command, cwd: session.workspacePath },
          workspacePath: session.workspacePath,
        }))
        const decisions = candidates?.length
          ? await Promise.all(candidates.map((candidate) => authorize(candidate)))
          : [await authorize()]
        const decision = decisions.find((value) => value && value.behavior !== 'allow')
        if (decision) {
          const deny = item.actions.find(
            (a) => a.effect === 'deny' && (!item.native || a.id === 'decline' || a.id === 'cancel'),
          )
          if (!deny) return false
          result = approvalResponse(item, deny)
          outcome = '策略拒绝'
          notice = decision.reason
        } else {
          if (!identity?.allowId) return false
          result = approvalResponse(item, {
            id: identity.allowId,
            effect: 'allowOnce',
          })
        }
      } else {
        if (!operation || !this.options.authorize) return false
        const allow = item.actions.find((a) => a.effect === 'allowOnce' && a.id === 'accept')
        if (!allow) return false
        const decision = await authorize()
        if (!decision) return false
        if (!valid()) return false
        if (decision.behavior === 'confirm') {
          runtime.approval = {
            mode: turn.mode,
            owned: true,
            outcome: decision.reason ?? '当前策略要求确认',
          }
          return false
        }
        const action =
          decision.behavior === 'allow'
            ? allow
            : (item.actions.find((a) => a.effect === 'deny' && a.id === 'decline') ??
              item.actions.find((a) => a.effect === 'deny' && a.id === 'cancel'))
        if (!action) return false
        result = approvalResponse(item, action)
        outcome =
          decision.behavior === 'deny' ? '审核拒绝' : decision.reason ? '审核通过' : '规则放行'
        notice = decision.reason
        // An independent review can take up to 45 seconds. Recheck even the fast path:
        // another client may have already answered, stopped or replaced this request.
        const fresh = await client.snapshot(session.id)
        if (
          !valid() ||
          heldElsewhere(text(record(fresh.thread).nativeSendError)) ||
          record(fresh.cursor).epoch !== epoch ||
          fresh.activeTurnId !== turn.id
        )
          return false
        const current = projectSnapshot(fresh, runtime).interactions.find(
          (i) => i.requestId === item.requestId,
        )
        if (
          !current ||
          current.turnId !== turn.id ||
          !current.native ||
          fingerprint([
            current.actions,
            hostOperation(fresh, item.requestId, session.id, turn.id, session.workspacePath),
            current.questions,
          ]) !== digest
        )
          return false
      }
      if (!valid()) return false
      this.requireChat(connection.id)
      const restore =
        result.decision === 'cancel' ? this.tentativeReason(runtime, turn.id, 'denied') : undefined
      try {
        for (;;) {
          remaining--
          try {
            await client.respond({ epoch, threadId: session.id, requestId: item.requestId, result })
            break
          } catch (error) {
            // An ambiguous transport failure is never a reason to replay blindly.
            // Only the exact same still-pending Host request can be retried.
            if (
              !full ||
              runtime.home ||
              !valid() ||
              !remaining ||
              (error instanceof CodexHostError &&
                !['timeout', 'unreachable', 'not-ready'].includes(error.code))
            )
              throw error
            const fresh = await client.snapshot(session.id).catch((error) => {
              // A disconnect may also prevent the verification read. Only a later
              // snapshot matching this digest may consume the remaining attempts.
              retryOnRead =
                error instanceof CodexHostError &&
                ['timeout', 'unreachable', 'not-ready'].includes(error.code)
              throw error
            })
            await this.requireOwnCwd(session, record(fresh.thread))
            if (
              !valid() ||
              record(fresh.cursor).epoch !== epoch ||
              heldElsewhere(text(record(fresh.thread).nativeSendError)) ||
              this.isProtectedParticipation(sessionKey(session)) ||
              liveApprovalTurn(fresh, undefined, turn.id) !== turn.id ||
              approvalIdentity(fresh, item.requestId, session.id, turn.id)?.digest !== digest
            )
              throw error
            this.requireChat(connection.id)
          }
        }
      } catch (error) {
        restore?.()
        throw error
      }
      if (valid()) runtime.approval = { mode: turn.mode, owned: true, outcome, notice }
      if (!this.disposed) this.emitSession(session)
      return true
    }
    const result: Promise<boolean> = decide().catch((error) => {
      this.mapError(error, connection)
      if (valid())
        runtime.approval = {
          mode: turn.mode,
          owned: true,
          outcome: '应答未确认',
          notice: '应答未确认，请核对主机状态',
        }
      const cached = turn.replies.get(item.requestId)
      if (retryOnRead && valid() && cached?.result === result) cached.remaining = remaining
      return false
    })
    turn.replies.set(item.requestId, { digest, result })
    return result
  }

  private chatClient(machineId: string) {
    const connection = this.connection(machineId)
    this.requireChat(machineId)
    return { connection, client: this.createClient(connection) }
  }

  private requireChat(machineId: string): void {
    if (!this.options.store.isChatEnabled(machineId))
      throw new CodexHostSessionError('CHAT_DISABLED', '这台电脑还没有开启对话')
    if (this.links.get(machineId)?.state === 'auth-failed')
      throw new CodexHostSessionError('FAILED', '令牌失效，请更新登录链接')
  }

  private async remote<T>(connection: CodexHostConnection, call: () => Promise<T>): Promise<T> {
    const attempt = this.links.get(connection.id)?.attempt
    try {
      return await call()
    } catch (error) {
      throw this.mapError(error, connection, attempt)
    }
  }

  private mapError(
    error: unknown,
    connection: CodexHostConnection,
    attempt?: AbortController,
  ): Error {
    if (error instanceof CodexHostSessionError) return error
    if (error instanceof CodexHostError) {
      if (error.code === 'auth' || error.code === 'local-token-rejected') {
        const link = this.links.get(connection.id)
        const current = this.options.connections.get(connection.id)
        if (
          link &&
          (!attempt || link.attempt === attempt) &&
          current?.token === connection.token &&
          current.origin === connection.origin &&
          link.state !== 'identity-mismatch' &&
          link.state !== 'auth-failed'
        ) {
          if (this.options.routes?.managed(connection.id)) link.attempt?.abort(error)
          else {
            link.controller.abort()
            this.setLinkState(connection.id, link, 'auth-failed', [])
          }
        }
        return new CodexHostSessionError('FAILED', '令牌失效，请更新登录链接')
      }
      if (error.code === 'not-ready' || /CH is disconnected/i.test(error.message)) {
        this.disconnectAttempt(connection.id, attempt)
        return new CodexHostSessionError('OFFLINE', '请求时 CodexHost 尚未就绪')
      }
      if (error.code === 'timeout' || error.code === 'unreachable')
        return new CodexHostSessionError(
          'OFFLINE',
          error.code === 'timeout' ? '本次 CodexHost 请求超时' : '本次请求未能连接到 CodexHost',
        )
      if (heldElsewhere(error.message)) return busyElsewhere()
      return new CodexHostSessionError(
        'FAILED',
        error.message.replaceAll(connection.token, '[已隐藏]'),
      )
    }
    return new CodexHostSessionError(
      'FAILED',
      error instanceof Error ? error.message.replaceAll(connection.token, '[已隐藏]') : '操作失败',
    )
  }

  private session(id: string): CodexHostSessionSummary {
    if (this.owners(id).length !== 1)
      throw new CodexHostSessionError('NOT_FOUND', '找不到这个会话或归属冲突')
    const remote = this.directory.get(id)
    const session = remote ? this.describe(remote) : this.options.store.get(id)
    if (!session) throw new CodexHostSessionError('NOT_FOUND', '找不到这个会话')
    return session
  }

  private connection(machineId: string): CodexHostConnection {
    const link = this.links.get(machineId)
    if (
      link?.localOffline ||
      (link?.rateLimited && link.retryAt && link.retryAt > Date.now()) ||
      link?.state === 'incompatible'
    )
      throw new CodexHostSessionError(
        'OFFLINE',
        link.localOffline
          ? '本机已断网'
          : link.state === 'incompatible'
            ? '主机版本不兼容'
            : '主机正在限流',
      )
    if (link?.state === 'identity-mismatch')
      throw new CodexHostSessionError('FAILED', '主机身份不符，请核对连接')
    const connection = this.options.connections.get(machineId)
    if (!connection)
      throw new CodexHostSessionError(
        'NOT_FOUND',
        '这台电脑的连接已移除，请到「设置 → CodexHost」重新添加',
      )
    return connection
  }

  private runtime(sessionId: string): SessionRuntime {
    let runtime = this.runtimes.get(sessionId)
    if (!runtime) {
      runtime = {
        reasons: new Map(),
        stopping: new Set(),
        refreshRevision: 0,
        readsStarted: 0,
        readsLanded: 0,
      }
      this.runtimes.set(sessionId, runtime)
    }
    return runtime
  }

  /** Sets an interrupt reason and returns how to put the previous one back. */
  private tentativeReason(
    runtime: SessionRuntime,
    turnId: string,
    reason: CodexHostInterruptReason,
  ): () => void {
    const previous = runtime.reasons.get(turnId)
    runtime.reasons.set(turnId, reason)
    return () => {
      if (runtime.reasons.get(turnId) !== reason) return
      if (previous) runtime.reasons.set(turnId, previous)
      else runtime.reasons.delete(turnId)
    }
  }

  private emitSession(session: CodexHostSessionSummary): void {
    this.notifyChange({
      machineId: session.machineId,
      link: this.links.get(session.machineId)?.state ?? 'idle',
      sessionIds: [session.id],
    })
  }

  // ---- change notifications (§7) ----

  checkAccess(machineId: string): void {
    const link = this.links.get(machineId)
    if (link?.localOffline) throw new CodexHostError('unreachable', '本机已断网')
    if (link?.state === 'incompatible') throw new CodexHostError('incompatible', '主机版本不兼容')
    if (link?.state === 'identity-mismatch') throw new CodexHostIdentityError()
    if (link?.state === 'auth-failed') throw new CodexHostError('auth', '令牌失效，请更新登录链接')
    if (link?.rateLimited && link.retryAt && link.retryAt > Date.now())
      throw new CodexHostError('rate-limited', '主机正在限流，请等候自动重试。', {
        retryAfterSec: Math.ceil((link.retryAt - Date.now()) / 1000),
      })
  }

  retryConnection(machineId: string): boolean {
    this.checkAccess(machineId)
    const link = this.links.get(machineId)
    if (!link || link.state === 'online') return false
    if (
      link.retryNow &&
      (link.lastManual === undefined || this.now() - link.lastManual >= 10_000)
    ) {
      link.lastManual = this.now()
      link.retryNow()
    }
    return true
  }

  async prepareMachine(machineId: string) {
    if (!this.links.has(machineId)) await this.options.routes?.ensure(machineId)
  }

  private startLink(machineId: string, previous?: MachineLink): void {
    const link: MachineLink = { retries: 0, state: 'idle', controller: new AbortController() }
    this.links.set(machineId, link)
    if (previous) {
      link.handoffConnection = previous.handoffConnection
      link.handoffReady = previous.handoffReady
      link.cursor = previous.cursor
      link.replayThrough = previous.cursor
      link.retries = previous.retries + 1
    }
    const routes = this.options.routes
    if (routes && !this.options.connections.get(machineId)?.studioPeer)
      routes.watch(machineId, {
        cursor: () => link.cursor,
        online: () => hasCodexHostStream(link.state),
        limitedUntil: () => (link.rateLimited ? link.retryAt : undefined),
        changed: () => {
          if (this.links.get(machineId) !== link || link.selecting) return
          this.options.invalidateFileAccess?.(machineId)
          // Preserve session runtimes, approvals, delivery receipts and the replay cursor.
          this.stopLink(machineId, link, true)
          this.startLink(machineId, link)
        },
      })
    if (
      !previous ||
      !hasCodexHostStream(previous.state) ||
      this.options.connections.get(machineId)?.routePending
    )
      this.setLinkState(machineId, link, 'connecting', [])
    void this.runLink(machineId, link)
  }

  private stopLink(machineId: string, link: MachineLink, handover = false): void {
    if (!handover) {
      this.options.routes?.unwatch(machineId)
      this.pendingFollowUpThreads.delete(machineId)
    }
    link.controller.abort()
    clearTimeout(link.offlineTimer)
    if (link.timer) clearTimeout(link.timer)
    this.clearContentNotify(link)
    this.clearLagResync(link)
    this.links.delete(machineId)
    this.directory.pause(machineId)
  }

  private clearContentNotify(link: MachineLink): void {
    if (link.contentNotifyTimer) clearTimeout(link.contentNotifyTimer)
    link.contentNotifyTimer = undefined
    link.contentNotifyIds = undefined
  }

  private clearLagResync(link: MachineLink): void {
    if (link.lagResyncTimer) clearTimeout(link.lagResyncTimer)
    link.lagResyncTimer = undefined
    link.lagResyncPending = false
  }

  private flushLagResync(machineId: string, link: MachineLink): void {
    if (!link.deferBackground) this.directory.noteEvent(machineId, 'thread/started')
    this.notifyChange({
      machineId,
      link: link.state,
      sessionIds: 'all',
    })
    for (const id of this.runtimes.keys()) this.schedulePendingRead(id, machineId)
  }

  private scheduleLagResync(machineId: string, link: MachineLink): void {
    if (link.lagResyncTimer) {
      link.lagResyncPending = true
      return
    }
    this.flushLagResync(machineId, link)
    const arm = () => {
      link.lagResyncTimer = setTimeout(() => {
        link.lagResyncTimer = undefined
        const pending = link.lagResyncPending
        link.lagResyncPending = false
        if (
          !pending ||
          this.disposed ||
          this.links.get(machineId) !== link ||
          !hasCodexHostStream(link.state)
        )
          return
        this.flushLagResync(machineId, link)
        arm()
      }, LAG_RESET_NOTIFY_MS)
    }
    arm()
  }

  private armContentNotifyCooldown(machineId: string, link: MachineLink): void {
    link.contentNotifyTimer = setTimeout(() => {
      link.contentNotifyTimer = undefined
      const pending = link.contentNotifyIds
      link.contentNotifyIds = undefined
      if (
        !pending?.size ||
        this.disposed ||
        this.links.get(machineId) !== link ||
        !hasCodexHostStream(link.state)
      )
        return
      this.notifyChange({
        machineId,
        link: link.state,
        sessionIds: [...pending],
        contentOnly: true,
      })
      // Keep cooling down after a trailing flush so continuous streams emit at most once per window.
      if (!this.disposed && this.links.get(machineId) === link && hasCodexHostStream(link.state)) {
        this.armContentNotifyCooldown(machineId, link)
      }
    }, CONTENT_NOTIFY_MS)
  }

  private emitContentChange(
    machineId: string,
    link: MachineLink,
    threadId: string,
    immediate: boolean,
  ): void {
    if (immediate) {
      const ids = link.contentNotifyIds
      this.clearContentNotify(link)
      const sessionIds = ids ? [...new Set([...ids, threadId])] : [threadId]
      this.notifyChange({
        machineId,
        link: link.state,
        sessionIds,
        contentOnly: true,
        urgent: true,
      })
      return
    }
    if (link.contentNotifyTimer) {
      ;(link.contentNotifyIds ??= new Set()).add(threadId)
      return
    }
    this.notifyChange({ machineId, link: link.state, sessionIds: [threadId], contentOnly: true })
    this.armContentNotifyCooldown(machineId, link)
  }

  private async runLink(machineId: string, link: MachineLink): Promise<void> {
    const retry = new CodexHostRetry(this.options.random)
    let first = true
    while (!this.disposed && this.links.get(machineId) === link) {
      const routes = this.options.routes
      if (routes?.managed(machineId)) {
        link.selecting = true
        try {
          await routes.ensure(machineId)
        } finally {
          link.selecting = false
        }
        if (this.links.get(machineId) !== link || link.controller.signal.aborted) return
      }
      const connection = this.options.connections.get(machineId)
      if (!connection) {
        this.stopLink(machineId, link)
        return
      }
      const bound = link.handoffConnection
      if (
        !link.cursor ||
        bound?.origin !== connection.origin ||
        bound.token !== connection.token ||
        bound.studioPeer !== connection.studioPeer
      )
        link.handoffReady = undefined
      link.handoffConnection = {
        origin: connection.origin,
        token: connection.token,
        studioPeer: connection.studioPeer,
      }
      const kind = parseCodexHostOrigin(connection.origin).kind
      const offline = () =>
        !routes?.managed(machineId) &&
        kind !== 'loopback' &&
        this.options.networkOnline?.() === false
      if (offline()) {
        link.localOffline = true
        link.lastDisconnect = 'local-offline'
        this.setLinkState(machineId, link, 'offline', [])
        await new Promise<void>((resolve) => {
          const done = () => {
            clearInterval(timer)
            link.controller.signal.removeEventListener('abort', done)
            resolve()
          }
          const timer = setInterval(() => {
            if (!offline()) done()
          }, 1000)
          link.controller.signal.addEventListener('abort', done, { once: true })
        })
        link.localOffline = false
        if (link.controller.signal.aborted) return
        this.setLinkState(machineId, link, 'connecting', [])
        continue
      }
      if (!first) link.retries++
      first = false
      let rateWait = 0
      let openedAt: number | undefined
      let stableTimer: ReturnType<typeof setTimeout> | undefined
      let stage = 'events'
      link.steady = false
      link.deferBackground = retry.flapping
      const attempt = new AbortController()
      link.recent = undefined
      link.attempt = attempt
      link.handoffScope = new AbortController()
      attempt.signal.addEventListener('abort', () => link.handoffScope?.abort(), { once: true })
      const abortAttempt = () => attempt.abort()
      link.controller.signal.addEventListener('abort', abortAttempt, { once: true })
      const monitor =
        this.options.networkOnline && kind !== 'loopback'
          ? setInterval(() => {
              if (offline()) attempt.abort('local-offline')
            }, 1000)
          : undefined
      try {
        // Relay v2 verifies the manifest first, including any pre-handshake node fallback.
        const openTimeout = 5000 + (kind === 'relay-v2' ? CODEXHOST_REQUEST_TIMEOUT_MS : 0)
        const connecting = setTimeout(() => attempt.abort('open-timeout'), openTimeout)
        const prepared = routes?.take(machineId, attempt.signal)
        let stream: ReadableStream<Uint8Array>
        let client: CodexHostClient
        try {
          client = prepared?.client ?? this.createClient(connection)
          stream = prepared?.stream ?? (await client.openEvents(link.cursor, attempt.signal))
        } finally {
          clearTimeout(connecting)
        }
        // Don't consume even the first hello or reset backoff until the Host answers.
        // Studio peers have their own status handshake and may share files without AI.
        try {
          attempt.signal.throwIfAborted()
          link.supportsKnownTurns = client.supportsKnownTurns
          link.handoffReady = connection.studioPeer
            ? false
            : client.supportsKnownTurns || (connection.remoteNodeId ? false : link.handoffReady)
          stage = 'rpc'
          if (!prepared && !connection.studioPeer) await verifyCodexHostRpc(client, attempt.signal)
          stage = 'stream'
          attempt.signal.throwIfAborted()
        } catch (error) {
          await stream.cancel().catch(() => {})
          throw error
        }
        await this.consume(machineId, link, stream, attempt, () => {
          if (openedAt !== undefined) return
          openedAt = this.now()
          const confirmStable = async () => {
            if (attempt.signal.aborted) return
            if (link.state === 'checking') {
              stableTimer = setTimeout(() => void confirmStable(), 1000)
              return
            }
            try {
              if (link.retries && !connection.studioPeer) await this.probe(link, client, attempt)
              if (!attempt.signal.aborted && link.state === 'online') {
                retry.stable()
                link.steady = true
                if (link.deferBackground) {
                  link.deferBackground = false
                  this.directory.resume(machineId)
                  this.setLinkState(machineId, link, 'online', [], true)
                }
              }
            } catch (error) {
              attempt.abort(error)
            }
          }
          stableTimer = setTimeout(() => void confirmStable(), STABLE_MS)
        })
        attempt.signal.throwIfAborted()
        link.lastDisconnect = 'stream-eof'
        routes?.disconnected(connection, undefined, !link.steady)
      } catch (caught) {
        if (this.links.get(machineId) !== link || link.controller.signal.aborted) return
        const reason: unknown = attempt.signal.reason
        const error = reason instanceof CodexHostError ? reason : caught
        link.lastDisconnect = disconnectReasonOf(stage, reason, error)
        if (routes?.managed(machineId)) {
          routes.disconnected(connection, error, openedAt !== undefined && !link.steady)
        } else {
          if (
            error instanceof CodexHostError &&
            !(error instanceof CodexHostIdentityError) &&
            error.code === 'incompatible'
          ) {
            this.setLinkState(machineId, link, 'incompatible', 'all')
            return
          }
          if (error instanceof CodexHostIdentityError) {
            this.setLinkState(machineId, link, 'identity-mismatch', 'all')
            return
          }
          if (error instanceof CodexHostError && error.code === 'rate-limited')
            rateWait = (error.detail.retryAfterSec ?? 60) * 1000
          if (
            error instanceof CodexHostError &&
            (error.code === 'auth' || error.code === 'local-token-rejected')
          ) {
            // An invalid token stops retrying until the user updates the connection.
            this.setLinkState(machineId, link, 'auth-failed', 'all')
            return
          }
        }
      } finally {
        clearTimeout(stableTimer)
        link.probe = undefined
        link.attempt = undefined
        attempt.abort()
        clearInterval(monitor)
        link.controller.signal.removeEventListener('abort', abortAttempt)
      }
      if (link.controller.signal.aborted || this.links.get(machineId) !== link) return
      if (offline() && !rateWait) continue
      const delay = Math.max(
        retry.delay(this.now(), openedAt !== undefined && !link.steady),
        rateWait,
      )
      link.retryAt = Date.now() + delay
      link.rateLimited = rateWait > 0
      if (link.state !== 'offline' && link.state !== 'reconnecting') {
        this.setLinkState(machineId, link, 'reconnecting', [])
        link.offlineTimer = setTimeout(() => {
          if (link.state === 'reconnecting') this.setLinkState(machineId, link, 'offline', [])
        }, OFFLINE_AFTER_MS)
      } else this.setLinkState(machineId, link, link.state, [])
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(link.timer)
          clearInterval(networkMonitor)
          link.retryNow = undefined
          link.retryAt = undefined
          link.rateLimited = false
          link.controller.signal.removeEventListener('abort', done)
          resolve()
        }
        const networkMonitor =
          !rateWait && this.options.networkOnline && kind !== 'loopback'
            ? setInterval(() => {
                if (offline()) done()
              }, 1000)
            : undefined
        if (!rateWait) link.retryNow = done
        link.timer = setTimeout(done, delay)
        link.controller.signal.addEventListener('abort', done, { once: true })
      })
    }
  }

  private async consume(
    machineId: string,
    link: MachineLink,
    stream: ReadableStream<Uint8Array>,
    attempt: AbortController,
    onOnline: () => void,
  ): Promise<void> {
    const reader = stream.getReader()
    const cancel = () => void reader.cancel().catch(() => {})
    attempt.signal.addEventListener('abort', cancel, { once: true })
    const decoder = new TextDecoder()
    let buffer = ''
    let idle = setTimeout(() => attempt.abort('stream-idle'), STREAM_IDLE_MS)
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done || attempt.signal.aborted || this.links.get(machineId) !== link) return
        clearTimeout(idle)
        idle = setTimeout(() => attempt.abort('stream-idle'), STREAM_IDLE_MS)
        buffer += decoder.decode(value, { stream: true })
        for (;;) {
          const frame = readCodexHostEventLine(buffer)
          if (!frame) break
          buffer = frame.rest
          if (frame.line) {
            const decision = decideCodexHostStreamEvent(frame.line, link)
            this.applyStreamEvent(machineId, link, decision, onOnline)
          }
        }
      }
    } finally {
      clearTimeout(idle)
      attempt.signal.removeEventListener('abort', cancel)
      cancel()
    }
  }

  private resetHandoffEpoch(link: MachineLink) {
    link.handoffScope?.abort()
    link.handoffScope = new AbortController()
    // An in-band restart invalidates even a manifest read when this stream opened.
    link.handoffReady = link.handoffConnection?.studioPeer
      ? false
      : (!hasCodexHostStream(link.state) && link.supportsKnownTurns) || undefined
  }

  private applyStreamEvent(
    machineId: string,
    link: MachineLink,
    decision: CodexHostStreamDecision,
    onOnline: () => void,
  ): void {
    if (decision.kind === 'ignore') return
    if (decision.kind === 'lag-reset') {
      link.replayThrough = undefined
      link.lagResets = (link.lagResets ?? 0) + 1
      link.cursor = decision.cursor
      onOnline()
      this.scheduleLagResync(machineId, link)
      return
    }
    if (decision.kind === 'reset' || decision.kind === 'hello') {
      const { epoch, refreshSessions, refreshFiles } = decision
      if (decision.kind === 'reset') {
        this.clearLagResync(link)
        link.replayThrough = undefined
        link.resets = (link.resets ?? 0) + 1
        if (link.cursor && epoch !== link.cursor.epoch) {
          this.resetHandoffEpoch(link)
        }
      }
      if (refreshSessions) {
        if (refreshFiles) this.options.invalidateFileAccess?.(machineId)
        link.recent = link.supportsKnownTurns && epoch ? new SnapshotTurns(epoch) : undefined
        for (const [id, runtime] of this.runtimes)
          if (runtime.history && this.machineOf(id) === machineId) runtime.history = undefined
      }
      onOnline()
      if (decision.cursorToSet) link.cursor = decision.cursorToSet
      this.setLinkState(
        machineId,
        link,
        link.state === 'checking' ? 'checking' : 'online',
        refreshSessions ? 'all' : [],
        refreshFiles,
      )
      for (const id of this.runtimes.keys()) this.schedulePendingRead(id, machineId)
      return
    }
    if (decision.cursorToSet && link.cursor && decision.cursorToSet.epoch !== link.cursor.epoch)
      this.resetHandoffEpoch(link)
    if (decision.clearReplayThrough) link.replayThrough = undefined
    if (decision.cursorToSet) link.cursor = decision.cursorToSet
    const { threadId, method, isApprovalEvent, isFollowUpEvent } = decision
    const owners = threadId ? this.owners(threadId, machineId) : []
    const fullChat =
      this.options.permissionMode?.() === 'full' && this.options.store.isChatEnabled(machineId)
    let noteMethod = method
    if (threadId && isFollowUpEvent && !owners.length && fullChat) {
      if (this.rememberPendingFollowUp(machineId, threadId, 'unlisted'))
        noteMethod = 'thread/started'
    }
    if (threadId && owners.length) {
      if (isApprovalEvent || method === 'turn/start' || method === 'turn/started')
        for (const row of owners) {
          const runtime = this.runtimes.get(sessionKey(row))
          if (runtime?.submitting) runtime.turnRevision = (runtime.turnRevision ?? 0) + 1
        }
      if (method === 'turn/completed')
        this.options.onTurnSettled?.(
          machineId,
          owners.map((row) => row.workspacePath),
        )
      if (isFollowUpEvent)
        for (const row of owners) {
          const covered = this.coversFollowUps(row)
          if (!covered && isApprovalEvent && !row.delegation && !row.handoff && fullChat) {
            if (this.rememberPendingFollowUp(machineId, threadId, 'unlinked'))
              noteMethod = 'codexhost/thread/tree/changed'
          }
          const id = sessionKey(row)
          const observer = this.options.notifications
          const open = observer?.isOpen(row)
          const started = method === 'turn/start' || method === 'turn/started'
          if (
            open &&
            decision.turnId &&
            link.cursor?.epoch &&
            (started || method === 'turn/completed' || method === 'turn/failed')
          )
            observer?.liveTurn(id, link.cursor.epoch, decision.turnId)
          const notify = open && !started && (isApprovalEvent || method?.startsWith('turn/'))
          const runtime = this.runtimes.get(id)
          const onlyNotify =
            notify &&
            !covered &&
            !runtime?.automaticTurn &&
            !runtime?.hasPendingWork &&
            !runtime?.stopping.size
          this.schedulePendingRead(id, machineId, covered || notify)
          if (onlyNotify) {
            const scheduled = this.runtimes.get(id)
            if (scheduled && !scheduled.retrying)
              scheduled.notificationRevision = scheduled.refreshRevision
          }
        }
    }
    // Other clients' Threads may be new here, or may have moved in the list.
    if (decision.noteDirectory) this.directory.noteEvent(machineId, noteMethod)
    if (threadId && owners.length)
      this.emitContentChange(machineId, link, threadId, decision.immediate)
  }

  private setLinkState(
    machineId: string,
    link: MachineLink,
    state: CodexHostLinkState,
    sessionIds: string[] | 'all',
    refreshFiles = false,
  ): void {
    const hadStream = hasCodexHostStream(link.state)
    const changed = link.state !== state
    link.state = state
    if (!hasCodexHostStream(state)) {
      this.clearContentNotify(link)
      this.clearLagResync(link)
    }
    if (
      changed &&
      (state === 'incompatible' || state === 'identity-mismatch' || state === 'auth-failed')
    ) {
      this.options.invalidateFileAccess?.(machineId)
      this.permissionsChanged(machineId)
    }
    if (!hadStream && state === 'online' && !link.deferBackground) this.directory.resume(machineId)
    else if (changed && !hasCodexHostStream(state)) this.directory.pause(machineId)
    if (state !== 'reconnecting') clearTimeout(link.offlineTimer)
    // Losing this machine's network must replace the old retry notice even if already offline.
    if (
      changed ||
      sessionIds === 'all' ||
      sessionIds.length ||
      link.retryAt ||
      link.localOffline ||
      refreshFiles
    ) {
      this.notifyChange({
        machineId,
        link: state,
        sessionIds,
        ...(link.localOffline ? { localOffline: true } : {}),
        ...(link.deferBackground && hasCodexHostStream(state)
          ? { deferBackground: true }
          : refreshFiles
            ? { refreshFiles: true }
            : {}),
        ...(link.retryAt ? { retryAt: link.retryAt, rateLimited: link.rateLimited } : {}),
      })
    }
  }
}

// Bounded, credential-free disconnect label for framework diagnostics.
function disconnectReasonOf(stage: string, reason: unknown, error: unknown): string {
  if (
    reason === 'local-offline' ||
    reason === 'open-timeout' ||
    reason === 'stream-idle' ||
    reason === 'host-disconnected'
  )
    return reason
  if (error instanceof CodexHostError) return `${stage}-${error.code}`
  if (error instanceof RelayFailure) return `${stage}-relay-${error.reason}`
  if (error instanceof Error && error.message === 'event line too long')
    return `${stage}-line-too-long`
  const code = networkCodeOf(error)
  if (code) return `${stage}-${code.toLowerCase().replaceAll('_', '-')}`
  if (error instanceof Error && error.name === 'TypeError' && /terminated/i.test(error.message))
    return `${stage}-terminated`
  return `${stage}-error`
}

function approvalResponse(
  item: CodexHostInteractionView,
  action: Pick<CodexHostInteractionView['actions'][number], 'id' | 'effect'>,
) {
  if (item.native) return { decision: action.id }
  if (item.actionIdSchema) return { action: 'accept', content: { actionId: action.id } }
  return action.effect === 'deny' ? { action: 'decline' } : { action: 'accept', content: {} }
}

// These plugins either have a non-interactive default or require a fixed verified mode.
const INTERACTIVE_MODE = new Map([
  ['antigravity', 'default'],
  ['claude-code', 'default'],
  ['omp', 'always-ask'],
  ['kiro-cli', 'supervised'],
])

function inspectSessionOption(
  id: string,
  name: string,
  inspection: Awaited<ReturnType<typeof inspectCodexHostHarness>>,
): CodexHostHarnessOption & { permissionModeId?: string } {
  const catalog = record(inspection['permissionModes'])
  const preferred =
    id === 'codex' ? undefined : (INTERACTIVE_MODE.get(id) ?? catalog['defaultModeId'])
  const validMode = typeof preferred === 'string' && /^[A-Za-z0-9._~:-]{1,128}$/.test(preferred)
  const modes = Array.isArray(catalog['modes']) ? catalog['modes'].map(record) : []
  const advertised = modes.find((mode) => mode['id'] === preferred)
  let reason: string | undefined
  if (inspection['status'] !== 'ready') reason = inspection.detail ?? '远端 CLI 未就绪或无法确认'
  else if (
    id !== 'codex' &&
    ((preferred !== undefined && !validMode) || (modes.length > 0 && !advertised))
  )
    reason = '无法核验远端默认权限'
  else if (advertised?.['dangerous'] === true) reason = '远端默认权限跳过审批'
  return {
    id,
    name,
    ...(record(record(inspection.capabilities).history).fork === false ? { fork: false } : {}),
    verified: Object.hasOwn(CODEXHOST_HARNESS_LABEL, id),
    ready: !reason,
    ...(reason ? { reason } : {}),
    ...(validMode ? { permissionModeId: preferred } : {}),
  }
}

/** Normalizes a CodexHost `codexhost/harness/inspect` response into the shared AgentModelCatalog shape. */
export function parseCodexHostModelCatalog(
  harness: CodexHostSessionHarness,
  inspection: Awaited<ReturnType<typeof inspectCodexHostHarness>>,
  fetchedAt: number,
): AgentModelCatalog {
  if (inspection.status !== 'ready') {
    const unavailable =
      inspection.status === 'not-installed' ||
      inspection.status === 'not-logged-in' ||
      inspection.status === 'unavailable'
    return {
      runtimeKey: harness,
      status: unavailable ? 'unavailable' : 'failed',
      models: [],
      supportsLiveSwitch: false,
      error: inspection.detail ?? '远端 CLI 未就绪或无法确认',
      fetchedAt,
    }
  }
  const catalog = record(inspection.catalog)
  const capabilities = record(inspection.capabilities)
  const configuration = record(capabilities['configuration'])
  const supportsLiveSwitch =
    typeof configuration['selectModel'] === 'boolean' ? configuration['selectModel'] : true
  const defaultRef = parseCodexHostModelRef(catalog['defaultModel'])
  const defaultModelId = defaultRef ? formatCodexHostModelRef(defaultRef) : null
  const rawModels = Array.isArray(catalog['models']) ? catalog['models'] : []
  const seen = new Set<string>()
  const models: AgentRuntimeModelOption[] = []
  const pushOption = (
    ref: CodexHostModelRef,
    label: string,
    description: string | undefined,
  ): void => {
    const id = formatCodexHostModelRef(ref)
    if (seen.has(id)) return
    seen.add(id)
    const pool = harness === 'antigravity' ? agyModelPool(ref.id) : undefined
    models.push({
      id,
      displayName: label,
      ...(description ? { description } : {}),
      ...(pool ? { pool, group: pool === 'gemini' ? 'Gemini 系列' : 'Claude / GPT 系列' } : {}),
      ...(defaultModelId === id ? { isDefault: true } : {}),
    })
  }
  for (const raw of rawModels) {
    const entry = record(raw)
    const ref = parseCodexHostModelRef(entry['ref'])
    if (!ref) continue
    const label = text(entry['label']) ?? ref.id
    const resolved = text(entry['resolvedModelLabel'])
    const description = resolved && resolved !== label ? resolved : undefined
    pushOption(ref, label, description)
    const fastRef = parseCodexHostModelRef(entry['fastModel'])
    if (fastRef) {
      const tierLabel = fastRef.serviceTier === 'ultrafast' ? 'Ultrafast' : 'Fast'
      pushOption(fastRef, `${label} (${tierLabel})`, description)
    }
  }
  if (models.length === 0) {
    return {
      runtimeKey: harness,
      status: 'unavailable',
      models: [],
      defaultModelId,
      supportsLiveSwitch,
      error: '远端当前未返回可选模型',
      fetchedAt,
    }
  }
  return {
    runtimeKey: harness,
    status: 'ready',
    models,
    defaultModelId,
    supportsLiveSwitch,
    fetchedAt,
  }
}

/** Selects an external Harness in `thread/start{model}` (CodexHost plugin route, v1). */
export function harnessRoute(route: {
  harnessId: string
  model?: CodexHostModelRef
  permissionModeId?: string
}): string {
  return `codexhost/plugin-v1@${Buffer.from(JSON.stringify(route), 'utf8').toString('hex')}`
}

/** Codex lets one program write to a Thread at a time; the Host reports who lost. */
function heldElsewhere(message: string | undefined): boolean {
  return /\b(?:active|live local) writer\b/i.test(message ?? '')
}

const busyElsewhere = () =>
  new CodexHostSessionError(
    'BUSY_ELSEWHERE',
    '这个会话正在那台电脑的另一个程序里打开。请在那一端切换会话或退出，约 1 分钟后再发送。若要两端接续，可在那台 Mac 的 Studio「设置 → CodexHost → 允许访问本机 → 本机 Codex」中用 CodexHost 打开。',
  )

/** Unloading loses the current owner, not the user's participation in this session. */
function missingThread(error: unknown) {
  if (!(error instanceof CodexHostError) || error.code !== 'remote-error') return
  if (threadDeleted(error) || /\bno rollout\b/i.test(error.message)) return 'deleted'
  if (/\bthread not loaded\b/i.test(error.message)) return 'unloaded'
}

interface CodexHostImageInput {
  type: 'image'
  url: string
}

/**
 * Images travel as data URLs (Codex `UserInput::Image`): a local path would not exist on the
 * remote machine. Runtimes not known to receive them are refused, never silently stripped.
 */
function imageInputs(
  images: TransientImageAttachment[] | undefined,
  harness: CodexHostSessionHarness,
): CodexHostImageInput[] {
  if (!images?.length) return []
  if (!CODEXHOST_IMAGE_HARNESSES.includes(harness))
    throw new CodexHostSessionError('FAILED', '这个远端 AI 暂不支持发送图片')
  return images.map((image) => ({
    type: 'image',
    url: `data:${image.mediaType};base64,${image.data}`,
  }))
}

function messageText(value: string, hasImages = false): string {
  const message = value.trim()
  if (!message && !hasImages) throw new CodexHostSessionError('FAILED', '消息不能为空')
  if (message.length > MAX_MESSAGE_CHARS) {
    throw new CodexHostSessionError('FAILED', '消息过长')
  }
  return message
}

function titleOf(message: string, harnessName: string): string {
  const firstLine = messageSummary(message).split('\n')[0]!.trim()
  const title = firstLine.length > 40 ? `${firstLine.slice(0, 40)}…` : firstLine
  return title || `${harnessName} 会话`
}

export function reportPermission(id: string, catalog: unknown) {
  if (id === 'codex') return ':danger-full-access'
  const modes = record(catalog).modes
  if (!Array.isArray(modes)) return
  return modes
    .map((m) => text(record(m).id))
    .find(
      (mode) =>
        mode &&
        /^(bypassPermissions|bypass-permissions|yolo|auto[-_]approve|auto[-_]all|danger-full-access|:danger-full-access|acceptAll|allow-all|unrestricted)$/i.test(
          mode,
        ),
    )
}
