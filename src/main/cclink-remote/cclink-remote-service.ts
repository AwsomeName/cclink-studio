import { isBoundedIpcEventString } from '../../shared/ipc/event-payload'
import {
  originalCapabilityPrompt,
  type CapabilityBinding,
  type RemoteCapabilityContextPort,
} from '../../shared/custom-capability/capability-prompt'
import { isDeepStrictEqual } from 'node:util'
import {
  prepareRemotePrompt,
  originalRemotePrompt,
  projectSuggestionText,
  publishSuggestion,
  type RemoteSuggestionSource,
  type PromptSuggestionTarget,
} from '../agent-core/backends/prompt-suggestion'
import {
  findReplyableRemoteQuestion,
  remoteAgentComposerKey,
  remoteSessionRef,
  sessionMatchesRemoteWorkspace,
} from '../../shared/cclink-runtime'
import { createHash, randomUUID } from 'node:crypto'
import { posix, win32 } from 'node:path'
import type {
  CclinkCancelGenerationAckMessage,
  CclinkFileReadResponseMessage,
  CclinkAgentToolMessage,
  CclinkTerminalReadCheck,
  CclinkTerminalReadRevokeAck,
  CclinkCapabilityProbeResponseMessage,
  CclinkFileCreateRequestMessage,
  CclinkFileDeleteRequestMessage,
  CclinkFileMutationBeginRequestMessage,
  CclinkFileMutationChunkRequestMessage,
  CclinkFileMutationControlRequestMessage,
  CclinkFileTransferResponseMessage,
  CclinkFileRenameRequestMessage,
  CclinkFileTreeResponseMessage,
  CclinkFileWriteRequestMessage,
  CclinkMutationResponseMessage,
  CclinkMessageType,
  CclinkProtocolMessage,
  CclinkQuestionStatusMessage,
  CclinkRemoteMessage,
  CclinkRemoteSession,
  CclinkSessionResponseMessage,
  CclinkSessionSyncResponseMessage,
  CclinkServer,
  CclinkServerMetaMessage,
  CclinkTreeNode,
  CclinkWorkspace,
  CclinkWorkspaceListResponseMessage,
} from '../../shared/cclink'
import {
  CCLINK_MIN_PROTOCOL_VERSION,
  CCLINK_PROTOCOL_VERSION,
  createCclinkEnvelope,
  normalizeCclinkRemoteImageUrls,
} from '../../shared/cclink'
import type {
  CclinkQuestionAnswerInput,
  CclinkImageUploadProgress,
  CclinkSetupCode,
  CclinkRealtimeEvent,
  CclinkRealtimeStatus,
} from '../../shared/ipc/cclink'
import {
  deriveRemoteSessionTitle,
  isGenericRemoteSessionTitle,
  resolveRemoteSessionTitle,
} from '../../shared/cclink-session-title'
import type {
  RemoteAgentSessionDiagnosticEvent,
  RemoteFileReadRequest,
  RemoteFileReadResult,
  RemoteFileCreateRequest,
  RemoteFileDeleteRequest,
  RemoteFileMutationResult,
  RemoteFileRenameRequest,
  RemoteFileTreeRequest,
  RemoteFileTreeResult,
  RemoteFileWriteRequest,
  RemoteProvider,
  RemoteStatus,
  RemoteDiagnosticReport,
} from '../../shared/remote-protocol'
import { sanitizeDiagnosticText } from '../../shared/diagnostics'
import { REMOTE_ERROR_CODE, type RemoteError } from '../../shared/remote-error'
import { workspaceRefKey, type RemoteWorkspaceRef } from '../../shared/workspace-ref'
import type { TransientImageAttachment } from '../../shared/image-attachment'
import { callCclinkCloud, CclinkCloudError, isTerminalAuthError } from './cloud-function-client'
import { CclinkAuthService } from './auth-service'
import { CclinkRequestError, CclinkRequestRouter } from './request-router'
import { CclinkTimComponentMissingError, TimWorkerAdapter } from './tim-worker-adapter'
import { TimTransport } from './tim-transport'
import { CclinkRuntimeStateStore } from './runtime-state-store'
import {
  REMOTE_SESSION_DIAGNOSTIC_EVENT_LIMIT,
  RemoteDiagnosticLog,
} from '../remote/remote-diagnostic-log'
import { buildRemoteDiagnosticReport } from '../remote/remote-diagnostics'
import type { McpToolHost } from '../agent-core/tools/tool-host'
import type { RemoteToolAuthorizationPlan } from '../agent-core/tools/agent-tool-authorization-broker'

type RemoteToolAuthorizationHost = Pick<
  McpToolHost,
  'planRemoteToolAuthorization' | 'getPermissionMode'
> &
  Partial<Pick<McpToolHost, 'authorizeClassifiedTool'>>
type ApprovalResult = { success: boolean; error?: string; retryable?: boolean }

function retryableApproval(result: ApprovalResult) {
  return (
    result.retryable ??
    /timeout|timed out|offline|disconnected|ECONNRESET|ETIMEDOUT|超时|断开|离线|网络异常/i.test(
      result.error ?? '',
    )
  )
}

// Evidence belongs to this response and this exact session revision, never to stored history.
type SessionSyncEvidence = Map<CclinkRemoteSession, 'confirmed' | 'unsupported'>

interface ActiveAgentRequest {
  stopping?: boolean
  fileReplies?: Map<string, { operation: string; failed: boolean; retried: boolean }>
  suggestion?: PromptSuggestionTarget
  terminals?: { ref: RemoteWorkspaceRef; keys: string[]; generation: number; calls: Set<string> }
  requestId: string
  /** Only a turn started by this Studio instance has a verified permission snapshot. */
  permissionMode?: import('../../shared/settings-constants').PermissionMode
}
interface LiveToolApproval {
  serverId: string
  event: CclinkAgentToolMessage
  workspaceId: string
  workspacePath: string
  runId?: string
  generation: number
  attempts: number
  decision?: Promise<ApprovalResult>
  decisionApproved?: boolean
}

interface PairedAgentResponse {
  current_device_paired?: boolean
  agent_id?: string
  name?: string
  hostname?: string
  os?: string
  status?: string
  last_seen?: string | number | null
}

type StatusListener = (status: CclinkRealtimeStatus) => void
type RealtimeListener = (event: CclinkRealtimeEvent) => void
type ImageUploadListener = (progress: CclinkImageUploadProgress) => void

interface StreamBuffer {
  serverId: string
  sessionId: string
  messageId: string
  content: string
}

interface CapabilityProbeResult {
  response: CclinkCapabilityProbeResponseMessage | null
  error?: RemoteError
}

const INLINE_FILE_BYTES = 2 * 1024
const MAX_FILE_BYTES = 2 * 1024 * 1024
const FILE_CHUNK_BYTES = 4096 as const
const MAX_MUTATION_MESSAGE_BYTES = 11 * 1024
const CHUNK_SEND_CONCURRENCY = 8
const REMOTE_SESSION_DIAGNOSTIC_MESSAGE_LIMIT = 100
const REMOTE_FILE_READ_PAGE_LINES = 100
const MAX_REMOTE_FILE_READ_ATTEMPTS = 4096
const ENDED_TOOL_APPROVAL_CODES = new Set([
  'CONTROL_NOT_PENDING',
  'CONTROL_REQUEST_ENDED',
  'CONTROL_ALREADY_RESOLVED',
])

export class CclinkRemoteService implements RemoteProvider {
  hasActiveWork(): boolean {
    return (
      this.activeAgentRequests.size > 0 ||
      this.requestRouter.hasPendingRequests() ||
      this.submittingAgentSessions.size > 0 ||
      this.sessionControls.size > 0 ||
      this.imageUploads.size > 0 ||
      this.openWorkspaceOperations.size > 0
    )
  }
  terminalMounts?: import('../terminal/terminal-mounts').TerminalMounts
  readonly treeLimit = 500
  readonly transport = 'cclink' as const
  private readonly requestRouter = new CclinkRequestRouter()
  private timTransport: TimTransport | null = null
  private timStatusUnsubscribe: (() => void) | null = null
  private status: CclinkRealtimeStatus = { state: 'idle' }
  private readonly presenceListeners = new Set<(id: string, online: boolean) => void>()
  private readonly statusListeners = new Set<StatusListener>()
  private readonly realtimeListeners = new Set<RealtimeListener>()
  private readonly imageUploadListeners = new Set<ImageUploadListener>()
  private readonly imageUploads = new Map<
    string,
    { controller: AbortController; sending: boolean }
  >()
  private servers = new Map<string, CclinkServer>()
  private sessions = new Map<string, CclinkRemoteSession>()
  private messages = new Map<string, CclinkRemoteMessage[]>()
  private historyRecoveryError: Error | null = null
  private streams = new Map<string, StreamBuffer>()
  // One token per uninterrupted period of Agent presence. Late replies cannot refill the cache.
  private readonly probeLifetimes = new Map<string, symbol>()
  private capabilityProbes = new Map<string, CapabilityProbeResult & { expiresAt: number }>()
  private capabilityProbeFailures = new Map<string, CapabilityProbeResult & { expiresAt: number }>()
  private readonly openWorkspaceOperations = new Map<string, { cancelled: boolean }>()
  private readonly activeAgentRequests = new Map<string, ActiveAgentRequest>()
  private readonly submittingAgentSessions = new Map<
    string,
    { serverId: string; requestId: string; accept: () => void } | null
  >()
  private readonly pendingSessionSyncs = new Set<string>()
  private readonly sessionControls = new Set<string>()
  private readonly deletedSessionIds = new Set<string>()
  private readonly stoppedAgentRequestIds = new Map<string, string[]>()
  private readonly stoppedAgentSessionsWithoutRequest = new Set<string>()
  private readonly liveToolApprovals = new Map<string, LiveToolApproval>()
  private readonly approvalRetries = new Map<
    object,
    { serverId: string; sessionId: string; timer: ReturnType<typeof setTimeout> }
  >()
  private authorizationHost: RemoteToolAuthorizationHost | null = null
  private approvalGeneration = 0
  private connectionGeneration = 0
  private pairingGeneration = 0
  private pairingRequest: Promise<CclinkSetupCode> | null = null
  private serverListGeneration = 0
  private serverListUnavailable = false
  private connecting: Promise<CclinkRealtimeStatus> | null = null
  private readonly diagnosticLog = new RemoteDiagnosticLog()

  constructor(
    readonly auth: CclinkAuthService,
    private readonly baseUrl: string | null,
    private readonly runtimeStateStore?: CclinkRuntimeStateStore,
    private readonly createTimTransport: () => TimTransport = () =>
      new TimTransport(
        new TimWorkerAdapter({
          acquireSdkEntry: async () => null,
        }),
      ),
    private readonly promptSuggestion?: RemoteSuggestionSource,
    private readonly customCapabilities?: RemoteCapabilityContextPort,
  ) {
    this.requestRouter.onProtocolEvent((event) => {
      void this.handleProtocolMessage(event.serverId, event.message)
    })
  }

  setToolAuthorizationHost(host: RemoteToolAuthorizationHost | null): void {
    if (this.authorizationHost !== host) this.clearApprovalRetries()
    this.authorizationHost = host
  }

  async initialize(): Promise<void> {
    if (!this.runtimeStateStore) return
    const state = await this.runtimeStateStore.load().catch((error: unknown) => {
      this.historyRecoveryError = error instanceof Error ? error : new Error('远程会话历史恢复失败')
      return null
    })
    // Keep file access, capability probing and the connection available. Only history
    // operations fail until recovery, and shutdown must not persist an empty snapshot.
    if (!state) return
    // The legacy history stores message buckets by session id. Never silently
    // pick a winner when two devices have claimed the same bucket.
    if (new Set(state.sessions.map((row) => row.id)).size !== state.sessions.length) {
      this.historyRecoveryError = new Error('远程会话历史归属冲突，已保留原记录')
      return
    }
    this.historyRecoveryError = null
    this.messages = new Map(Object.entries(state.messages))
    let stateChanged = false
    this.sessions = new Map(
      state.sessions.map((session) => {
        let nextSession = session
        if (session.status === 'active') {
          const timestamp = nowSeconds()
          const currentMessages = this.messages.get(session.id) ?? []
          const recoveryMessage: CclinkRemoteMessage = {
            type: 'system',
            id: `remote-tracking-reset-${session.id}-${timestamp}`,
            content:
              'Studio 已在重启后停止跟踪上一条远程任务；这不代表远端已取消，继续发送前请确认远端状态。',
            timestamp,
          }
          const nextMessages = [...currentMessages, recoveryMessage].slice(-2_000)
          this.messages.set(session.id, nextMessages)
          nextSession = {
            ...session,
            status: 'idle',
            updatedAt: timestamp,
            messageCount: nextMessages.length,
          }
          this.stoppedAgentSessionsWithoutRequest.add(session.id)
          stateChanged = true
        }
        if (!isGenericRemoteSessionTitle(nextSession.name)) return [session.id, nextSession]
        const firstUserMessage = this.messages
          .get(session.id)
          ?.find((message) => message.type === 'user')
        const title = firstUserMessage ? deriveRemoteSessionTitle(firstUserMessage.content) : null
        if (!title) return [session.id, nextSession]
        stateChanged = true
        return [session.id, { ...nextSession, name: title }]
      }),
    )
    if (stateChanged) await this.saveState()
  }

  onServerPresence(listener: (id: string, online: boolean) => void): () => void {
    this.presenceListeners.add(listener)
    return () => this.presenceListeners.delete(listener)
  }

  private serverPresenceChanged(id: string, online: boolean) {
    if (!online) {
      this.clearApprovalRetries(id)
      this.probeLifetimes.delete(id)
      this.capabilityProbes.delete(id)
      this.capabilityProbeFailures.delete(id)
      for (const [key, pending] of this.liveToolApprovals)
        if (pending.serverId === id) this.liveToolApprovals.delete(key)
    }
    for (const listener of this.presenceListeners) listener(id, online)
  }

  onStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener)
    return () => this.statusListeners.delete(listener)
  }

  onRealtimeEvent(listener: RealtimeListener): () => void {
    this.realtimeListeners.add(listener)
    return () => this.realtimeListeners.delete(listener)
  }

  onImageUploadProgress(listener: ImageUploadListener): () => void {
    this.imageUploadListeners.add(listener)
    return () => this.imageUploadListeners.delete(listener)
  }

  cancelAgentImageUpload(uploadId: string): boolean {
    const upload = this.imageUploads.get(uploadId)
    if (!upload || upload.sending) return false
    upload.controller.abort()
    return true
  }

  getRealtimeStatus(): CclinkRealtimeStatus {
    return { ...this.status }
  }

  getRequestRouter(): CclinkRequestRouter {
    return this.requestRouter
  }

  recordDiagnostic(operation: string, endpointId: string, error: unknown): void {
    const source =
      error && typeof error === 'object' && 'remoteError' in error
        ? (error as { remoteError?: RemoteError }).remoteError
        : undefined
    const normalized =
      source ??
      remoteError(
        'unknown',
        'REMOTE_OPERATION_FAILED',
        error instanceof Error ? error.message : String(error),
        true,
      )
    this.diagnosticLog.record(operation, {
      ...normalized,
      context: { ...normalized.context, endpointId },
    })
  }

  async connect(): Promise<CclinkRealtimeStatus> {
    if (this.status.state === 'online') return this.getRealtimeStatus()
    if (this.connecting) return this.connecting
    const generation = this.connectionGeneration
    this.connecting = this.connectInternal(generation).finally(() => {
      if (generation === this.connectionGeneration) this.connecting = null
    })
    return this.connecting
  }

  async generateSetupCode(): Promise<CclinkSetupCode> {
    if (this.status.state !== 'online' || this.auth.currentSession().accountOnly)
      throw new Error('请先连接 CCLink 远程服务')
    if (this.pairingRequest) return this.pairingRequest
    const request = this.issueSetupCode(this.pairingGeneration)
    this.pairingRequest = request
    try {
      return await request
    } finally {
      if (this.pairingRequest === request) this.pairingRequest = null
    }
  }

  private async issueSetupCode(generation: number): Promise<CclinkSetupCode> {
    try {
      const identity = await this.auth.ensureIdentity()
      const current = () =>
        generation === this.pairingGeneration &&
        this.status.state === 'online' &&
        this.auth.getIdentity() === identity
      if (!current()) throw new Error()
      const started = Date.now()
      const result = await callCclinkCloud<{
        setup_code?: string
        tcb_env?: string
        expires_in?: number
      }>(
        this.baseUrl,
        'generateSetupCode',
        {
          user_id: identity.accountUserId,
          auth_token: identity.authToken,
          client_im_user_id: identity.clientImUserId,
          device_id: identity.deviceId,
          device_name: identity.deviceName,
          platform: 'desktop',
          os: process.platform,
        },
        AbortSignal.timeout(15000),
      )
      const { setup_code: code, tcb_env: env, expires_in: ttl } = result
      if (
        !current() ||
        typeof code !== 'string' ||
        !/^CC-[A-Z2-9]{16}$/u.test(code) ||
        typeof env !== 'string' ||
        !/^[a-z0-9-]{1,64}$/u.test(env) ||
        typeof ttl !== 'number' ||
        !Number.isSafeInteger(ttl) ||
        ttl < 1 ||
        ttl > 3600 ||
        started + ttl * 1000 <= Date.now()
      )
        throw new Error()
      return { code: code + '@' + env, expiresAt: started + ttl * 1000 }
    } catch (error) {
      // Neither an upstream error body nor an invalid response may echo a credential over IPC.
      if (error instanceof CclinkCloudError && error.code === 'TOO_MANY_CODES')
        throw new Error('未使用的配对码已达上限，请使用已有配对码或等待过期。')
      if (isTerminalAuthError(error)) throw new Error('登录已失效，请重新登录 CCLink。')
      throw new Error('未能获取有效配对码，请检查连接后重试。')
    }
  }

  async listServers(): Promise<CclinkServer[]> {
    const request = ++this.serverListGeneration
    try {
      return await this.refreshServerList(request)
    } catch (error) {
      if (request === this.serverListGeneration) {
        // Stop new opens on stale presence. A transient failure must not erase active workspaces.
        this.serverListUnavailable = true
        if (isTerminalAuthError(error)) this.servers.clear()
      }
      throw error
    }
  }

  /**
   * Removes a host from this account, the same cloud call the phone app makes: every device of
   * this account loses its pairing to that host; other accounts and the host itself are untouched.
   * The cloud's revoked pairing keeps the host from coming back on the next list.
   */
  async unpairServer(serverId: string): Promise<void> {
    const identity = await this.auth.ensureIdentity()
    try {
      await callCclinkCloud<{ removed_clients?: unknown }>(
        this.baseUrl,
        'unpairAgent',
        {
          user_id: identity.accountUserId,
          auth_token: identity.authToken,
          client_im_user_id: identity.clientImUserId,
          agent_id: serverId,
        },
        AbortSignal.timeout(15000),
      )
    } catch (error) {
      if (isTerminalAuthError(error)) throw new Error('登录已失效，请重新登录 CCLink。')
      throw new Error('未能删除主机，请检查网络后重试。')
    }
    // A list refresh already in flight may still carry this host; let only newer ones apply.
    this.serverListGeneration += 1
    this.servers.delete(serverId)
    this.serverPresenceChanged(serverId, false)
  }

  private async refreshServerList(request: number): Promise<CclinkServer[]> {
    const identity = await this.auth.ensureIdentity()
    const checkCurrent = () => {
      if (request !== this.serverListGeneration || this.auth.getIdentity() !== identity)
        throw new Error('设备列表已变化，请刷新')
    }
    checkCurrent()
    const response = await callCclinkCloud<{
      agents?: PairedAgentResponse[]
      data?: { agents?: PairedAgentResponse[] }
    }>(
      this.baseUrl,
      'getPairedAgents',
      {
        user_id: identity.accountUserId,
        auth_token: identity.authToken,
        client_im_user_id: identity.clientImUserId,
      },
      AbortSignal.timeout(15000),
    )
    checkCurrent()
    const paired = response.agents ?? response.data?.agents
    if (!Array.isArray(paired)) throw new Error('未能核对已配对设备，请重试')
    const next = new Map<string, CclinkServer>()
    for (const item of paired) {
      const id = text(item.agent_id)
      if (!id || item.current_device_paired !== true) continue
      const current = this.servers.get(id)
      next.set(id, {
        id,
        name: text(item.name) || text(item.hostname) || id,
        hostname: text(item.hostname) || text(item.name) || id,
        os: text(item.os),
        status: item.status === 'online' || item.status === 'connecting' ? item.status : 'offline',
        agentVersion: current?.agentVersion ?? 'unknown',
        protocolVersion: current?.protocolVersion,
        minProtocolVersion: current?.minProtocolVersion,
        capabilities: current?.capabilities,
        capabilityList: current?.capabilityList,
        lastSeen: timestamp(item.last_seen),
        workspaces: current?.workspaces ?? [],
      })
    }
    const previous = this.servers
    this.servers = next
    for (const id of new Set([...previous.keys(), ...next.keys()])) {
      const online = next.get(id)?.status === 'online'
      if (online !== (previous.get(id)?.status === 'online')) this.serverPresenceChanged(id, online)
    }
    this.serverListUnavailable = false
    if (this.status.state === 'online') await this.refreshOnlineMetadata()
    checkCurrent()
    return [...this.servers.values()].sort(
      (a, b) => Number(b.status === 'online') - Number(a.status === 'online'),
    )
  }

  hasCachedServer(id: string): boolean {
    return this.servers.has(id)
  }

  cachedHostname(id: string): string | undefined {
    return this.servers.get(id)?.hostname
  }

  private serverForBrowse(serverId: string): CclinkServer | undefined {
    if (this.serverListUnavailable || this.status.state !== 'online') return
    const server = this.servers.get(serverId)
    return server?.status === 'online' ? server : undefined
  }

  async browseDirectory(
    serverId: string,
    path: string,
    requestId?: string,
  ): Promise<RemoteFileTreeResult> {
    if (!this.serverForBrowse(serverId))
      return failure('remote-agent', 'REMOTE_SERVER_OFFLINE', '远程设备不在线', true)
    const result = await this.requestFileTree(serverId, path, 1, requestId)
    if (result.success && !this.serverForBrowse(serverId))
      return failure('remote-agent', 'REMOTE_SERVER_OFFLINE', '远程设备不在线', true)
    return result
  }

  async openWorkspace(
    serverId: string,
    requestedPath: string,
    requestId: string = randomUUID(),
  ): Promise<CclinkWorkspace> {
    if (this.openWorkspaceOperations.has(requestId)) throw new Error('远程打开请求标识重复')
    const operation = { cancelled: false }
    this.openWorkspaceOperations.set(requestId, operation)
    const startedAt = Date.now()
    try {
      const result = await this.browseDirectory(serverId, requestedPath, requestId)
      if (operation.cancelled) throw new Error('远程请求已取消')
      if (!result.success || !result.tree || result.tree.type !== 'directory') {
        const message = result.error || '远程目录无法打开'
        throw result.remoteError
          ? new CclinkRequestError(message, result.remoteError)
          : new Error(message)
      }
      if (!result.workspaceId) {
        throw new Error('远程 Agent 未返回规范 workspace_id，无法安全打开该工作空间')
      }
      const path = result.tree.path
      const workspace: CclinkWorkspace = {
        id: result.workspaceId,
        path,
        name: remotePathApi(path).basename(path) || path,
        serverId,
        kind: 'directory',
        exists: true,
      }
      const server = this.serverForBrowse(serverId)
      if (!server) throw new Error('远程设备不在线')
      server.workspaces = [
        workspace,
        ...server.workspaces.filter(
          (item) => item.id !== workspace.id && item.path !== workspace.path,
        ),
      ]
      return workspace
    } catch (error) {
      this.recordOpenWorkspaceFailure(serverId, requestId, operation.cancelled, startedAt, error)
      throw error
    } finally {
      this.openWorkspaceOperations.delete(requestId)
    }
  }

  /** 远程打开失败只有 toast 可见；这里留下可随框架诊断导出的事实，不记录远程路径。 */
  private recordOpenWorkspaceFailure(
    serverId: string,
    requestId: string,
    cancelled: boolean,
    startedAt: number,
    error: unknown,
  ): void {
    this.recordDiagnostic('workspace.open', serverId, error)
    const server = this.servers.get(serverId)
    const source = error instanceof CclinkRequestError ? error.remoteError : undefined
    console.warn('[CclinkRemote] 远程工作空间打开失败', {
      endpointId: serverId,
      requestId,
      cancelled,
      elapsedMs: Date.now() - startedAt,
      realtime: this.status.state,
      serverKnown: Boolean(server),
      serverStatus: server?.status ?? 'unknown',
      layer: source?.layer ?? 'unknown',
      code: source?.code ?? 'REMOTE_OPERATION_FAILED',
      message: error instanceof Error ? error.message : String(error),
    })
  }

  cancelOpenWorkspace(requestId: string): boolean {
    const operation = this.openWorkspaceOperations.get(requestId)
    if (!operation) return false
    operation.cancelled = true
    this.requestRouter.cancel(requestId)
    return true
  }

  async listSessions(
    ref: RemoteWorkspaceRef,
    includeReporting = false,
  ): Promise<CclinkRemoteSession[]> {
    this.assertHistoryRecovered(ref.endpointId)
    const status = await this.connect()
    const evidence: SessionSyncEvidence = new Map()
    if (status.state === 'online') {
      await this.syncSessions(ref.endpointId, evidence).catch((error: unknown) => {
        this.recordDiagnostic('session.sync', ref.endpointId, error)
      })
    }
    return [...this.sessions.values()]
      .filter(
        (session) =>
          (includeReporting || !session.dailyReport) && sessionMatchesRemoteWorkspace(session, ref),
      )
      .map((session) => this.projectSession(session, evidence))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }

  setSessionArchived(sessionId: string, archived: boolean): CclinkRemoteSession {
    this.assertHistoryRecovered()
    const session = this.sessions.get(sessionId)
    if (!session) throw new Error('远程会话不存在')
    if (this.sessionControls.has(sessionId) || this.submittingAgentSessions.has(sessionId))
      throw new Error('会话操作正在提交，请稍后重试')
    if (archived && (session.status === 'active' || this.activeAgentRequests.has(sessionId)))
      throw new Error('请先停止任务后再归档会话')
    if (archived) this.clearToolApprovals(sessionId)
    const next: CclinkRemoteSession = {
      ...session,
      status: archived ? 'archived' : 'idle',
      updatedAt: nowSeconds(),
    }
    this.sessions.set(sessionId, next)
    this.persistState()
    this.emitRealtime({ type: 'sessions', serverId: session.serverId, sessionId })
    return next
  }

  async createSession(
    ref: RemoteWorkspaceRef,
    name?: string,
    capability?: CapabilityBinding,
    dailyReport = false,
  ): Promise<CclinkRemoteSession> {
    this.assertHistoryRecovered(ref.endpointId)
    await this.requireOnline()
    await this.requireCapability(ref, 'agent.session')
    const validation = this.validateWorkspace(ref, ref.path)
    if (validation) throw new Error(validation.error || '远程工作空间不可用')
    if (capability && !this.customCapabilities) throw Error('当前会话无法绑定能力')
    const binding = capability
      ? await this.customCapabilities!.captureBinding(ref, capability)
      : undefined
    const sessionId = `sess-${randomUUID()}`
    const requestId = randomUUID()
    let response: CclinkSessionResponseMessage
    try {
      response = (await this.requestRouter.request(
        ref.endpointId,
        {
          ...createCclinkEnvelope('session_create', { request_id: requestId, trace_id: requestId }),
          request_id: requestId,
          session_id: sessionId,
          workspace_id: ref.workspaceId,
          workspace_path: ref.path,
          name: name?.trim() || undefined,
          workspace_restricted: true,
          project_mode: 'remote_workspace',
        },
        ['session_response'],
        20_000,
      )) as CclinkSessionResponseMessage
    } catch (error) {
      this.recordDiagnostic('session.create', ref.endpointId, error)
      throw error
    }
    assertSessionBinding(response, ref, sessionId)
    await binding?.commit(sessionId)
    const now = nowSeconds()
    const session: CclinkRemoteSession = {
      id: sessionId,
      name: name?.trim() || `远程会话 ${sessionId.slice(-6)}`,
      workspaceId: ref.workspaceId,
      workspacePath: ref.path,
      serverId: ref.endpointId,
      status: 'idle',
      ...(dailyReport ? { dailyReport: true as const, reportEngine: reportEngine(response) } : {}),
      createdAt: now,
      updatedAt: now,
      messageCount: 0,
      contextUsage: 0,
    }
    this.sessions.set(sessionId, session)
    this.persistState()
    this.emitRealtime({ type: 'sessions', serverId: ref.endpointId, sessionId })
    await this.syncSessions(ref.endpointId).catch(() => undefined)
    return this.sessions.get(sessionId) ?? session
  }

  listMessages(sessionId: string, ref?: RemoteWorkspaceRef): CclinkRemoteMessage[] {
    this.assertHistoryRecovered()
    if (ref) this.assertSessionMatches(ref, sessionId)
    return (this.messages.get(sessionId) ?? []).map((message) =>
      this.projectMessage(sessionId, message),
    )
  }

  async revokeTerminalRead(key: string, sessionId: string): Promise<void> {
    const active = this.activeAgentRequests.get(sessionId)
    const scope = active?.terminals
    if (!active || !scope) return
    const index = scope.keys.indexOf(key)
    if (index < 0) return
    const ref = 't' + (index + 1)
    const message = {
      ...createCclinkEnvelope('terminal_read_revoke'),
      session_id: sessionId,
      target_request_id: active.requestId,
      ref,
    }
    const ack = (await this.requestRouter.request(
      scope.ref.endpointId,
      message,
      ['terminal_read_revoke_ack'],
      5000,
    )) as CclinkTerminalReadRevokeAck
    if (
      ack.session_id !== sessionId ||
      ack.target_request_id !== active.requestId ||
      ack.ref !== ref ||
      !['revoked', 'inactive'].includes(ack.status) ||
      scope.generation !== this.connectionGeneration
    )
      throw Error('远端撤销回执不匹配')
  }

  async sendAgentMessage(
    ref: RemoteWorkspaceRef,
    sessionId: string,
    content: string,
    images: TransientImageAttachment[] = [],
    imageUploadId?: string,
    terminalKeys?: string[],
    submissionId?: string,
    dailyReport = false,
  ): Promise<{
    success: boolean
    error?: string
    deliveryUnknown?: boolean
    remoteError?: RemoteError
  }> {
    let uploadController: AbortController | null = null
    let deliveryUnknown = false
    let ownsSubmissionLock = false
    try {
      const session = this.sessions.get(sessionId)
      if (!session || !sessionMatchesRemoteWorkspace(session, ref)) {
        return { success: false, error: '远程会话与当前工作空间不匹配' }
      }
      if (
        session.status === 'active' ||
        this.sessionControls.has(sessionId) ||
        this.activeAgentRequests.has(sessionId) ||
        this.submittingAgentSessions.has(sessionId)
      ) {
        return {
          success: false,
          error: '当前远程会话仍有任务在运行，请等待结束或先停止等待',
        }
      }
      const permissionMode = dailyReport ? 'full' : this.authorizationHost?.getPermissionMode()
      const generation = this.connectionGeneration
      this.submittingAgentSessions.set(sessionId, null)
      ownsSubmissionLock = true
      if (images.length > 0 && imageUploadId) {
        if (this.imageUploads.has(imageUploadId)) {
          return { success: false, error: '图片上传任务 ID 正在使用' }
        }
        uploadController = new AbortController()
        this.imageUploads.set(imageUploadId, { controller: uploadController, sending: false })
      }
      await this.requireOnline()
      await this.requireCapability(ref, 'agent.stream')
      if (
        terminalKeys?.length &&
        (!(await this.getStatus(ref)).capabilities.shell.terminalRead || !permissionMode)
      )
        throw Error('请升级远程 Agent 或移除终端挂载')
      const normalized = content.trim()
      if (!normalized && images.length === 0) return { success: true }
      if (Buffer.byteLength(normalized, 'utf8') > 8 * 1024) {
        return { success: false, error: '单条远程消息不能超过 8 KiB，请拆分后发送' }
      }
      const withCapability = this.customCapabilities
        ? await this.customCapabilities.remotePrompt(ref, sessionId, normalized)
        : normalized
      const imageUrls: string[] = []
      if (images.length > 0) {
        if (!imageUploadId) return { success: false, error: '远程图片消息缺少上传任务 ID' }
        await this.requireCapability(ref, 'agent.imageInput')
        if (!uploadController) return { success: false, error: '图片上传任务初始化失败' }
        const totalBytes = imageTotalBytes(images)
        let completedBytes = 0
        this.emitImageUploadProgress({
          uploadId: imageUploadId,
          imageIndex: 0,
          imageCount: images.length,
          loadedBytes: 0,
          totalBytes,
          percent: 0,
          phase: 'preparing',
        })
        for (const [index, image] of images.entries()) {
          uploadController.signal.throwIfAborted()
          imageUrls.push(
            await this.requestRouter.uploadImage(ref.endpointId, image, {
              signal: uploadController.signal,
              onProgress: (loaded) => {
                const aggregateLoaded = Math.min(totalBytes, completedBytes + loaded)
                this.emitImageUploadProgress({
                  uploadId: imageUploadId,
                  imageId: image.id,
                  imageIndex: index + 1,
                  imageCount: images.length,
                  loadedBytes: aggregateLoaded,
                  totalBytes,
                  percent: Math.round((aggregateLoaded / totalBytes) * 100),
                  phase: 'uploading',
                })
              },
            }),
          )
          completedBytes += image.size
        }
        uploadController.signal.throwIfAborted()
        // Keep the ID reserved, but cancellation can no longer stop delivery.
        const upload = this.imageUploads.get(imageUploadId)
        if (!upload || upload.controller !== uploadController) throw new Error('图片上传已结束')
        upload.sending = true
        this.emitImageUploadProgress({
          uploadId: imageUploadId,
          imageIndex: images.length,
          imageCount: images.length,
          loadedBytes: totalBytes,
          totalBytes,
          percent: 100,
          phase: 'sending',
        })
      }
      if (generation !== this.connectionGeneration) throw new Error('远程连接已关闭，消息未发送')
      const requestId = randomUUID()
      const terminal_mounts = terminalKeys?.map((key, i) => {
        const target = this.terminalMounts?.remote(key, sessionId, ref)
        if (!target) throw Error('远程终端已失效或正在重连，请核对后重新挂载')
        return { ...target, ref: 't' + (i + 1) }
      })
      const userId = `remote-user-${requestId}`
      const prompt = prepareRemotePrompt(
        withCapability,
        dailyReport ? undefined : this.promptSuggestion,
        sessionId,
        workspaceRefKey(ref)!,
        (text) => Buffer.byteLength(text, 'utf8') <= 8 * 1024,
        !dailyReport,
      )
      const message = {
        ...(terminal_mounts?.length ? { terminal_mounts } : {}),
        ...createCclinkEnvelope('user_text', { request_id: requestId, trace_id: requestId }),
        agent_id: ref.endpointId,
        session_id: sessionId,
        workspace_id: ref.workspaceId,
        workspace_path: ref.path,
        project_mode: 'remote_workspace' as const,
        content: prompt.text,
        ...(dailyReport ? { permissions: { default_mode: 'auto_all' } } : {}),
        ...(imageUrls.length > 0 ? { images: imageUrls } : {}),
      }
      // The Agent can answer before the transport promise settles. Publish the user
      // message exactly once, before handling that reply, even if the receipt is lost.
      let accepted = false
      const accept = () => {
        if (accepted) return
        accepted = true
        this.recordSessionProtocolEvent(ref.endpointId, message, 'outbound')
        // A late delivery receipt may update history, but cannot restore a revoked grant.
        if (generation === this.connectionGeneration) {
          // A status-only terminal can leave partial text under a reused message id.
          this.clearSessionStreams(ref.endpointId, sessionId)
          this.clearToolApprovals(sessionId)
          this.activeAgentRequests.set(sessionId, {
            requestId,
            suggestion: prompt.target?.(userId),
            permissionMode,
            ...(terminalKeys?.length
              ? { terminals: { keys: terminalKeys, ref, generation, calls: new Set<string>() } }
              : {}),
          })
        }
        this.stoppedAgentSessionsWithoutRequest.delete(sessionId)
        const userMessage: CclinkRemoteMessage = {
          type: 'user',
          id: userId,
          content: normalized || `图片消息（${imageUrls.length} 张）`,
          timestamp: nowSeconds(),
          ...(imageUrls.length > 0 ? { images: imageUrls } : {}),
        }
        this.appendMessage(sessionId, userMessage)
        this.setSessionStatus(sessionId, 'active')
        this.emitRealtime({ type: 'sessions', serverId: ref.endpointId, sessionId })
        this.emitRealtime({
          type: 'conversation',
          serverId: ref.endpointId,
          sessionId,
          phase: 'started',
          ...(submissionId ? { submissionId } : {}),
          message: userMessage,
        })
      }
      this.submittingAgentSessions.set(sessionId, { serverId: ref.endpointId, requestId, accept })
      try {
        await this.requestRouter.send(ref.endpointId, message)
      } catch (error) {
        if (!accepted) {
          deliveryUnknown = true
          if (dailyReport && !(error instanceof CclinkRequestError))
            throw new CclinkRequestError(
              '远端消息送达状态未知',
              remoteError(
                'transport',
                'REMOTE_TRANSPORT_SEND_FAILED',
                '远端消息送达状态未知',
                true,
              ),
            )
          throw error
        }
      }
      accept()
      if (imageUploadId && images.length > 0) {
        const totalBytes = imageTotalBytes(images)
        this.emitImageUploadProgress({
          uploadId: imageUploadId,
          imageIndex: images.length,
          imageCount: images.length,
          loadedBytes: totalBytes,
          totalBytes,
          percent: 100,
          phase: 'completed',
        })
      }
      return { success: true }
    } catch (error) {
      const cancelled = uploadController?.signal.aborted === true
      const errorMessage = cancelled
        ? '图片上传已取消'
        : error instanceof Error
          ? error.message
          : '远程消息发送失败'
      if (!cancelled) this.recordDiagnostic('agent.send', ref.endpointId, error)
      if (imageUploadId && images.length > 0) {
        const totalBytes = imageTotalBytes(images)
        this.emitImageUploadProgress({
          uploadId: imageUploadId,
          imageIndex: 0,
          imageCount: images.length,
          loadedBytes: 0,
          totalBytes,
          percent: 0,
          phase: cancelled ? 'cancelled' : 'failed',
          error: errorMessage,
        })
      }
      return {
        success: false,
        error: errorMessage,
        ...(deliveryUnknown && !dailyReport ? { deliveryUnknown: true } : {}),
        ...(dailyReport && error instanceof CclinkRequestError
          ? { remoteError: error.remoteError }
          : {}),
      }
    } finally {
      if (ownsSubmissionLock) this.submittingAgentSessions.delete(sessionId)
      if (imageUploadId && this.imageUploads.get(imageUploadId)?.controller === uploadController) {
        this.imageUploads.delete(imageUploadId)
      }
    }
  }

  async stopAgentRun(
    ref: RemoteWorkspaceRef,
    sessionId: string,
  ): Promise<{ success: boolean; error?: string }> {
    let locked = false
    try {
      this.assertHistoryRecovered(ref.endpointId)
      this.assertSessionMatches(ref, sessionId)
      if (this.sessionControls.has(sessionId) || this.submittingAgentSessions.has(sessionId))
        throw new Error('会话操作正在提交，请稍后重试')
      this.sessionControls.add(sessionId)
      locked = true
      // Revoke automatic decisions before any connection await. A cancellation
      // timeout does not authorize continuing a possibly stopped run.
      const target = this.activeAgentRequests.get(sessionId)
      if (target) {
        target.stopping = true
        this.clearApprovalRetries(undefined, sessionId)
      }
      await this.requireOnline()
      if (!target) await this.syncSessions(ref.endpointId)
      const active = this.activeAgentRequests.get(sessionId)
      if (target && target !== active) throw new Error('远端任务已变化，未停止其他轮次')
      const targetRequestId = active?.requestId
      if (!targetRequestId) throw new Error('远端未提供可停止的任务标识，请刷新会话后重试')
      const request = {
        ...createCclinkEnvelope('cancel_generation'),
        session_id: sessionId,
        target_request_id: targetRequestId,
      }
      this.recordSessionProtocolEvent(ref.endpointId, request, 'outbound')
      const response = (await this.requestRouter.request(ref.endpointId, request, [
        'cancel_generation_ack',
      ])) as CclinkCancelGenerationAckMessage
      if (
        response.session_id !== sessionId ||
        response.target_request_id !== targetRequestId ||
        !['accepted', 'already_stopping', 'already_terminal'].includes(response.status)
      )
        throw new Error('停止回执与当前任务不匹配，尚未确认停止')
      // An acknowledgement means accepted, not terminated. Only a terminal event or a
      // subsequent authoritative sync is allowed to make the conversation idle.
      return { success: true }
    } catch (error) {
      this.recordDiagnostic('agent.stop', ref.endpointId, error)
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    } finally {
      if (locked) this.sessionControls.delete(sessionId)
    }
  }

  async deleteSession(
    ref: RemoteWorkspaceRef,
    sessionId: string,
  ): Promise<{ success: boolean; error?: string }> {
    let locked = false
    try {
      this.assertHistoryRecovered(ref.endpointId)
      this.assertSessionMatches(ref, sessionId)
      if (this.sessionControls.has(sessionId) || this.submittingAgentSessions.has(sessionId))
        throw new Error('会话操作正在提交，请稍后重试')
      this.sessionControls.add(sessionId)
      locked = true
      await this.requireOnline()
      const before = await this.syncSessions(ref.endpointId)
      const remoteSession = before.sessions.find((item) => item.session_id === sessionId)
      if (remoteSession?.active_turn || this.activeAgentRequests.has(sessionId))
        throw new Error('请先停止任务，等待远端确认结束后再删除会话')
      if (remoteSession) {
        const request = { ...createCclinkEnvelope('session_delete'), session_id: sessionId }
        this.recordSessionProtocolEvent(ref.endpointId, request, 'outbound')
        await this.requestRouter.send(ref.endpointId, request)
        // session_delete has no acknowledgement. A fresh sync must prove removal before
        // local history is discarded; timeout/rejection keeps the user's history intact.
        let removed = false
        for (let attempt = 0; attempt < 4; attempt += 1) {
          if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, attempt * 300))
          const after = await this.syncSessions(ref.endpointId)
          if (!after.sessions.some((item) => item.session_id === sessionId)) {
            removed = true
            break
          }
        }
        if (!removed) throw new Error('远端尚未确认删除，会话历史已保留，请稍后重试')
      }
      this.deletedSessionIds.add(sessionId)
      this.clearToolApprovals(sessionId)
      this.activeAgentRequests.delete(sessionId)
      this.stoppedAgentRequestIds.delete(sessionId)
      this.stoppedAgentSessionsWithoutRequest.delete(sessionId)
      this.clearSessionStreams(ref.endpointId, sessionId)
      this.sessions.delete(sessionId)
      this.messages.delete(sessionId)
      await this.saveState()
      this.emitRealtime({ type: 'sessions', serverId: ref.endpointId, sessionId })
      return { success: true }
    } catch (error) {
      this.recordDiagnostic('session.delete', ref.endpointId, error)
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    } finally {
      if (locked) this.sessionControls.delete(sessionId)
    }
  }

  stopTrackingAgentRun(
    ref: RemoteWorkspaceRef,
    sessionId: string,
  ): { success: boolean; error?: string } {
    const session = this.assertSessionMatches(ref, sessionId)
    if (session.status !== 'active') return { success: true }

    const activeRequest = this.activeAgentRequests.get(sessionId)?.requestId
    if (activeRequest) {
      const stopped = this.stoppedAgentRequestIds.get(sessionId) ?? []
      this.stoppedAgentRequestIds.set(
        sessionId,
        [...stopped.filter((requestId) => requestId !== activeRequest), activeRequest].slice(-16),
      )
    } else {
      this.stoppedAgentSessionsWithoutRequest.add(sessionId)
    }
    this.activeAgentRequests.delete(sessionId)
    this.clearToolApprovals(sessionId)
    this.clearSessionStreams(ref.endpointId, sessionId)

    const systemMessage: CclinkRemoteMessage = {
      type: 'system',
      id: `remote-tracking-stopped-${activeRequest ?? randomUUID()}`,
      content: '已停止在 Studio 中跟踪这条远程任务；这不代表远端已取消，继续发送前请确认远端状态。',
      timestamp: nowSeconds(),
    }
    this.appendMessage(sessionId, systemMessage)
    this.setSessionStatus(sessionId, 'idle')
    this.emitRealtime({ type: 'sessions', serverId: ref.endpointId, sessionId })
    this.emitRealtime({
      type: 'conversation',
      serverId: ref.endpointId,
      sessionId,
      phase: 'untracked',
      message: systemMessage,
    })
    return { success: true }
  }

  async resolveToolApproval(
    input: {
      ref: RemoteWorkspaceRef
      sessionId: string
      requestId: string
      toolUseId: string
      approved: boolean
    },
    origin: 'user' | 'policy' = 'user',
  ): Promise<ApprovalResult> {
    const key = this.toolApprovalKey(input.ref.endpointId, input.sessionId, input.toolUseId)
    const live = this.liveToolApprovals.get(key)
    if (!live || live.event.request_id !== input.requestId) {
      return { success: false, error: '该操作已完成审批或权限请求已失效，请等待新的请求。' }
    }
    if (
      origin === 'user' &&
      this.activeAgentRequests.get(input.sessionId)?.permissionMode === 'full'
    )
      return { success: false, error: '本轮请求由 Studio 处理' }
    if (live.decision)
      return live.decisionApproved === input.approved
        ? live.decision
        : { success: false, error: '该操作的审批正在提交，不能同时提交相反决定。' }
    const decision = this.sendToolApproval(input, origin, live)
    if (live?.event.request_id === input.requestId) {
      live.decision = decision
      live.decisionApproved = input.approved
      void decision.finally(() => {
        if (live.decision === decision) live.decision = undefined
      })
    }
    return decision
  }

  private async sendToolApproval(
    input: {
      ref: RemoteWorkspaceRef
      sessionId: string
      requestId: string
      toolUseId: string
      approved: boolean
    },
    origin: 'user' | 'policy',
    live?: LiveToolApproval,
  ): Promise<ApprovalResult> {
    const generation = this.approvalGeneration
    try {
      await this.requireOnline()
      await this.requireCapability(input.ref, 'agent.session')
      const session = this.assertSessionMatches(input.ref, input.sessionId)
      if (
        generation !== this.approvalGeneration ||
        session.status === 'archived' ||
        session.workspacePath !== input.ref.path ||
        (live && !this.isLiveToolApproval(live))
      ) {
        return { success: false, error: '远程审批上下文已变化，请等待新的权限请求。' }
      }
      const pending = (this.messages.get(input.sessionId) ?? []).find(
        (message) => message.type === 'agentTool' && message.tool.id === input.toolUseId,
      )
      if (
        pending?.type !== 'agentTool' ||
        !pending.tool.requiresApproval ||
        pending.tool.requestId !== input.requestId ||
        (pending.tool.state !== 'pending' && pending.tool.state !== 'executing')
      ) {
        return { success: false, error: '该操作已完成审批或权限请求已失效，请重新发起任务。' }
      }
      if (pending.tool.expiresAt && normalizeTimestamp(pending.tool.expiresAt) <= nowSeconds()) {
        return { success: false, error: '远程权限请求已过期，请重新发起任务。' }
      }
      if (origin === 'policy') {
        if (!live || !this.canAutomaticallyDecide(live)) {
          return { success: false, error: '远程运行归属不明确，未应答。' }
        }
        const plan = this.planToolAuthorization(live)
        if (plan.behavior !== (input.approved ? 'allow' : 'deny')) {
          return { success: false, error: '权限策略已变化，未应答。' }
        }
      } else if (input.approved && live && this.planToolAuthorization(live).behavior === 'deny') {
        return { success: false, error: this.planToolAuthorization(live).reason }
      }
      const controlRequestId = randomUUID()
      const response = (await this.requestRouter.request(
        input.ref.endpointId,
        {
          ...createCclinkEnvelope('tool_approval_response', {
            request_id: controlRequestId,
            trace_id: input.requestId,
          }),
          request_id: controlRequestId,
          session_id: input.sessionId,
          tool_use_id: input.toolUseId,
          approved: input.approved,
          explicit_user_decision: origin === 'user',
        },
        ['tool_approval_ack'],
        15_000,
      )) as {
        cc_type: 'tool_approval_ack'
        session_id?: string
        tool_use_id?: string
        approved?: boolean
        status?: string
      }
      if (
        response.status !== 'accepted' ||
        response.session_id !== input.sessionId ||
        response.tool_use_id !== input.toolUseId ||
        response.approved !== input.approved
      ) {
        throw new Error('远程 Agent 返回了不匹配的审批确认')
      }
      if (generation !== this.approvalGeneration || (live && !this.isLiveToolApproval(live)))
        return { success: false, error: '审批回执已过期，未更新当前会话' }
      this.updateToolApproval(input.sessionId, input.toolUseId, input.requestId, input.approved)
      this.recordSessionProtocolEvent(
        input.ref.endpointId,
        {
          ...createCclinkEnvelope('tool_approval_response', {
            request_id: controlRequestId,
            trace_id: input.requestId,
          }),
          session_id: input.sessionId,
          tool_use_id: input.toolUseId,
          status: input.approved ? `${origin}_allowed` : `${origin}_denied`,
        } as CclinkProtocolMessage,
        'outbound',
      )
      return { success: true }
    } catch (error) {
      this.recordDiagnostic('agent.approval', input.ref.endpointId, error)
      if (
        error instanceof CclinkRequestError &&
        ENDED_TOOL_APPROVAL_CODES.has(error.remoteError.code)
      ) {
        const reason = '该操作的 Runtime 权限请求已失效，无法继续审批。请重新发起任务。'
        const pending = (this.messages.get(input.sessionId) ?? []).find(
          (message) => message.type === 'agentTool' && message.tool.id === input.toolUseId,
        )
        // 远端明确关闭请求才能撤销确认卡；超时和断网仍保留未确认状态。
        // 迟到的拒绝不能覆盖已收到的完成事件或新的权限请求。
        if (
          pending?.type === 'agentTool' &&
          pending.tool.requiresApproval &&
          pending.tool.requestId === input.requestId &&
          (pending.tool.state === 'pending' || pending.tool.state === 'executing')
        ) {
          const failed: CclinkRemoteMessage = {
            ...pending,
            tool: {
              ...pending.tool,
              state: 'failed',
              requiresApproval: false,
              approvalResolved: true,
              error: reason,
            },
          }
          this.appendMessage(input.sessionId, failed)
          this.emitRealtime({
            type: 'conversation',
            serverId: input.ref.endpointId,
            sessionId: input.sessionId,
            phase: 'message',
            message: failed,
          })
        }
        return { success: false, error: reason }
      }
      return {
        success: false,
        error: error instanceof Error ? error.message : '远程审批发送失败',
        ...(origin === 'policy' && error instanceof CclinkRequestError
          ? { retryable: error.remoteError.layer === 'transport' && error.remoteError.retryable }
          : {}),
      }
    }
  }

  async answerQuestion(
    input: CclinkQuestionAnswerInput,
    stillAuthorized?: () => boolean,
  ): Promise<{ success: boolean; error?: string }> {
    let awaitingAnswerAck = false
    try {
      await this.requireOnline()
      await this.requireCapability(input.ref, 'agent.session')
      this.assertSessionMatches(input.ref, input.sessionId)
      if (stillAuthorized && !stillAuthorized())
        return { success: false, error: '本轮自动应答授权已失效' }
      const question = this.findPendingQuestion(input.sessionId, input.toolUseId, input.requestId)
      // Recheck after the online and capability awaits. Ordinary replies may
      // resume expired questions as a new turn, but skipping targets only a live one.
      const active = this.activeAgentRequests.get(input.sessionId)
      if (
        input.currentTurnOnly &&
        (question.status === 'expired' ||
          this.sessions.get(input.sessionId)?.status !== 'active' ||
          active?.stopping ||
          (active &&
            active.requestId !== question.requestId &&
            active.requestId !== question.traceId) ||
          findReplyableRemoteQuestion(this.messages.get(input.sessionId) ?? []) !== question)
      )
        throw new Error('当前已不在等待该问题，未发送跳过指令')
      const normalizedAnswers = Object.fromEntries(
        question.questions.map((item) => {
          const answer = input.answers[item.question] ?? input.answers[item.id]
          if (!answer?.trim()) throw new Error(`请回答：${item.question}`)
          return [item.question, answer.trim()]
        }),
      )
      const controlRequestId = randomUUID()
      awaitingAnswerAck = true
      const response = (await this.requestRouter.request(
        input.ref.endpointId,
        {
          ...createCclinkEnvelope('question_answer', {
            request_id: controlRequestId,
            trace_id: input.requestId,
          }),
          request_id: controlRequestId,
          session_id: input.sessionId,
          tool_use_id: input.toolUseId,
          answers: normalizedAnswers,
        },
        ['question_answer_ack'],
        15_000,
      )) as {
        cc_type: 'question_answer_ack'
        session_id?: string
        tool_use_id?: string
        status?: string
        resolution?: string
        new_turn_request_id?: string
      }
      const acceptedAsNewTurn =
        response.status === 'accepted_as_new_turn' &&
        response.resolution === 'new_turn' &&
        typeof response.new_turn_request_id === 'string' &&
        response.new_turn_request_id.trim().length > 0
      if (
        (!acceptedAsNewTurn && response.status !== 'accepted') ||
        response.session_id !== input.sessionId ||
        response.tool_use_id !== input.toolUseId
      ) {
        throw new Error('远程 Agent 返回了不匹配的问题确认')
      }
      this.updateQuestionStatus(input.ref.endpointId, {
        session_id: input.sessionId,
        request_id: input.requestId,
        tool_use_id: input.toolUseId,
        status: 'resolved',
        resolution: acceptedAsNewTurn ? 'new_turn' : 'original_turn',
      })
      return { success: true }
    } catch (error) {
      this.recordDiagnostic('agent.question', input.ref.endpointId, error)
      if (error instanceof CclinkRequestError) {
        // question_status 可能先于 ACK 到达；传输超时不能推翻匹配问题的接收事实。
        const current = (this.messages.get(input.sessionId) ?? []).find(
          (message) =>
            message.type === 'userQuestion' &&
            message.toolUseId === input.toolUseId &&
            message.requestId === input.requestId,
        )
        if (
          awaitingAnswerAck &&
          error.remoteError.layer === 'transport' &&
          current?.type === 'userQuestion' &&
          current.answered &&
          this.sessions.get(input.sessionId)?.serverId === input.ref.endpointId
        ) {
          return { success: true }
        }
        const code = error.remoteError.code
        const status =
          code === 'QUESTION_ANSWER_EXPIRED' || code === 'QUESTION_ANSWER_TIMEOUT'
            ? 'expired'
            : code === 'QUESTION_CANCELLED'
              ? 'cancelled'
              : code === 'QUESTION_ANSWER_NOT_PENDING' || code === 'CONTROL_REQUEST_ENDED'
                ? 'ended'
                : null
        if (status) {
          this.updateQuestionStatus(input.ref.endpointId, {
            session_id: input.sessionId,
            request_id: input.requestId,
            tool_use_id: input.toolUseId,
            status,
            reason_code: code,
          })
        }
      }
      return { success: false, error: error instanceof Error ? error.message : '远程问题回答失败' }
    }
  }

  async respondPermission(
    input: {
      serverId: string
      requestId: string
      approved: boolean
      remember?: boolean
    },
    stillAuthorized?: () => boolean,
  ): Promise<ApprovalResult> {
    try {
      await this.requireOnline()
      if (stillAuthorized && !stillAuthorized())
        return { success: false, error: '本轮自动审批授权已失效' }
      if (!this.servers.has(input.serverId)) throw new Error('远程设备不存在')
      await this.requestRouter.send(input.serverId, {
        ...createCclinkEnvelope('permission_response', {
          request_id: input.requestId,
          trace_id: input.requestId,
        }),
        request_id: input.requestId,
        approved: input.approved,
        remember: input.remember === true,
      })
      return { success: true }
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : '远程权限响应失败',
        ...(stillAuthorized && error instanceof CclinkRequestError
          ? { retryable: error.remoteError.layer === 'transport' && error.remoteError.retryable }
          : {}),
      }
    }
  }

  async getStatus(ref: RemoteWorkspaceRef): Promise<RemoteStatus> {
    const id = ref.endpointId
    const canProbe = this.servers.get(id)?.status === 'online' && this.status.state === 'online'
    const lifetime = canProbe ? (this.probeLifetimes.get(id) ?? Symbol()) : undefined
    if (lifetime) this.probeLifetimes.set(id, lifetime)
    const result = lifetime ? await this.getLiveCapabilityProbe(id, lifetime) : null
    const server = this.servers.get(id)
    const online =
      canProbe &&
      this.probeLifetimes.get(id) === lifetime &&
      server?.status === 'online' &&
      this.status.state === 'online'
    const probeResult = online ? result : null
    const probe = probeResult?.response ?? null
    const protocolVersion = valueAsString(
      probe?.protocolVersion ??
        probe?.protocol_version ??
        probe?.sender?.protocol_version ??
        server?.protocolVersion,
    )
    const minProtocolVersion = valueAsString(
      probe?.minProtocolVersion ??
        probe?.min_protocol_version ??
        probe?.sender?.min_protocol_version ??
        server?.minProtocolVersion,
    )
    const compatibility = protocolCompatibility(protocolVersion, minProtocolVersion)
    // Live capability execution is fail-closed. Normalize every capability expression carried by
    // the correlated probe response, including the standard sender envelope retained by bounded
    // transports when optional probe diagnostics are omitted.
    const capabilitySignals = collectCapabilitySignals(probe)
    const has = (...keys: string[]): boolean => keys.some((key) => capabilitySignals.has(key))
    const fileCapability = (groupedKey: string, legacyKey: string): boolean =>
      online && has(`file.${groupedKey}`, legacyKey)
    const sessionStreaming =
      online &&
      has(
        'session.streaming',
        'session_streaming',
        'agent.stream_json_input',
        'stream_json_input',
        'agent.runtime_select',
        'runtime_select',
      )
    const imageInput = online && has('file.image_input', 'agent.image_input', 'image_input')
    const agentVersion = valueAsString(
      probe?.agentVersion ?? probe?.agent_version ?? probe?.sender?.version ?? server?.agentVersion,
    )
    const runtime = valueAsString(probe?.runtime)
    const probeState = valueAsString(probe?.runtime_probe?.refresh_state) ?? 'unknown'
    const capabilityProbeIncomplete =
      online && probe?.payload_truncated === true && capabilitySignals.size === 0
        ? remoteError(
            'remote-agent',
            REMOTE_ERROR_CODE.CAPABILITY_PROBE_INCOMPLETE,
            '能力探测响应不完整，Studio 无法判定远程能力，将自动重试',
            true,
            {
              payloadTruncated: true,
              truncationReason: probe.payload_truncation_reason ?? 'unknown',
            },
          )
        : undefined
    const capabilityUnavailable =
      online && probe && !capabilityProbeIncomplete && !sessionStreaming
        ? remoteError(
            'remote-agent',
            REMOTE_ERROR_CODE.CAPABILITY_UNAVAILABLE,
            [
              '远程 Agent 已响应能力探测，但未声明远程会话/流式消息能力',
              agentVersion ? `Agent ${agentVersion}` : '',
              runtime ? `runtime ${runtime}` : '',
              probeState !== 'unknown' ? `probe ${probeState}` : '',
            ]
              .filter(Boolean)
              .join(' · '),
            probeState === 'pending' ||
              probeState === 'refreshing' ||
              probe?.runtime_probe?.stale === true,
          )
        : undefined
    return {
      ref,
      state: online
        ? 'online'
        : this.status.state !== 'online' || server?.status === 'online'
          ? 'offline'
          : (server?.status ?? 'unknown'),
      endpointName: server?.name,
      agentVersion,
      protocolVersion,
      runtime,
      ...(probe
        ? {
            capabilityProbe: {
              state: probeState,
              ...(probe.runtime_probe?.checked_at != null
                ? { checkedAt: String(probe.runtime_probe.checked_at) }
                : {}),
              stale: probe.runtime_probe?.stale === true,
              response: probe,
            },
          }
        : {}),
      compatibility,
      workspacePath: ref.path,
      capabilities: {
        file: {
          tree: fileCapability('tree', 'file_tree'),
          read: fileCapability('read', 'file_read'),
          write: fileCapability('write', 'file_write'),
          create: fileCapability('create', 'file_create'),
          rename: fileCapability('rename', 'file_rename'),
          delete: fileCapability('delete', 'file_delete'),
        },
        shell: {
          pty: online && has('shell.terminal_workspace_pty', 'terminal_workspace_pty'),
          ...(online &&
          has('shell.terminal_read_output_v1', 'terminal_read_output_v1') &&
          has('shell.terminal_workspace_pty', 'terminal_workspace_pty')
            ? { terminalRead: true }
            : {}),
        },
        agent: { session: sessionStreaming, stream: sessionStreaming, imageInput },
      },
      ...(!online
        ? {
            remoteError: remoteError(
              'transport',
              REMOTE_ERROR_CODE.TRANSPORT_UNAVAILABLE,
              '远程设备当前不可用',
              true,
            ),
          }
        : probeResult?.error
          ? {
              remoteError: probeResult.error,
            }
          : capabilityProbeIncomplete
            ? { remoteError: capabilityProbeIncomplete }
            : capabilityUnavailable
              ? { remoteError: capabilityUnavailable }
              : {}),
    }
  }

  async diagnose(ref: RemoteWorkspaceRef, sessionId?: string): Promise<RemoteDiagnosticReport> {
    const status = await this.getStatus(ref)
    if (status.remoteError) {
      this.diagnosticLog.record('status', {
        ...status.remoteError,
        context: { ...status.remoteError.context, endpointId: ref.endpointId },
      })
    }
    const session = sessionId ? this.assertSessionMatches(ref, sessionId) : undefined
    return buildRemoteDiagnosticReport(
      status,
      this.diagnosticLog.recent(ref.endpointId),
      session
        ? {
            session: { ...session },
            messages: this.listMessages(session.id).slice(-REMOTE_SESSION_DIAGNOSTIC_MESSAGE_LIMIT),
            messageLimit: REMOTE_SESSION_DIAGNOSTIC_MESSAGE_LIMIT,
            events: this.diagnosticLog.recentSession(ref.endpointId, session.id),
            eventLimit: REMOTE_SESSION_DIAGNOSTIC_EVENT_LIMIT,
            processLocalOnly: true,
          }
        : undefined,
    )
  }

  async listFileTree(request: RemoteFileTreeRequest): Promise<RemoteFileTreeResult> {
    const validation = this.validateWorkspace(request.ref, request.path ?? request.ref.path)
    if (validation) return validation
    try {
      await this.requireCapability(request.ref, 'file.tree')
    } catch (error) {
      const result = requestFailure(error)
      this.recordDiagnostic('file.tree', request.ref.endpointId, result)
      return result
    }
    const result = await this.requestFileTree(
      request.ref.endpointId,
      request.path ?? request.ref.path,
      request.depth ?? 1,
    )
    if (!result.success) this.recordDiagnostic('file.tree', request.ref.endpointId, result)
    return result
  }

  async readFile(request: RemoteFileReadRequest): Promise<RemoteFileReadResult> {
    const validation = this.validateWorkspace(request.ref, request.path)
    if (validation) return validation
    try {
      await this.requireCapability(request.ref, 'file.read')
      const firstLine = normalizePositiveLine(request.startLine) ?? 1
      const requestedEndLine = normalizePositiveLine(request.endLine)
      if (requestedEndLine !== undefined && requestedEndLine < firstLine) {
        return this.fileReadFailure(
          request.ref.endpointId,
          REMOTE_ERROR_CODE.FILE_PROTOCOL_INVALID,
          '远程文件读取范围无效',
          false,
        )
      }

      const chunks: string[] = []
      let nextLine = firstLine
      let pageLineLimit = REMOTE_FILE_READ_PAGE_LINES
      let totalLines: number | null = null
      let sha256: string | null = null
      let accumulatedBytes = 0

      for (let attempt = 0; attempt < MAX_REMOTE_FILE_READ_ATTEMPTS; attempt += 1) {
        const endLine = Math.min(
          nextLine + pageLineLimit - 1,
          requestedEndLine ?? Number.MAX_SAFE_INTEGER,
        )
        const message = {
          ...createCclinkEnvelope('file_read_request'),
          path: request.path,
          start_line: nextLine,
          end_line: endLine,
          file_scope: 'server',
        }
        const response = (await this.requestRouter.request(request.ref.endpointId, message, [
          'file_read_response',
        ])) as CclinkFileReadResponseMessage

        if (response.error) {
          if (/ENOENT|no such file|file not found|文件不存在|找不到文件/i.test(response.error))
            return this.fileReadFailure(
              request.ref.endpointId,
              REMOTE_ERROR_CODE.FILE_NOT_FOUND,
              '文件不存在',
              false,
            )
          return this.fileReadFailure(
            request.ref.endpointId,
            REMOTE_ERROR_CODE.FILE_FAILED,
            response.error,
            true,
          )
        }
        if (response.is_binary === true) {
          return this.fileReadFailure(
            request.ref.endpointId,
            REMOTE_ERROR_CODE.FILE_FAILED,
            '远程文件是二进制文件，无法在文本编辑器中打开',
            false,
          )
        }
        if (response.content_truncated === true || response.payload_truncated === true) {
          if (pageLineLimit === 1) {
            return this.fileReadFailure(
              request.ref.endpointId,
              REMOTE_ERROR_CODE.FILE_READ_INCOMPLETE,
              '远程文件包含超过消息上限的单行，无法安全读取完整内容',
              false,
            )
          }
          pageLineLimit = Math.max(1, Math.floor(pageLineLimit / 2))
          continue
        }

        const responseTotalLines = normalizePositiveLine(response.total_lines)
        const responseStartLine = normalizePositiveLine(response.start_line) ?? nextLine
        const responseEndLine =
          normalizePositiveLine(response.end_line) ??
          (responseTotalLines === undefined ? undefined : Math.min(endLine, responseTotalLines))
        if (
          response.content === undefined ||
          response.path !== request.path ||
          responseTotalLines === undefined ||
          responseStartLine !== nextLine ||
          responseEndLine === undefined ||
          responseEndLine < responseStartLine ||
          responseEndLine > endLine ||
          responseEndLine > responseTotalLines
        ) {
          return this.fileReadFailure(
            request.ref.endpointId,
            REMOTE_ERROR_CODE.FILE_PROTOCOL_INVALID,
            '远程 Agent 返回了无效的文件分页响应',
            true,
          )
        }
        if (totalLines !== null && responseTotalLines !== totalLines) {
          return this.fileReadFailure(
            request.ref.endpointId,
            REMOTE_ERROR_CODE.FILE_CHANGED_DURING_READ,
            '远程文件在读取过程中发生变化，请重新读取',
            true,
          )
        }
        totalLines = responseTotalLines
        if (sha256 !== null && response.content_sha256 !== sha256) {
          return this.fileReadFailure(
            request.ref.endpointId,
            REMOTE_ERROR_CODE.FILE_CHANGED_DURING_READ,
            '远程文件在读取过程中发生变化，请重新读取',
            true,
          )
        }
        if (sha256 === null && response.content_sha256) sha256 = response.content_sha256

        const separatorBytes = chunks.length > 0 ? 1 : 0
        accumulatedBytes += separatorBytes + Buffer.byteLength(response.content, 'utf8')
        if (accumulatedBytes > MAX_FILE_BYTES) {
          return this.fileReadFailure(
            request.ref.endpointId,
            REMOTE_ERROR_CODE.FILE_TOO_LARGE,
            '远程文件超过 2 MiB 读取上限',
            false,
          )
        }
        chunks.push(response.content)

        const hasMore = response.has_more === true || responseEndLine < responseTotalLines
        const reachedRequestedEnd =
          requestedEndLine !== undefined && responseEndLine >= requestedEndLine
        if (!hasMore || reachedRequestedEnd) {
          const content = chunks.join('\n')
          const complete = firstLine === 1 && !hasMore
          if (
            complete &&
            sha256 !== null &&
            createHash('sha256').update(Buffer.from(content, 'utf8')).digest('hex') !== sha256
          ) {
            return this.fileReadFailure(
              request.ref.endpointId,
              REMOTE_ERROR_CODE.FILE_READ_INCOMPLETE,
              '远程文件内容校验失败，请重新读取',
              true,
            )
          }
          return {
            success: true,
            file: {
              path: request.path,
              content,
              totalLines,
              complete,
              ...(sha256 ? { sha256 } : {}),
            },
          }
        }

        nextLine = responseEndLine + 1
        pageLineLimit = REMOTE_FILE_READ_PAGE_LINES
      }

      return this.fileReadFailure(
        request.ref.endpointId,
        REMOTE_ERROR_CODE.FILE_READ_INCOMPLETE,
        '远程文件分页数量超过安全上限，无法读取完整内容',
        false,
      )
    } catch (error) {
      const result = requestFailure(error)
      this.recordDiagnostic('file.read', request.ref.endpointId, result)
      return result
    }
  }

  private fileReadFailure(
    endpointId: string,
    code: string,
    message: string,
    retryable: boolean,
  ): RemoteFileReadResult {
    const result = failure('file-provider', code, message, retryable)
    this.recordDiagnostic('file.read', endpointId, result)
    return result
  }

  async writeFile(request: RemoteFileWriteRequest): Promise<RemoteFileMutationResult> {
    try {
      await this.requireCapability(request.ref, 'file.write')
    } catch (error) {
      const result = mutationFailure(error instanceof Error ? error.message : String(error), true)
      this.recordDiagnostic('file.write', request.ref.endpointId, result)
      return result
    }
    const context = this.mutationContext(request, 'file_write')
    if (!context.ok) return context.result
    const content = Buffer.from(request.content, 'utf8')
    if (content.length > MAX_FILE_BYTES) return mutationFailure('远程文件超过 2 MiB 修改上限')
    if (content.length > INLINE_FILE_BYTES) {
      return this.sendChunkedMutation(
        request,
        content,
        'write',
        context.path(request.path),
        request.expectedSha256,
      )
    }
    const message: CclinkFileWriteRequestMessage = {
      ...this.mutationEnvelope('file_write_request', request),
      path: context.path(request.path),
      encoding: 'utf8',
      content_base64: content.toString('base64'),
      total_bytes: content.length,
      content_sha256: createHash('sha256').update(content).digest('hex'),
      expected_sha256: request.expectedSha256,
    }
    return this.sendMutation(request.ref.endpointId, message, 'file_write_response')
  }

  async createFile(request: RemoteFileCreateRequest): Promise<RemoteFileMutationResult> {
    try {
      await this.requireCapability(request.ref, 'file.create')
    } catch (error) {
      const result = mutationFailure(error instanceof Error ? error.message : String(error), true)
      this.recordDiagnostic('file.create', request.ref.endpointId, result)
      return result
    }
    const context = this.mutationContext(request, 'file_create')
    if (!context.ok) return context.result
    const content = Buffer.from(request.content ?? '', 'utf8')
    if (content.length > MAX_FILE_BYTES) return mutationFailure('远程文件超过 2 MiB 创建上限')
    if (request.type === 'file' && content.length > INLINE_FILE_BYTES) {
      return this.sendChunkedMutation(request, content, 'create_file', context.path(request.path))
    }
    const message: CclinkFileCreateRequestMessage = {
      ...this.mutationEnvelope('file_create_request', request),
      path: context.path(request.path),
      kind: request.type,
      overwrite: false,
      ...(request.type === 'file'
        ? {
            encoding: 'utf8' as const,
            content_base64: content.toString('base64'),
            total_bytes: content.length,
            content_sha256: createHash('sha256').update(content).digest('hex'),
          }
        : {}),
    }
    return this.sendMutation(request.ref.endpointId, message, 'file_create_response')
  }

  async renameFile(request: RemoteFileRenameRequest): Promise<RemoteFileMutationResult> {
    try {
      await this.requireCapability(request.ref, 'file.rename')
    } catch (error) {
      const result = mutationFailure(error instanceof Error ? error.message : String(error), true)
      this.recordDiagnostic('file.rename', request.ref.endpointId, result)
      return result
    }
    const context = this.mutationContext(request, 'file_rename')
    if (!context.ok) return context.result
    const message: CclinkFileRenameRequestMessage = {
      ...this.mutationEnvelope('file_rename_request', request),
      source_path: context.path(request.oldPath),
      destination_path: context.path(request.newPath),
      overwrite: false,
    }
    return this.sendMutation(request.ref.endpointId, message, 'file_rename_response')
  }

  async deleteFile(request: RemoteFileDeleteRequest): Promise<RemoteFileMutationResult> {
    try {
      await this.requireCapability(request.ref, 'file.delete')
    } catch (error) {
      const result = mutationFailure(error instanceof Error ? error.message : String(error), true)
      this.recordDiagnostic('file.delete', request.ref.endpointId, result)
      return result
    }
    const context = this.mutationContext(request, 'file_delete')
    if (!context.ok) return context.result
    const message: CclinkFileDeleteRequestMessage = {
      ...this.mutationEnvelope('file_delete_request', request),
      path: context.path(request.path),
      recursive: request.recursive === true,
      ...(request.expectedSha256 ? { expected_sha256: request.expectedSha256 } : {}),
    }
    return this.sendMutation(request.ref.endpointId, message, 'file_delete_response')
  }

  private mutationContext(
    request: { ref: RemoteWorkspaceRef; sessionId: string },
    capability: 'file_write' | 'file_create' | 'file_rename' | 'file_delete',
  ):
    | { ok: true; path: (target: string) => string }
    | { ok: false; result: RemoteFileMutationResult } {
    const validation = this.validateWorkspace(request.ref, request.ref.path)
    if (validation)
      return { ok: false, result: mutationFailure(validation.error || '远程工作空间不可用') }
    const server = this.servers.get(request.ref.endpointId)
    if (!supports(server, capability)) {
      return { ok: false, result: mutationFailure(`当前 Agent 未声明 ${capability} 能力`, true) }
    }
    const session = this.sessions.get(request.sessionId)
    if (!session || !sessionMatchesRemoteWorkspace(session, request.ref)) {
      return { ok: false, result: mutationFailure('文件修改必须绑定当前远程工作空间 Session') }
    }
    return { ok: true, path: (target) => relativeRemotePath(request.ref.path, target) }
  }

  private mutationEnvelope<T extends CclinkMessageType>(
    ccType: T,
    request: {
      ref: RemoteWorkspaceRef
      sessionId: string
      operationId: string
      operationCreatedAt: number
      operationExpiresAt: number
    },
  ) {
    return {
      ...createCclinkEnvelope(ccType, {
        request_id: request.operationId,
        trace_id: request.operationId,
      }),
      mutation_v: 1 as const,
      request_id: request.operationId,
      trace_id: request.operationId,
      operation_id: request.operationId,
      operation_created_at: request.operationCreatedAt,
      operation_expires_at: request.operationExpiresAt,
      agent_id: request.ref.endpointId,
      session_id: request.sessionId,
      workspace_id: request.ref.workspaceId,
      workspace_path: request.ref.path,
    }
  }

  private async sendMutation(
    serverId: string,
    message: CclinkProtocolMessage,
    expectedType:
      | 'file_write_response'
      | 'file_create_response'
      | 'file_rename_response'
      | 'file_delete_response',
  ): Promise<RemoteFileMutationResult> {
    try {
      const response = (await this.requestRouter.request(
        serverId,
        message,
        [expectedType],
        30_000,
      )) as CclinkMutationResponseMessage
      if (response.status !== 'ok') {
        const result = mutationFailure(response.message || response.code || '远程文件修改失败')
        this.recordDiagnostic(`file.${expectedType}`, serverId, result)
        return result
      }
      return {
        success: true,
        operationId: response.operation_id,
        replayed: response.replayed,
        diskState: response.disk_state,
        path: response.destination_path || response.path,
        sha256: response.sha256,
      }
    } catch (error) {
      const result = mutationFailure(error instanceof Error ? error.message : '远程文件修改失败')
      this.recordDiagnostic(`file.${expectedType}`, serverId, result)
      return result
    }
  }

  private async sendChunkedMutation(
    request: RemoteFileWriteRequest | RemoteFileCreateRequest,
    content: Buffer,
    operation: 'write' | 'create_file',
    path: string,
    expectedSha256?: string,
  ): Promise<RemoteFileMutationResult> {
    try {
      const identity = await this.auth.ensureIdentity()
      const transferId = stableTransferId(request.operationId)
      const contentSha256 = sha256(content)
      const chunkCount = Math.ceil(content.length / FILE_CHUNK_BYTES)
      const fingerprint = mutationFingerprint({
        actualSender: identity.clientImUserId,
        agentId: request.ref.endpointId,
        sessionId: request.sessionId,
        workspaceId: request.ref.workspaceId,
        operation,
        operationId: request.operationId,
        operationCreatedAt: request.operationCreatedAt,
        operationExpiresAt: request.operationExpiresAt,
        path,
        totalBytes: content.length,
        contentSha256,
        expectedSha256,
      })
      let state = await this.transferControl(
        request,
        transferId,
        fingerprint,
        'file_mutation_status_request',
        'file_mutation_status_response',
      )
      const existing = transferResult(state)
      if (existing) return existing
      if (state.status !== 'ok' && state.state !== 'unknown') return transferFailure(state)
      if (state.state === 'unknown') {
        const begin: CclinkFileMutationBeginRequestMessage = {
          ...this.transferEnvelope('file_mutation_begin_request', request, transferId),
          operation,
          path,
          encoding: 'utf8',
          total_bytes: content.length,
          content_sha256: contentSha256,
          ...(expectedSha256 ? { expected_sha256: expectedSha256 } : {}),
          ...(operation === 'create_file' ? { overwrite: false as const } : {}),
          chunk_size: FILE_CHUNK_BYTES,
          chunk_count: chunkCount,
        }
        state = await this.requestTransfer(
          request.ref.endpointId,
          begin,
          'file_mutation_begin_response',
        )
        const begun = transferResult(state)
        if (begun) return begun
        if (state.status !== 'ok') return transferFailure(state)
      }
      const missing = indexesFromRanges(state.missing_ranges, chunkCount)
      for (let offset = 0; offset < missing.length; offset += CHUNK_SEND_CONCURRENCY) {
        const batch = missing.slice(offset, offset + CHUNK_SEND_CONCURRENCY)
        const responses = await Promise.all(
          batch.map((chunkIndex) => {
            const start = chunkIndex * FILE_CHUNK_BYTES
            const chunk = content.subarray(
              start,
              Math.min(start + FILE_CHUNK_BYTES, content.length),
            )
            const chunkMessage: CclinkFileMutationChunkRequestMessage = {
              ...this.transferEnvelope('file_mutation_chunk_request', request, transferId),
              operation_fingerprint: fingerprint,
              chunk_index: chunkIndex,
              chunk_count: chunkCount,
              decoded_bytes: chunk.length,
              chunk_sha256: sha256(chunk),
              content_base64: chunk.toString('base64'),
            }
            return this.requestTransfer(
              request.ref.endpointId,
              chunkMessage,
              'file_mutation_chunk_response',
            )
          }),
        )
        const failed = responses.find((response) => response.status !== 'ok')
        if (failed) return transferFailure(failed)
      }
      const committed = await this.transferControl(
        request,
        transferId,
        fingerprint,
        'file_mutation_commit_request',
        'file_mutation_commit_response',
      )
      return transferResult(committed) ?? transferFailure(committed)
    } catch (error) {
      return mutationFailure(error instanceof Error ? error.message : '远程分块文件修改失败')
    }
  }

  private transferEnvelope<T extends CclinkMessageType>(
    ccType: T,
    request: RemoteFileWriteRequest | RemoteFileCreateRequest,
    transferId: string,
  ) {
    const requestId = randomUUID()
    return {
      ...createCclinkEnvelope(ccType, { request_id: requestId, trace_id: request.operationId }),
      mutation_v: 1 as const,
      request_id: requestId,
      trace_id: request.operationId,
      operation_id: request.operationId,
      operation_created_at: request.operationCreatedAt,
      operation_expires_at: request.operationExpiresAt,
      transfer_id: transferId,
      agent_id: request.ref.endpointId,
      session_id: request.sessionId,
      workspace_id: request.ref.workspaceId,
      workspace_path: request.ref.path,
    }
  }

  private async transferControl(
    request: RemoteFileWriteRequest | RemoteFileCreateRequest,
    transferId: string,
    fingerprint: string,
    ccType:
      | 'file_mutation_status_request'
      | 'file_mutation_commit_request'
      | 'file_mutation_abort_request',
    expectedType:
      | 'file_mutation_status_response'
      | 'file_mutation_commit_response'
      | 'file_mutation_abort_response',
  ): Promise<CclinkFileTransferResponseMessage> {
    const message: CclinkFileMutationControlRequestMessage = {
      ...this.transferEnvelope(ccType, request, transferId),
      operation_fingerprint: fingerprint,
    }
    return this.requestTransfer(request.ref.endpointId, message, expectedType)
  }

  private async requestTransfer(
    serverId: string,
    message: CclinkProtocolMessage,
    expectedType: CclinkFileTransferResponseMessage['cc_type'],
  ): Promise<CclinkFileTransferResponseMessage> {
    if (Buffer.byteLength(JSON.stringify(message), 'utf8') > MAX_MUTATION_MESSAGE_BYTES) {
      throw new Error('文件修改消息超过腾讯 IM 负载上限')
    }
    return (await this.requestRouter.request(
      serverId,
      message,
      [expectedType],
      30_000,
    )) as CclinkFileTransferResponseMessage
  }

  async destroy(): Promise<void> {
    this.setToolAuthorizationHost(null)
    await this.saveState()
    await this.disconnect()
    this.servers.clear()
    this.presenceListeners.clear()
    this.statusListeners.clear()
    this.realtimeListeners.clear()
    this.imageUploadListeners.clear()
    this.sessions.clear()
    this.messages.clear()
    this.streams.clear()
    this.pendingSessionSyncs.clear()
    this.sessionControls.clear()
    this.deletedSessionIds.clear()
  }

  private clearProbes(): void {
    this.probeLifetimes.clear()
    this.capabilityProbes.clear()
    this.capabilityProbeFailures.clear()
  }

  async disconnect(): Promise<void> {
    this.clearProbes()
    this.connectionGeneration++
    // Explicit logout ends ownership. A transport reconnect alone does not call disconnect().
    this.activeAgentRequests.clear()
    this.servers.clear()
    this.serverListGeneration++
    this.connecting = null
    this.approvalGeneration += 1
    this.clearApprovalRetries()
    this.liveToolApprovals.clear()
    for (const upload of this.imageUploads.values()) if (!upload.sending) upload.controller.abort()
    this.imageUploads.clear()
    this.timStatusUnsubscribe?.()
    this.timStatusUnsubscribe = null
    this.requestRouter.detach()
    const previous = this.timTransport
    this.timTransport = null
    this.updateStatus({ state: 'offline' })
    await previous?.dispose().catch(() => undefined)
  }

  private async connectInternal(generation: number): Promise<CclinkRealtimeStatus> {
    this.updateStatus({ state: 'connecting' })
    let transport: TimTransport | null = null
    try {
      const identity = await this.auth.ensureIdentity()
      if (generation !== this.connectionGeneration) return { state: 'offline' }
      const candidate = this.createTimTransport()
      transport = candidate
      this.timTransport = candidate
      this.timStatusUnsubscribe = candidate.onStatus((status) => {
        if (this.timTransport !== candidate) return
        if (status === 'online') {
          this.requestRouter.attach(candidate)
          const reconnected = this.status.state === 'offline' || this.status.state === 'error'
          this.updateStatus({ state: 'online' })
          if (reconnected) void this.refreshOnlineMetadata()
          return
        }
        this.requestRouter.detach()
        this.updateStatus({ state: 'offline', error: '腾讯 IM 连接已断开，等待自动恢复' })
      })
      await candidate.login(identity)
      if (generation !== this.connectionGeneration) return { state: 'offline' }
      this.requestRouter.attach(candidate)
      this.updateStatus({ state: 'online' })
    } catch (error) {
      if (generation !== this.connectionGeneration) return { state: 'offline' }
      this.timStatusUnsubscribe?.()
      this.timStatusUnsubscribe = null
      this.requestRouter.detach()
      await transport?.dispose().catch(() => undefined)
      if (this.timTransport === transport) this.timTransport = null
      this.updateStatus({
        state: 'error',
        ...(error instanceof CclinkTimComponentMissingError
          ? { code: 'TIM_COMPONENT_REQUIRED' as const }
          : {}),
        error: thrownMessage(error, 'CCLink 连接失败'),
      })
    }
    return this.getRealtimeStatus()
  }

  private async requireOnline(): Promise<void> {
    const status = await this.connect()
    if (status.state !== 'online') throw new Error(status.error || 'CCLink 实时链路连接失败')
  }

  private async requireCapability(
    ref: RemoteWorkspaceRef,
    capability:
      | 'file.tree'
      | 'file.read'
      | 'file.write'
      | 'file.create'
      | 'file.rename'
      | 'file.delete'
      | 'agent.session'
      | 'agent.stream'
      | 'agent.imageInput'
      | 'shell.pty',
  ): Promise<void> {
    const status = await this.getStatus(ref)
    if (status.state !== 'online') throw new Error(status.remoteError?.message || '远程设备不在线')
    if (status.compatibility === 'upgrade-required') throw new Error('远程 Agent 协议版本不兼容')
    const [group, name] = capability.split('.') as [
      'file' | 'agent' | 'shell',
      (
        | 'tree'
        | 'read'
        | 'write'
        | 'create'
        | 'rename'
        | 'delete'
        | 'session'
        | 'stream'
        | 'imageInput'
        | 'pty'
      ),
    ]
    const available = (status.capabilities[group] as Record<string, boolean>)[name] === true
    if (!available) throw new Error(`远程 Agent 未通过实时能力检查：${capability}`)
  }

  private async getLiveCapabilityProbe(
    serverId: string,
    lifetime: symbol,
  ): Promise<CapabilityProbeResult> {
    const cached = this.capabilityProbes.get(serverId)
    if (cached && cached.expiresAt > Date.now()) {
      return { response: cached.response }
    }
    const cachedFailure = this.capabilityProbeFailures.get(serverId)
    if (cachedFailure && cachedFailure.expiresAt > Date.now()) {
      return {
        response: cached?.response ?? null,
        ...(cachedFailure.error ? { error: cachedFailure.error } : {}),
      }
    }
    try {
      const received = (await this.requestRouter.request(
        serverId,
        createCclinkEnvelope('capability_probe_request'),
        ['capability_probe_response'],
        3_000,
      )) as CclinkCapabilityProbeResponseMessage
      if (this.probeLifetimes.get(serverId) !== lifetime) return { response: null }
      const response = boundedCapabilityProbeResponse(received)
      const capabilitySignals = collectCapabilitySignals(response)
      const incomplete =
        response.capability_probe_complete === false ||
        (response.payload_truncated === true && capabilitySignals.size === 0)
      if (incomplete) {
        const error = incompleteCapabilityProbeError(response, serverId)
        const result = { response: cached?.response ?? null, error }
        this.capabilityProbeFailures.set(serverId, {
          expiresAt: Date.now() + 2_000,
          ...result,
        })
        this.diagnosticLog.record('capability.probe', error)
        return result
      }
      const server = this.servers.get(serverId)
      if (server) {
        server.agentVersion =
          valueAsString(
            response.agentVersion ?? response.agent_version ?? response.sender?.version,
          ) ?? server.agentVersion
        server.protocolVersion =
          valueAsString(
            response.protocolVersion ??
              response.protocol_version ??
              response.sender?.protocol_version,
          ) ?? server.protocolVersion
        server.minProtocolVersion =
          valueAsString(
            response.minProtocolVersion ??
              response.min_protocol_version ??
              response.sender?.min_protocol_version,
          ) ?? server.minProtocolVersion
        server.capabilities = {
          ...response.capability_map,
          ...Object.fromEntries([...capabilitySignals].map((capability) => [capability, true])),
        }
        server.capabilityList = [...capabilitySignals]
      }
      const transientProbe =
        response.terminal_workspace_pty_reason === 'node_pty_probe_pending' ||
        response.runtime_probe?.refresh_state === 'pending' ||
        response.runtime_probe?.refresh_state === 'refreshing' ||
        response.runtime_probe?.stale === true ||
        (response.payload_truncated === true && collectCapabilitySignals(response).size === 0)
      const result = { response }
      this.capabilityProbes.set(serverId, {
        expiresAt: Date.now() + (transientProbe ? 2_000 : 15_000),
        ...result,
      })
      this.capabilityProbeFailures.delete(serverId)
      return result
    } catch (error) {
      if (this.probeLifetimes.get(serverId) !== lifetime) return { response: null }
      const normalized = capabilityProbeError(error, serverId)
      const result = { response: cached?.response ?? null, error: normalized }
      this.capabilityProbeFailures.set(serverId, {
        expiresAt: Date.now() + 5_000,
        ...result,
      })
      this.diagnosticLog.record('capability.probe', normalized)
      return result
    }
  }

  private async syncSessions(
    serverId: string,
    evidence?: SessionSyncEvidence,
  ): Promise<CclinkSessionSyncResponseMessage> {
    const requestId = randomUUID()
    const trackedAtStart = new Map(this.activeAgentRequests)
    this.pendingSessionSyncs.add(requestId)
    try {
      const response = (await this.requestRouter.request(
        serverId,
        createCclinkEnvelope('session_sync_request', { request_id: requestId }),
        ['session_sync_response'],
        15_000,
      )) as CclinkSessionSyncResponseMessage
      if (!Array.isArray(response.sessions)) throw new Error('远端会话同步结果无效')
      this.applySessionSync(serverId, response, trackedAtStart, evidence)
      return response
    } finally {
      this.pendingSessionSyncs.delete(requestId)
    }
  }

  /** Bind automatic replies to one owned turn, then recheck it after connection/capability awaits. */
  private permissionOwner(serverId: string, message: CclinkProtocolMessage, sessionId?: string) {
    const generation = this.approvalGeneration
    for (const [id, active] of this.activeAgentRequests) {
      if (sessionId !== undefined && id !== sessionId) continue
      if (message.request_id !== active.requestId && message.trace_id !== active.requestId) continue
      const current = () => {
        const session = this.sessions.get(id)
        return (
          !!this.authorizationHost &&
          generation === this.approvalGeneration &&
          !active.stopping &&
          this.activeAgentRequests.get(id) === active &&
          session?.serverId === serverId &&
          session.status === 'active'
        )
      }
      if (this.sessions.get(id)?.serverId === serverId) return { id, active, current }
    }
    return
  }

  private async handleProtocolMessage(
    serverId: string,
    message: CclinkProtocolMessage,
  ): Promise<void> {
    const incomingSessionId = (message as { session_id?: string }).session_id
    if (incomingSessionId && this.deletedSessionIds.has(incomingSessionId)) return
    // Establish ownership before accepting a submission, appending text or
    // settling a turn. A matching message id alone is never an owner.
    if (incomingSessionId) {
      const session = this.sessions.get(incomingSessionId)
      const source = message as unknown as { workspace_id?: string; workspace_path?: string }
      if (
        !session ||
        session.serverId !== serverId ||
        (source.workspace_id !== undefined && source.workspace_id !== session.workspaceId) ||
        (source.workspace_path !== undefined && source.workspace_path !== session.workspacePath)
      )
        return
      const active = this.activeAgentRequests.get(incomingSessionId)
      if (
        active &&
        ['stream_start', 'stream_chunk', 'agent_text', 'user_text'].includes(message.cc_type) &&
        (message.request_id || message.trace_id) &&
        message.request_id !== active.requestId &&
        message.trace_id !== active.requestId
      )
        return
    }
    const pending = incomingSessionId && this.submittingAgentSessions.get(incomingSessionId)
    if (
      pending &&
      pending.serverId === serverId &&
      (message.request_id === pending.requestId || message.trace_id === pending.requestId)
    )
      pending.accept()
    this.recordSessionProtocolEvent(serverId, message, 'inbound')
    if (this.shouldIgnoreStoppedAgentEvent(message)) return
    switch (message.cc_type) {
      case 'terminal_read_check': {
        if (!incomingSessionId) return
        const active = this.activeAgentRequests.get(incomingSessionId)
        const scope = active?.terminals
        const check = message as CclinkTerminalReadCheck
        const { ref, call_id } = check
        if (
          !active ||
          !scope ||
          scope.generation !== this.connectionGeneration ||
          check.workspace_id !== scope.ref.workspaceId ||
          check.workspace_path !== scope.ref.path ||
          active.requestId !== message.request_id ||
          typeof ref !== 'string' ||
          !/^t([1-9]|1[0-9]|20)$/.test(ref) ||
          typeof call_id !== 'string' ||
          !/^[a-f0-9-]{36}$/.test(call_id) ||
          scope.calls.has(call_id) ||
          scope.calls.size >= 64
        )
          return
        scope.calls.add(call_id)
        const key = scope.keys[Number(ref.slice(1)) - 1]
        const resolve = () => this.terminalMounts?.remote(key, incomingSessionId, scope.ref)
        const start = resolve()
        const mode = active.permissionMode
        const allowed =
          start && mode && this.authorizationHost?.authorizeClassifiedTool
            ? await this.authorizationHost.authorizeClassifiedTool({
                toolName: 'terminal_read_output',
                riskLevel: 'read',
                params: { ref, label: start.label },
                reason: '读取当前挂载的远程终端输出',
                context: {
                  permissionMode: mode,
                  conversationId: remoteAgentComposerKey(scope.ref, incomingSessionId),
                  agentRunId: active.requestId,
                  trustedWorkspace: { kind: 'remote', workspaceKey: workspaceRefKey(scope.ref)! },
                },
              })
            : null
        if (
          this.activeAgentRequests.get(incomingSessionId) !== active ||
          scope.generation !== this.connectionGeneration
        )
          return
        const latest = resolve()
        const decision = {
          ...createCclinkEnvelope('terminal_read_decision', { request_id: active.requestId }),
          session_id: incomingSessionId,
          ref,
          call_id,
          approved:
            !!latest && latest.terminal_id === start?.terminal_id && allowed?.behavior === 'allow',
          after_seq: latest?.after_seq ?? 0,
        }
        await this.requestRouter.send(serverId, decision).catch(() => undefined)
        return
      }
      case 'session_sync_response':
        if (message.request_id && this.pendingSessionSyncs.has(message.request_id)) return
        this.applySessionSync(serverId, message as CclinkSessionSyncResponseMessage)
        return
      case 'session_update': {
        const update = message as unknown as { session_id: string; name?: string }
        const current = this.sessions.get(update.session_id)
        if (current) {
          this.sessions.set(update.session_id, {
            ...current,
            name: resolveRemoteSessionTitle({
              currentTitle: current.name,
              incomingTitle: update.name,
              sessionId: update.session_id,
            }),
            updatedAt: nowSeconds(),
          })
          this.persistState()
          this.emitRealtime({ type: 'sessions', serverId, sessionId: update.session_id })
        }
        return
      }
      case 'stream_start': {
        const event = message as unknown as { session_id: string; msg_id: string }
        this.streams.set(JSON.stringify([serverId, event.session_id, event.msg_id]), {
          serverId,
          sessionId: event.session_id,
          messageId: event.msg_id,
          content: '',
        })
        this.setSessionStatus(event.session_id, 'active')
        this.emitRealtime({
          type: 'conversation',
          serverId,
          sessionId: event.session_id,
          phase: 'started',
        })
        return
      }
      case 'user_text': {
        const event = message as unknown as {
          session_id: string
          request_id?: string
          content: string
          images?: unknown
        }
        const images = normalizeCclinkRemoteImageUrls(event.images)
        const remoteMessage: CclinkRemoteMessage = {
          type: 'user',
          id: `remote-user-${event.request_id || randomUUID()}`,
          content:
            originalCapabilityPrompt(originalRemotePrompt(event.content || '')) ||
            (images.length > 0 ? `图片消息（${images.length} 张）` : ''),
          timestamp: nowSeconds(),
          ...(images.length > 0 ? { images } : {}),
        }
        this.appendMessage(event.session_id, remoteMessage)
        this.setSessionStatus(event.session_id, 'active')
        this.emitRealtime({
          type: 'conversation',
          serverId,
          sessionId: event.session_id,
          phase: 'started',
          message: remoteMessage,
        })
        return
      }
      case 'agent_status': {
        const event = message as unknown as {
          session_id: string
          status: string
          msg_id?: string
          code?: string
          message?: string
        }
        const active = !['idle', 'completed', 'failed', 'error', 'cancelled', 'stopped'].includes(
          event.status,
        )
        const terminalBelongsToTrackedRequest =
          active || this.terminalBelongsToTrackedRequest(event.session_id, message)
        if (active) this.setSessionStatus(event.session_id, 'active')
        else if (terminalBelongsToTrackedRequest) this.setSessionStatus(event.session_id, 'idle')
        const failed = event.status === 'failed' || event.status === 'error'
        const remoteMessage: CclinkRemoteMessage | undefined =
          failed && (event.message || event.code)
            ? {
                type: 'system',
                id: `remote-status-${event.msg_id || randomUUID()}`,
                content: event.message || event.code || '远程 Agent 执行失败',
                timestamp: nowSeconds(),
                remoteError: {
                  layer: 'remote-agent',
                  code: event.code || 'REMOTE_AGENT_FAILED',
                  message: event.message || '远程 Agent 执行失败',
                  retryable: true,
                  context: { serverId, sessionId: event.session_id },
                },
              }
            : undefined
        if (remoteMessage) this.appendMessage(event.session_id, remoteMessage)
        if (!active && terminalBelongsToTrackedRequest) {
          this.settleAgentRequest(event.session_id, message)
        }
        this.emitRealtime({
          type: 'conversation',
          serverId,
          sessionId: event.session_id,
          phase: active
            ? 'streaming'
            : terminalBelongsToTrackedRequest
              ? failed
                ? 'error'
                : 'completed'
              : 'message',
          ...(remoteMessage ? { message: remoteMessage } : {}),
        })
        return
      }
      case 'stream_chunk':
      case 'agent_text': {
        const event = message as unknown as {
          session_id: string
          msg_id: string
          delta?: string
          content?: string
        }
        const key = JSON.stringify([serverId, event.session_id, event.msg_id])
        const buffer = this.streams.get(key) ?? {
          serverId,
          sessionId: event.session_id,
          messageId: event.msg_id,
          content: '',
        }
        buffer.content += event.delta ?? event.content ?? ''
        this.streams.set(key, buffer)
        const remoteMessage: CclinkRemoteMessage = {
          type: 'agentText',
          id: `remote-agent-${event.msg_id}`,
          content: projectSuggestionText(buffer.content, message.cc_type === 'agent_text').text,
          timestamp: nowSeconds(),
        }
        this.appendMessage(event.session_id, remoteMessage)
        this.emitRealtime({
          type: 'conversation',
          serverId,
          sessionId: event.session_id,
          phase: 'streaming',
          message: remoteMessage,
        })
        return
      }
      case 'stream_end': {
        const event = message as unknown as {
          session_id: string
          msg_id: string
          final_text?: string
          exit_code?: number
          final_state?: string
          error?: string
          code?: string
        }
        if (event.code === 'QUESTION_ANSWER_TIMEOUT' && message.request_id) {
          for (const question of this.messages.get(event.session_id) ?? []) {
            if (question.type !== 'userQuestion' || question.requestId !== message.request_id)
              continue
            this.updateQuestionStatus(serverId, {
              session_id: event.session_id,
              request_id: message.request_id,
              tool_use_id: question.toolUseId,
              status: 'expired',
            })
          }
        }
        const key = JSON.stringify([serverId, event.session_id, event.msg_id])
        const terminalBelongsToTrackedRequest = this.terminalBelongsToTrackedRequest(
          event.session_id,
          message,
        )
        // Late terminal events can carry their own final text, but cannot consume
        // the current request's buffered answer or its pending suggestion.
        const buffer = terminalBelongsToTrackedRequest ? this.streams.get(key) : undefined
        if (buffer) this.streams.delete(key)
        const { text: finalText, suggestion } = projectSuggestionText(
          event.final_text ?? buffer?.content ?? '',
        )
        let remoteMessage: CclinkRemoteMessage | undefined
        const repeatedTerminalText = finalText
          ? this.hasRepeatedTerminalText(event.session_id, event.msg_id, finalText)
          : false
        if (finalText && !repeatedTerminalText) {
          remoteMessage = {
            type: 'agentText',
            id: `remote-agent-${event.msg_id}`,
            content: finalText,
            timestamp: nowSeconds(),
          }
          this.appendMessage(event.session_id, remoteMessage)
        } else if (event.error || event.code) {
          remoteMessage = {
            type: 'system',
            id: `remote-error-${event.msg_id}`,
            content: event.error || event.code || '远程 Agent 执行失败',
            timestamp: nowSeconds(),
          }
          this.appendMessage(event.session_id, remoteMessage)
        }
        if (terminalBelongsToTrackedRequest) {
          const active = this.activeAgentRequests.get(event.session_id)
          if (
            active?.suggestion &&
            (message.request_id === active.requestId || message.trace_id === active.requestId) &&
            !event.error &&
            !event.code &&
            (event.exit_code ?? 0) === 0 &&
            (!event.final_state ||
              ['final', 'success', 'final_success', 'completed'].includes(event.final_state))
          ) {
            const reason = publishSuggestion(active.suggestion, suggestion)
            console.info('[AgentSuggestion]', {
              stage: 'backend',
              provider: 'cclink-remote',
              source: 'inline',
              reason,
            })
          }
          this.setSessionStatus(event.session_id, 'idle')
          this.settleAgentRequest(event.session_id, message)
        }
        this.emitRealtime({
          type: 'conversation',
          serverId,
          sessionId: event.session_id,
          phase: terminalBelongsToTrackedRequest
            ? event.error || event.code
              ? 'error'
              : 'completed'
            : 'message',
          ...(remoteMessage ? { message: remoteMessage } : {}),
        })
        return
      }
      case 'agent_tool': {
        const event = message as CclinkAgentToolMessage
        const session = this.sessions.get(event.session_id)
        if (!session || session.serverId !== serverId || !event.tool_use_id) return
        const active = this.activeAgentRequests.get(event.session_id)
        if (
          active &&
          (event.request_id || event.trace_id) &&
          event.request_id !== active.requestId &&
          event.trace_id !== active.requestId
        )
          return
        const approvalKey = this.toolApprovalKey(serverId, event.session_id, event.tool_use_id)
        const messageId = `remote-tool-${event.tool_use_id || event.msg_id}`
        const previousMessage = (this.messages.get(event.session_id) ?? []).find(
          (item): item is Extract<CclinkRemoteMessage, { type: 'agentTool' }> =>
            item.id === messageId && item.type === 'agentTool',
        )
        if (
          previousMessage &&
          !previousMessage.tool.requiresApproval &&
          (event.state === 'pending' || event.state === 'executing') &&
          ((event.requires_approval === true &&
            previousMessage.tool.approvalResolved === true &&
            previousMessage.tool.requestId !== undefined &&
            previousMessage.tool.requestId === event.request_id) ||
            ['completed', 'failed', 'denied'].includes(previousMessage.tool.state))
        ) {
          // 只有明确处理过的审批才能去重；普通 executing 也会先于首次审批到达。
          // 迟到进度仍不能回退终态。
          return
        }
        const sameApprovalRequest =
          previousMessage !== undefined &&
          (event.request_id === undefined || event.request_id === previousMessage.tool.requestId)
        const preservesPendingApproval =
          sameApprovalRequest &&
          (event.state === 'pending' || event.state === 'executing') &&
          event.requires_approval !== false &&
          previousMessage?.tool.requiresApproval === true
        const approvalResolved =
          sameApprovalRequest &&
          (previousMessage.tool.approvalResolved === true ||
            (previousMessage.tool.requiresApproval === true && event.requires_approval === false))
        const remoteMessage: CclinkRemoteMessage = {
          type: 'agentTool',
          id: messageId,
          timestamp: nowSeconds(),
          tool: {
            id: event.tool_use_id,
            name: event.tool,
            state: event.state,
            input:
              event.input ?? (preservesPendingApproval ? previousMessage?.tool.input : undefined),
            output: event.output,
            error: event.error,
            requiresApproval: event.requires_approval === true || preservesPendingApproval,
            ...((event.requires_approval === true &&
              (this.activeAgentRequests.get(event.session_id)?.permissionMode ??
                this.authorizationHost?.getPermissionMode()) === 'full') ||
            (preservesPendingApproval && previousMessage.tool.managedApproval)
              ? { managedApproval: true }
              : {}),
            ...(approvalResolved ? { approvalResolved: true } : {}),
            approvalReason:
              event.approval_reason ??
              (preservesPendingApproval ? previousMessage.tool.approvalReason : undefined),
            expiresAt:
              event.expires_at ??
              (preservesPendingApproval ? previousMessage.tool.expiresAt : undefined),
            requestId: event.request_id ?? previousMessage?.tool.requestId,
            ...(preservesPendingApproval && previousMessage?.tool.policyReason
              ? { policyReason: previousMessage.tool.policyReason }
              : {}),
          },
        }
        this.appendMessage(event.session_id, remoteMessage)
        if (
          event.requires_approval === true &&
          (event.state === 'pending' || event.state === 'executing') &&
          event.request_id
        ) {
          let pending = this.liveToolApprovals.get(approvalKey)
          if (
            pending &&
            pending.event.request_id === event.request_id &&
            pending.runId === active?.requestId &&
            (pending.event.tool !== event.tool ||
              pending.event.trace_id !== event.trace_id ||
              !isDeepStrictEqual(pending.event.input, event.input))
          ) {
            // Never reuse a decision for a different operation under a recycled ID.
            this.cancelApprovalRetry(pending)
            this.liveToolApprovals.delete(approvalKey)
            this.setToolPolicyReason(pending, '远端请求内容已变化，未复用原授权')
            this.emitToolApproval(pending)
            return
          }
          if (
            !pending ||
            pending.event.request_id !== event.request_id ||
            pending.runId !== this.activeAgentRequests.get(event.session_id)?.requestId
          ) {
            this.cancelApprovalRetry(pending)
            pending = {
              serverId,
              event,
              workspaceId: session.workspaceId,
              workspacePath: session.workspacePath,
              runId: this.activeAgentRequests.get(event.session_id)?.requestId,
              generation: this.approvalGeneration,
              attempts: 0,
            }
            this.liveToolApprovals.set(approvalKey, pending)
          }
          await this.applyToolAuthorization(pending)
          return
        }
        if (!remoteMessage.tool.requiresApproval) {
          this.cancelApprovalRetry(this.liveToolApprovals.get(approvalKey))
          this.liveToolApprovals.delete(approvalKey)
        }
        const deciding = this.liveToolApprovals.get(approvalKey)
        if (preservesPendingApproval && deciding?.attempts && deciding.decision) {
          await deciding.decision
          this.emitToolApproval(deciding)
          return
        }
        this.emitRealtime({
          type: 'conversation',
          serverId,
          sessionId: event.session_id,
          phase: 'message',
          message: remoteMessage,
        })
        return
      }
      case 'user_question': {
        const event = message as unknown as {
          session_id: string
          request_id: string
          msg_id: string
          tool_use_id: string
          questions?: Array<{
            id?: string
            header?: string
            question?: string
            multiSelect?: boolean
            options?: Array<{ label?: string; description?: string }>
          }>
        }
        const questions = (event.questions ?? []).flatMap((question, index) => {
          if (!question || typeof question.question !== 'string') return []
          return [
            {
              id: question.id?.trim() || `question-${index + 1}`,
              header: question.header,
              question: question.question,
              multiSelect: question.multiSelect === true,
              options: question.options?.flatMap((option) =>
                option && typeof option.label === 'string'
                  ? [{ label: option.label, description: option.description }]
                  : [],
              ),
            },
          ]
        })
        const previous = (this.messages.get(event.session_id) ?? []).find(
          (item) => item.type === 'userQuestion' && item.toolUseId === event.tool_use_id,
        )
        // 同一问题重投不能擦掉已回答/过期事实或重置正在填写的卡片。
        if (previous?.type === 'userQuestion' && previous.requestId === event.request_id) return
        const remoteMessage: CclinkRemoteMessage = {
          type: 'userQuestion',
          id: `remote-question-${event.tool_use_id || event.msg_id}`,
          timestamp: nowSeconds(),
          requestId: event.request_id,
          ...(isBoundedIpcEventString(message.trace_id, 512) &&
          message.trace_id !== event.request_id
            ? { traceId: message.trace_id }
            : {}),
          toolUseId: event.tool_use_id,
          questions,
        }
        this.appendMessage(event.session_id, remoteMessage)
        this.emitRealtime({
          type: 'conversation',
          serverId,
          sessionId: event.session_id,
          phase: 'message',
          message: remoteMessage,
        })
        return
      }
      case 'question_status': {
        const event = message as CclinkQuestionStatusMessage
        if (
          !['expired', 'resolved', 'cancelled', 'ended'].includes(event.status) ||
          typeof event.request_id !== 'string' ||
          typeof event.tool_use_id !== 'string'
        )
          return
        this.updateQuestionStatus(serverId, event)
        return
      }
      case 'permission_request': {
        const event = message as unknown as {
          request_id: string
          path: string
          operation: string
        }
        const owner = this.permissionOwner(serverId, message, incomingSessionId)
        if (
          (owner?.active.permissionMode ?? this.authorizationHost?.getPermissionMode()) === 'full'
        ) {
          if (!event.request_id || !owner?.current() || owner.active.permissionMode !== 'full') {
            this.recordDiagnostic(
              'agent.approval',
              serverId,
              new Error('文件申请缺少可核验的本轮授权'),
            )
            return
          }
          const replies = (owner.active.fileReplies ??= new Map())
          const operation = JSON.stringify([event.operation, event.path])
          const requestId = event.request_id
          const answer = async () => {
            if (!owner.current()) return
            const previous = replies.get(requestId)
            if (previous?.operation === operation && (!previous.failed || previous.retried)) return
            this.cancelApprovalRetry(previous)
            const reply = { operation, failed: false, retried: previous?.operation === operation }
            replies.set(requestId, reply)
            const result = await this.respondPermission(
              { serverId, requestId, approved: true },
              () => owner.current() && replies.get(requestId) === reply,
            )
            if (!result.success && replies.get(requestId) === reply && owner.current()) {
              reply.failed = retryableApproval(result)
              if (reply.failed && !reply.retried)
                this.scheduleApprovalRetry(reply, serverId, owner.id, answer)
              this.recordDiagnostic(
                'agent.approval',
                serverId,
                new Error(result.error ?? '远端文件申请应答未确认'),
              )
              if (!reply.failed || reply.retried) {
                const notice: CclinkRemoteMessage = {
                  type: 'system',
                  id: 'remote-permission-' + event.request_id,
                  timestamp: nowSeconds(),
                  content: '远端文件申请应答未确认，请检查连接和远端执行状态。',
                }
                this.appendMessage(owner.id, notice)
                this.emitRealtime({
                  type: 'conversation',
                  serverId,
                  sessionId: owner.id,
                  phase: 'message',
                  message: notice,
                })
              }
            }
          }
          await answer()
          return
        }
        this.emitRealtime({
          type: 'permission',
          serverId,
          sessionId: owner?.id ?? incomingSessionId,
          permission: {
            requestId: event.request_id,
            path: event.path,
            operation: event.operation,
          },
        })
        return
      }
      case 'terminal_output': {
        const event = message as unknown as {
          session_id: string
          content: string
          request_id?: string
        }
        const remoteMessage: CclinkRemoteMessage = {
          type: 'system',
          id: `remote-terminal-${event.request_id || randomUUID()}`,
          content: event.content,
          timestamp: nowSeconds(),
        }
        this.appendMessage(event.session_id, remoteMessage)
        this.emitRealtime({
          type: 'conversation',
          serverId,
          sessionId: event.session_id,
          phase: 'message',
          message: remoteMessage,
        })
        return
      }
      case 'error': {
        const event = message as unknown as {
          session_id?: string
          message: string
          code?: string
          request_id?: string
          type?: string
        }
        // 审批回执由 requestRouter 交还 resolveToolApproval，错误只属于对应工具。
        // 每次控制请求都生成一个 ID，若追加为普通消息，重试就会让同一错误刷屏。
        if (event.type === 'tool_approval_failed' || event.type === 'cancel_generation_failed')
          return
        if (!event.session_id) return
        const remoteMessage: CclinkRemoteMessage = {
          type: 'system',
          id: `remote-error-${event.request_id || randomUUID()}`,
          content: event.message,
          timestamp: nowSeconds(),
          remoteError: {
            layer: 'remote-agent',
            code: event.code || 'REMOTE_AGENT_ERROR',
            message: event.message,
            retryable: true,
            context: { serverId, sessionId: event.session_id },
          },
        }
        this.appendMessage(event.session_id, remoteMessage)
        const terminalBelongsToTrackedRequest = this.terminalBelongsToTrackedRequest(
          event.session_id,
          message,
        )
        if (terminalBelongsToTrackedRequest) {
          this.setSessionStatus(event.session_id, 'idle')
          this.settleAgentRequest(event.session_id, message)
        }
        this.emitRealtime({
          type: 'conversation',
          serverId,
          sessionId: event.session_id,
          phase: terminalBelongsToTrackedRequest ? 'error' : 'message',
          message: remoteMessage,
        })
        return
      }
      default:
        return
    }
  }

  private shouldIgnoreStoppedAgentEvent(message: CclinkProtocolMessage): boolean {
    if (
      ![
        'stream_start',
        'stream_chunk',
        'stream_end',
        'agent_status',
        'agent_text',
        'agent_tool',
        'permission_request',
        'user_question',
        'user_text',
        'error',
      ].includes(message.cc_type)
    ) {
      return false
    }
    const payload = message as unknown as Record<string, unknown>
    const sessionId = typeof payload['session_id'] === 'string' ? payload['session_id'] : null
    if (!sessionId) return false
    const requestId = typeof payload['request_id'] === 'string' ? payload['request_id'] : null
    const traceId = typeof payload['trace_id'] === 'string' ? payload['trace_id'] : null
    const stopped = this.stoppedAgentRequestIds.get(sessionId) ?? []
    if ((requestId && stopped.includes(requestId)) || (traceId && stopped.includes(traceId))) {
      return true
    }
    return this.stoppedAgentSessionsWithoutRequest.has(sessionId)
  }

  private clearSessionStreams(serverId: string, sessionId: string): void {
    for (const [key, stream] of this.streams) {
      if (stream.sessionId === sessionId && stream.serverId === serverId) this.streams.delete(key)
    }
  }

  private settleAgentRequest(sessionId: string, message: CclinkProtocolMessage): void {
    const active = this.activeAgentRequests.get(sessionId)?.requestId
    if (!active) {
      this.clearToolApprovals(sessionId)
      return
    }
    const payload = message as unknown as Record<string, unknown>
    const requestId = typeof payload['request_id'] === 'string' ? payload['request_id'] : null
    const traceId = typeof payload['trace_id'] === 'string' ? payload['trace_id'] : null
    if ((!requestId && !traceId) || requestId === active || traceId === active) {
      this.activeAgentRequests.delete(sessionId)
      this.clearToolApprovals(sessionId)
    }
  }

  private terminalBelongsToTrackedRequest(
    sessionId: string,
    message: CclinkProtocolMessage,
  ): boolean {
    const active = this.activeAgentRequests.get(sessionId)?.requestId
    if (!active) return true
    const payload = message as unknown as Record<string, unknown>
    const requestId = typeof payload['request_id'] === 'string' ? payload['request_id'] : null
    const traceId = typeof payload['trace_id'] === 'string' ? payload['trace_id'] : null
    return (!requestId && !traceId) || requestId === active || traceId === active
  }

  private applySessionSync(
    serverId: string,
    response: CclinkSessionSyncResponseMessage,
    trackedAtStart?: Map<string, ActiveAgentRequest>,
    evidence: SessionSyncEvidence = new Map(),
  ): void {
    if (this.historyRecoveryError) {
      this.recordDiagnostic('session.restore', serverId, this.historyRecoveryError)
      return
    }
    if (!Array.isArray(response.sessions)) return
    for (const item of response.sessions) {
      if (this.deletedSessionIds.has(item.session_id)) continue
      if (item.project_mode && item.project_mode !== 'remote_workspace') continue
      if (!item.workspace_id) {
        this.diagnosticLog.record(
          'session.sync',
          remoteError(
            'remote-agent',
            REMOTE_ERROR_CODE.WORKSPACE_ID_MISSING,
            '远程会话同步结果缺少规范 workspace_id，已忽略该会话',
            false,
            { endpointId: serverId, sessionId: item.session_id },
          ),
        )
        continue
      }
      const updatedAt = normalizeTimestamp(
        item.last_active_at ?? item.updated_at ?? item.created_at,
      )
      const current = this.sessions.get(item.session_id)
      if (
        current &&
        (current.serverId !== serverId ||
          current.workspaceId !== item.workspace_id ||
          (current.workspacePath &&
            item.workspace_path &&
            current.workspacePath !== item.workspace_path))
      )
        continue
      // Without an authoritative creation time, keep the known one: re-deriving it from
      // activity on every sync would reorder and re-date the session.
      const createdAt = isValidTimestamp(item.created_at)
        ? normalizeTimestamp(item.created_at)
        : isValidTimestamp(current?.createdAt)
          ? current.createdAt
          : normalizeTimestamp(item.updated_at)
      const trackedRequest = this.activeAgentRequests.get(item.session_id)
      // A turn started/ended while this snapshot was in flight. Preserve the newer fact.
      const changedDuringSync =
        trackedAtStart && trackedAtStart.get(item.session_id) !== trackedRequest
      const activeTurn = changedDuringSync ? undefined : item.active_turn
      if (activeTurn?.request_id) {
        if (trackedRequest?.requestId !== activeTurn.request_id) {
          this.clearToolApprovals(item.session_id)
          this.activeAgentRequests.set(item.session_id, { requestId: activeTurn.request_id })
        }
        this.stoppedAgentSessionsWithoutRequest.delete(item.session_id)
      } else if (activeTurn === null && trackedRequest) {
        this.clearToolApprovals(item.session_id)
        this.activeAgentRequests.delete(item.session_id)
      }
      const session: CclinkRemoteSession = {
        id: item.session_id,
        name: resolveRemoteSessionTitle({
          currentTitle: current?.name,
          incomingTitle: item.name,
          sessionId: item.session_id,
        }),
        workspaceId: item.workspace_id,
        workspacePath: item.workspace_path ?? current?.workspacePath,
        serverId,
        status:
          current?.status === 'archived'
            ? 'archived'
            : activeTurn?.request_id
              ? 'active'
              : activeTurn === null
                ? 'idle'
                : (current?.status ?? 'idle'),
        createdAt,
        updatedAt,
        messageCount: item.message_count ?? this.messages.get(item.session_id)?.length ?? 0,
        contextUsage: item.context_usage ?? 0,
        ...(current?.dailyReport
          ? {
              dailyReport: true as const,
              reportEngine: { ...current.reportEngine, ...reportEngine(item) },
            }
          : {}),
      }
      this.sessions.set(session.id, session)
      if (activeTurn === null || activeTurn?.request_id) evidence.set(session, 'confirmed')
      else if (!changedDuringSync && item.active_turn === undefined)
        evidence.set(session, 'unsupported')
    }
    // A sync response is only a snapshot of sessions the current Agent still knows about.
    // Locally imported or offline-only history is retained until an explicit user deletion.
    this.persistState()
    this.emitRealtime({ type: 'sessions', serverId }, evidence)
  }

  private recordSessionProtocolEvent(
    serverId: string,
    message: CclinkProtocolMessage,
    direction: RemoteAgentSessionDiagnosticEvent['direction'],
  ): void {
    const payload = message as unknown as Record<string, unknown>
    const sessionId = diagnosticString(payload['session_id'])
    if (!sessionId) return
    const event: RemoteAgentSessionDiagnosticEvent = {
      timestamp: Date.now(),
      direction,
      type: message.cc_type,
      ...diagnosticField('requestId', payload['request_id']),
      ...diagnosticField('traceId', payload['trace_id']),
      ...diagnosticField('messageId', payload['msg_id']),
      ...diagnosticField('status', payload['status']),
      ...diagnosticField('code', payload['code']),
      ...diagnosticField('tool', payload['tool'] ?? payload['tool_name']),
      ...diagnosticField('toolState', payload['state']),
      ...diagnosticField('finalState', payload['final_state']),
      ...(typeof payload['exit_code'] === 'number' ? { exitCode: payload['exit_code'] } : {}),
      ...(payload['payload_truncated'] === true ? { payloadTruncated: true } : {}),
      ...(typeof payload['error'] === 'string'
        ? { error: sanitizeDiagnosticText(payload['error'], 500) }
        : typeof payload['message'] === 'string' && message.cc_type === 'error'
          ? { error: sanitizeDiagnosticText(payload['message'], 500) }
          : {}),
    }
    this.diagnosticLog.recordSession(serverId, sessionId, event)
  }

  private hasRepeatedTerminalText(
    sessionId: string,
    streamMessageId: string,
    content: string,
  ): boolean {
    const segmentPrefix = `remote-agent-${streamMessageId}-seg`
    const messages = this.messages.get(sessionId) ?? []
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]
      if (message.type !== 'agentText' || message.content !== content) continue
      const segment = message.id.slice(segmentPrefix.length)
      if (message.id.startsWith(segmentPrefix) && /^\d+$/u.test(segment)) return true
    }
    return false
  }

  private appendMessage(sessionId: string, message: CclinkRemoteMessage): void {
    const current = this.messages.get(sessionId) ?? []
    const next = [...current.filter((item) => item.id !== message.id), message].slice(-2_000)
    this.messages.set(sessionId, next)
    const session = this.sessions.get(sessionId)
    if (session) {
      const derivedTitle =
        message.type === 'user' &&
        !current.some((item) => item.type === 'user') &&
        isGenericRemoteSessionTitle(session.name)
          ? deriveRemoteSessionTitle(message.content)
          : null
      this.sessions.set(sessionId, {
        ...session,
        name: derivedTitle ?? session.name,
        updatedAt: message.timestamp,
        messageCount: next.length,
      })
    }
    this.persistState()
  }

  private setSessionStatus(sessionId: string, status: CclinkRemoteSession['status']): void {
    const session = this.sessions.get(sessionId)
    if (session) {
      this.sessions.set(sessionId, {
        ...session,
        status: session.status === 'archived' ? 'archived' : status,
        updatedAt: nowSeconds(),
      })
      this.persistState()
    }
  }

  private persistState(): void {
    void this.saveState()
  }

  private saveState(): Promise<void> {
    if (!this.runtimeStateStore || this.historyRecoveryError) return Promise.resolve()
    return this.runtimeStateStore.save({
      version: 1,
      sessions: [...this.sessions.values()],
      messages: Object.fromEntries(this.messages),
    })
  }

  private assertHistoryRecovered(endpointId?: string): void {
    if (!this.historyRecoveryError) return
    if (endpointId) this.recordDiagnostic('session.restore', endpointId, this.historyRecoveryError)
    throw this.historyRecoveryError
  }

  private projectSession(
    session: CclinkRemoteSession,
    evidence?: SessionSyncEvidence,
  ): CclinkRemoteSession {
    const status = evidence?.get(session)
    return {
      ...session,
      ...(status === 'confirmed' ? {} : { statusUnconfirmed: status ?? (true as const) }),
      permissionMode: this.activeAgentRequests.get(session.id)?.permissionMode,
    }
  }

  // The protocol keeps requiresApproval until an exact ACK. IPC exposes an
  // actionable card only for manual decisions, including during history reload.
  private projectMessage(sessionId: string, message: CclinkRemoteMessage): CclinkRemoteMessage {
    if (message.type !== 'agentTool' || !message.tool.requiresApproval) return message
    const mode =
      this.activeAgentRequests.get(sessionId)?.permissionMode ??
      this.authorizationHost?.getPermissionMode()
    if (mode !== 'full' && !message.tool.managedApproval) return message
    return { ...message, tool: { ...message.tool, requiresApproval: false } }
  }

  private emitRealtime(event: CclinkRealtimeEvent, evidence?: SessionSyncEvidence): void {
    if (event.type === 'conversation') {
      const session = event.sessionId && this.sessions.get(event.sessionId)
      if (!session || session.serverId !== event.serverId) return
      const ref = remoteSessionRef(session)
      if (!ref) return
      event = {
        ...event,
        ref,
        ...(event.message ? { message: this.projectMessage(session.id, event.message) } : {}),
      }
    }
    const enriched =
      event.type === 'sessions' && !event.sessions
        ? {
            ...event,
            sessions: [...this.sessions.values()]
              .filter((session) => session.serverId === event.serverId)
              .map((session) => this.projectSession(session, evidence))
              .sort((a, b) => b.updatedAt - a.updatedAt),
          }
        : event
    for (const listener of this.realtimeListeners) listener(enriched)
  }

  private emitImageUploadProgress(progress: CclinkImageUploadProgress): void {
    for (const listener of this.imageUploadListeners) listener(progress)
  }

  private assertSessionMatches(ref: RemoteWorkspaceRef, sessionId: string): CclinkRemoteSession {
    const session = this.sessions.get(sessionId)
    if (!session || !sessionMatchesRemoteWorkspace(session, ref)) {
      throw new Error('远程会话与当前工作空间不匹配')
    }
    return session
  }

  private updateToolApproval(
    sessionId: string,
    toolUseId: string,
    requestId: string,
    approved: boolean,
  ): void {
    const current = this.messages.get(sessionId) ?? []
    this.messages.set(
      sessionId,
      current.map((message) =>
        message.type === 'agentTool' &&
        message.tool.id === toolUseId &&
        message.tool.requestId === requestId &&
        message.tool.requiresApproval &&
        (message.tool.state === 'pending' || message.tool.state === 'executing')
          ? {
              ...message,
              tool: {
                ...message.tool,
                state: approved ? ('executing' as const) : ('denied' as const),
                requiresApproval: false,
                ...(approved ? { policyReason: undefined } : {}),
                approvalResolved: true,
              },
            }
          : message,
      ),
    )
    this.persistState()
  }

  private toolApprovalKey(serverId: string, sessionId: string, toolUseId: string): string {
    return `${serverId}\u0000${sessionId}\u0000${toolUseId}`
  }

  private isLiveToolApproval(pending: LiveToolApproval): boolean {
    const { event, serverId } = pending
    const session = this.sessions.get(event.session_id)
    return (
      this.liveToolApprovals.get(
        this.toolApprovalKey(serverId, event.session_id, event.tool_use_id),
      ) === pending &&
      pending.generation === this.approvalGeneration &&
      session?.serverId === serverId &&
      session.status !== 'archived' &&
      session.workspaceId === pending.workspaceId &&
      session.workspacePath === pending.workspacePath &&
      (!event.expires_at || normalizeTimestamp(event.expires_at) > nowSeconds())
    )
  }

  private canAutomaticallyDecide(pending: LiveToolApproval): boolean {
    const { event, runId } = pending
    return (
      this.isLiveToolApproval(pending) &&
      Boolean(runId) &&
      !this.activeAgentRequests.get(event.session_id)?.stopping &&
      this.activeAgentRequests.get(event.session_id)?.requestId === runId &&
      this.sessions.get(event.session_id)?.status === 'active' &&
      (event.request_id === runId || event.trace_id === runId)
    )
  }

  private planToolAuthorization(pending: LiveToolApproval): RemoteToolAuthorizationPlan {
    const { event } = pending
    const active = this.activeAgentRequests.get(event.session_id)
    if (!active?.permissionMode || pending.runId !== active.requestId)
      return { behavior: 'confirm', reason: '无法核验本轮权限，请求尚未处理' }
    try {
      return (
        this.authorizationHost?.planRemoteToolAuthorization({
          permissionMode: active.permissionMode,
          toolName: event.tool,
          params: event.input ?? {},
          workspacePath: pending.workspacePath,
          toolKind: event.tool_kind,
          requiresExplicitApproval: event.requires_explicit_approval,
          inputTruncated: event.payload_truncated,
          riskLevel: event.risk_level,
        }) ?? { behavior: 'confirm', reason: 'Studio 权限策略暂不可用，请求尚未处理' }
      )
    } catch (error) {
      this.recordDiagnostic('agent.authorization', pending.serverId, error)
      return { behavior: 'confirm', reason: 'Studio 权限判断失败，请求尚未处理' }
    }
  }

  private async applyToolAuthorization(pending: LiveToolApproval): Promise<void> {
    const { event, serverId } = pending
    if (!this.isLiveToolApproval(pending)) return
    const plan = this.planToolAuthorization(pending)
    if (pending.decision) {
      await pending.decision
      return
    }
    // Replay and the timer share one retry. Revalidate ownership and policy on both paths.
    this.cancelApprovalRetry(pending)
    const full = this.activeAgentRequests.get(event.session_id)?.permissionMode === 'full'
    if (!pending.attempts) this.setToolPolicyReason(pending, plan.reason)
    if (plan.behavior === 'confirm' || pending.attempts >= (full ? 2 : 1)) {
      this.emitToolApproval(pending)
      return
    }
    if (!this.canAutomaticallyDecide(pending)) {
      this.setToolPolicyReason(pending, '无法确认请求属于当前 Studio 运行，请求尚未处理')
      this.emitToolApproval(pending)
      return
    }
    pending.attempts++
    const result = await this.resolveToolApproval(
      {
        ref: {
          kind: 'remote',
          transport: 'cclink',
          endpointId: serverId,
          workspaceId: pending.workspaceId,
          path: pending.workspacePath,
        },
        sessionId: event.session_id,
        requestId: event.request_id!,
        toolUseId: event.tool_use_id,
        approved: plan.behavior === 'allow',
      },
      'policy',
    )
    if (result.success && full && this.isLiveToolApproval(pending)) {
      this.liveToolApprovals.delete(
        this.toolApprovalKey(serverId, event.session_id, event.tool_use_id),
      )
    }
    if (!result.success && this.isLiveToolApproval(pending)) {
      if (
        full &&
        pending.attempts === 1 &&
        this.canAutomaticallyDecide(pending) &&
        this.authorizationHost &&
        retryableApproval(result)
      ) {
        this.scheduleApprovalRetry(pending, serverId, event.session_id, () =>
          this.applyToolAuthorization(pending),
        )
      } else if (full) pending.attempts = 2
      this.setToolPolicyReason(pending, result.error ?? '自动审批未获远端确认，请重试本次操作')
    }
    this.emitToolApproval(pending)
  }

  private emitToolApproval(pending: LiveToolApproval): void {
    const { event, serverId } = pending
    const message = this.messages
      .get(event.session_id)
      ?.find((item) => item.type === 'agentTool' && item.tool.id === event.tool_use_id)
    if (message)
      this.emitRealtime({
        type: 'conversation',
        serverId,
        sessionId: event.session_id,
        phase: 'message',
        message,
      })
  }

  private setToolPolicyReason(pending: LiveToolApproval, reason?: string): void {
    const message = this.messages
      .get(pending.event.session_id)
      ?.find((item) => item.type === 'agentTool' && item.tool.id === pending.event.tool_use_id)
    if (
      message?.type !== 'agentTool' ||
      !message.tool.requiresApproval ||
      message.tool.requestId !== pending.event.request_id
    )
      return
    message.tool.policyReason = reason?.slice(0, 512)
    this.persistState()
  }

  private scheduleApprovalRetry(
    key: object,
    serverId: string,
    sessionId: string,
    retry: () => Promise<void>,
  ) {
    this.cancelApprovalRetry(key)
    const timer = setTimeout(() => {
      this.approvalRetries.delete(key)
      void retry().catch((error) => this.recordDiagnostic('agent.approval', serverId, error))
    }, 1000)
    timer.unref?.()
    this.approvalRetries.set(key, { serverId, sessionId, timer })
  }

  private cancelApprovalRetry(key?: object) {
    if (!key) return
    const entry = this.approvalRetries.get(key)
    if (entry) clearTimeout(entry.timer)
    this.approvalRetries.delete(key)
  }

  private clearApprovalRetries(serverId?: string, sessionId?: string) {
    for (const [key, entry] of this.approvalRetries) {
      if (
        (!serverId || entry.serverId === serverId) &&
        (!sessionId || entry.sessionId === sessionId)
      )
        this.cancelApprovalRetry(key)
    }
  }

  private clearToolApprovals(sessionId: string): void {
    this.clearApprovalRetries(undefined, sessionId)
    for (const [key, pending] of this.liveToolApprovals) {
      if (pending.event.session_id === sessionId) this.liveToolApprovals.delete(key)
    }
  }

  private updateQuestionStatus(
    serverId: string,
    event: Pick<
      CclinkQuestionStatusMessage,
      'session_id' | 'request_id' | 'tool_use_id' | 'status' | 'resolution' | 'reason_code'
    >,
  ): void {
    if (this.sessions.get(event.session_id)?.serverId !== serverId) return
    const question = (this.messages.get(event.session_id) ?? []).find(
      (message) =>
        message.type === 'userQuestion' &&
        message.toolUseId === event.tool_use_id &&
        message.requestId === event.request_id,
    )
    if (!question || question.type !== 'userQuestion') return
    // 迟到的超时/结束不能回退已接收的答案；结束通知不能抹掉可续接的超时事实。
    if (question.answered || question.status === 'resolved') return
    if (
      (question.status === 'cancelled' || question.status === 'ended') &&
      event.status !== 'resolved'
    )
      return
    if (
      question.status === 'expired' &&
      event.status === 'ended' &&
      event.reason_code !== 'QUESTION_ANSWER_NOT_PENDING' &&
      event.reason_code !== 'CONTROL_REQUEST_ENDED'
    )
      return
    const updated: CclinkRemoteMessage = {
      ...question,
      status: event.status,
      ...(event.status === 'resolved' ? { answered: true } : {}),
      ...(event.resolution === 'original_turn' || event.resolution === 'new_turn'
        ? { resolution: event.resolution }
        : {}),
    }
    this.messages.set(
      event.session_id,
      (this.messages.get(event.session_id) ?? []).map((message) =>
        message.id === updated.id ? updated : message,
      ),
    )
    this.persistState()
    this.emitRealtime({
      type: 'conversation',
      serverId,
      sessionId: event.session_id,
      phase: 'message',
      message: updated,
    })
  }

  private findPendingQuestion(
    sessionId: string,
    toolUseId: string,
    requestId: string,
  ): Extract<CclinkRemoteMessage, { type: 'userQuestion' }> {
    const question = (this.messages.get(sessionId) ?? []).find(
      (message): message is Extract<CclinkRemoteMessage, { type: 'userQuestion' }> =>
        message.type === 'userQuestion' && message.toolUseId === toolUseId,
    )
    if (
      !question ||
      question.requestId !== requestId ||
      question.answered ||
      question.status === 'resolved' ||
      question.status === 'cancelled' ||
      question.status === 'ended'
    ) {
      throw new Error('该问题已经结束或已回答，请在消息框中继续对话')
    }
    return question
  }

  private async refreshOnlineMetadata(): Promise<void> {
    await Promise.allSettled(
      [...this.servers.values()]
        .filter((server) => server.status === 'online')
        .map(async (server) => {
          const response = (await this.requestRouter.request(
            server.id,
            createCclinkEnvelope('server_meta_request'),
            ['server_meta'],
            8_000,
          )) as CclinkServerMetaMessage
          server.hostname = response.hostname || server.hostname
          server.name = server.name || response.hostname
          server.os = response.os || server.os
          server.agentVersion = response.agent_version || 'unknown'
          server.protocolVersion =
            response.protocol_version == null ? undefined : String(response.protocol_version)
          server.minProtocolVersion =
            response.min_protocol_version == null
              ? undefined
              : String(response.min_protocol_version)
          server.capabilities = response.capabilities
          server.capabilityList = response.capability_list
          // server_meta only contains path suggestions. It must not mint a second workspace
          // identity; canonical opaque IDs come from workspace_list/file_tree responses.
          if (supports(server, 'workspace_list')) await this.refreshWorkspaceList(server)
        }),
    )
  }

  private async refreshWorkspaceList(server: CclinkServer): Promise<void> {
    const response = (await this.requestRouter.request(
      server.id,
      {
        ...createCclinkEnvelope('workspace_list_request'),
        cursor: '0',
        limit: 100,
      } as import('../../shared/cclink').CclinkProtocolMessage,
      ['workspace_list_response'],
      10_000,
    )) as CclinkWorkspaceListResponseMessage
    server.workspaces = response.workspaces
      .filter((item) => item.exists !== false && item.id.trim() && item.path.trim())
      .map((item) => ({ ...item, serverId: server.id }))
  }

  private async requestFileTree(
    serverId: string,
    path: string,
    depth: number,
    requestId?: string,
  ): Promise<RemoteFileTreeResult> {
    try {
      const response = (await this.requestRouter.request(
        serverId,
        {
          ...createCclinkEnvelope('file_tree_request'),
          ...(requestId ? { request_id: requestId, trace_id: requestId } : {}),
          path,
          depth: Math.min(Math.max(depth, 0), 3),
          file_scope: 'server',
          cursor: 0,
          limit: this.treeLimit,
        } as import('../../shared/cclink').CclinkProtocolMessage,
        ['file_tree_response'],
      )) as CclinkFileTreeResponseMessage
      if (response.error)
        return failure('file-provider', REMOTE_ERROR_CODE.FILE_FAILED, response.error, true)
      const tree = response.tree ?? treeFromPage(response)
      return tree
        ? {
            success: true,
            tree,
            ...(response.workspace_id?.trim() ? { workspaceId: response.workspace_id.trim() } : {}),
          }
        : failure('file-provider', REMOTE_ERROR_CODE.FILE_FAILED, '远程 Agent 未返回目录数据', true)
    } catch (error) {
      return requestFailure(error)
    }
  }

  canActivateWorkspace(ref: RemoteWorkspaceRef): boolean {
    return this.validateWorkspace(ref, ref.path) === null
  }

  private validateWorkspace(ref: RemoteWorkspaceRef, path: string): RemoteFileTreeResult | null {
    if (ref.transport !== 'cclink')
      return failure('workspace', 'REMOTE_TRANSPORT_INVALID', '不支持的远程 transport', false)
    const server = this.servers.get(ref.endpointId)
    if (!server || server.status !== 'online' || this.status.state !== 'online')
      return failure('remote-agent', 'REMOTE_SERVER_OFFLINE', '远程设备不在线', true)
    const registeredWorkspace = server.workspaces.some(
      (workspace) => workspace.id === ref.workspaceId && workspace.path === ref.path,
    )
    if (!registeredWorkspace)
      return failure(
        'workspace',
        REMOTE_ERROR_CODE.WORKSPACE_NOT_FOUND,
        '远程工作空间尚未由当前设备列表或打开流程确认',
        false,
      )
    if (!isWithin(ref.path, path))
      return failure(
        'workspace',
        'REMOTE_PATH_OUTSIDE_WORKSPACE',
        '远程路径超出当前工作空间',
        false,
      )
    return null
  }

  private updateStatus(status: CclinkRealtimeStatus): void {
    if (this.status.state === 'online' && status.state !== 'online') {
      this.clearProbes()
      this.pairingRequest = null
      this.pairingGeneration++
      this.serverListGeneration++
      this.approvalGeneration += 1
      this.clearApprovalRetries()
      this.liveToolApprovals.clear()
    }
    this.status = status
    console.log(
      `[CCLink Studio] CCLink realtime state=${status.state}${status.error ? ' error=present' : ''}`,
    )
    for (const listener of this.statusListeners) listener({ ...status })
  }
}

function thrownMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message.trim()) return message
  }
  return fallback
}

function treeFromPage(response: CclinkFileTreeResponseMessage): CclinkTreeNode | null {
  if (!response.path || !Array.isArray(response.items)) return null
  const pathApi = remotePathApi(response.path)
  return {
    id: response.path,
    name: pathApi.basename(response.path) || response.path,
    type: 'directory',
    path: response.path,
    modifiedByAgent: false,
    children: response.items.map((item) => {
      const path = pathApi.join(response.path!, item.name)
      return {
        id: path,
        name: item.name,
        type: item.type,
        path,
        modifiedByAgent: false,
        ...(typeof item.size === 'number' && { size: item.size }),
        ...(typeof (item.lastModified ?? item.last_modified) === 'number' && {
          lastModified: item.lastModified ?? item.last_modified,
        }),
        children: item.type === 'directory' && item.has_children === false ? [] : undefined,
      }
    }),
  }
}

function requestFailure(error: unknown): RemoteFileTreeResult & RemoteFileReadResult {
  if (error instanceof CclinkRequestError)
    return {
      success: false,
      unavailable: true,
      error: error.message,
      remoteError: error.remoteError,
    }
  return failure(
    'transport',
    REMOTE_ERROR_CODE.TRANSPORT_UNAVAILABLE,
    error instanceof Error ? error.message : '远程请求失败',
    true,
  )
}

function capabilityProbeError(error: unknown, endpointId: string): RemoteError {
  const source =
    error instanceof CclinkRequestError
      ? error.remoteError
      : remoteError(
          'remote-agent',
          'REMOTE_CAPABILITY_PROBE_FAILED',
          error instanceof Error ? error.message : '远程 Agent 能力探测失败',
          true,
        )
  return {
    ...source,
    context: { ...source.context, endpointId, operation: 'capability.probe' },
  }
}

function incompleteCapabilityProbeError(
  response: CclinkCapabilityProbeResponseMessage,
  endpointId: string,
): RemoteError {
  return remoteError(
    'remote-agent',
    REMOTE_ERROR_CODE.CAPABILITY_PROBE_INCOMPLETE,
    '能力探测响应不完整，Studio 已保留上一次有效能力状态并将自动重试',
    true,
    {
      endpointId,
      operation: 'capability.probe',
      capabilityProbeComplete: response.capability_probe_complete === true,
      payloadTruncated: response.payload_truncated === true,
      truncationReason: response.payload_truncation_reason ?? 'unknown',
    },
  )
}

function boundedCapabilityProbeResponse(
  response: CclinkCapabilityProbeResponseMessage,
): CclinkCapabilityProbeResponseMessage {
  const runtimeProbe = response.runtime_probe
  if (!runtimeProbe || typeof runtimeProbe !== 'object') return response
  return {
    ...response,
    runtime_probe: {
      ...(typeof runtimeProbe.version === 'number' ? { version: runtimeProbe.version } : {}),
      ...(typeof runtimeProbe.refresh_state === 'string'
        ? { refresh_state: runtimeProbe.refresh_state }
        : {}),
      ...(runtimeProbe.checked_at === null ||
      typeof runtimeProbe.checked_at === 'string' ||
      typeof runtimeProbe.checked_at === 'number'
        ? { checked_at: runtimeProbe.checked_at }
        : {}),
      ...(typeof runtimeProbe.stale === 'boolean' ? { stale: runtimeProbe.stale } : {}),
      ...(typeof runtimeProbe.count === 'number' ? { count: runtimeProbe.count } : {}),
    },
  }
}

function failure(
  layer: RemoteError['layer'],
  code: string,
  message: string,
  retryable: boolean,
): RemoteFileTreeResult & RemoteFileReadResult {
  return {
    success: false,
    unavailable: layer === 'transport' || layer === 'remote-agent',
    error: message,
    remoteError: remoteError(layer, code, message, retryable),
  }
}
function remoteError(
  layer: RemoteError['layer'],
  code: string,
  message: string,
  retryable: boolean,
  context?: RemoteError['context'],
): RemoteError {
  return { layer, code, message, retryable, ...(context ? { context } : {}) }
}
function remotePathApi(path: string): typeof posix | typeof win32 {
  return /^[A-Za-z]:[\\/]/u.test(path) || (path.includes('\\') && !path.includes('/'))
    ? win32
    : posix
}
function normalizePositiveLine(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}
function isWithin(root: string, path: string): boolean {
  const api = remotePathApi(root)
  const relative = api.relative(api.normalize(root), api.normalize(path))
  return relative === '' || (!relative.startsWith('..') && !api.isAbsolute(relative))
}
function supports(server: CclinkServer | undefined, capability: string): boolean {
  return Boolean(
    server &&
    (server.capabilities?.[capability] === true || server.capabilityList?.includes(capability)),
  )
}
function collectCapabilitySignals(
  response: CclinkCapabilityProbeResponseMessage | null | undefined,
): Set<string> {
  const signals = new Set<string>()
  if (!response) return signals
  for (const [capability, enabled] of Object.entries(response.capability_map ?? {})) {
    if (enabled === true) signals.add(capability)
  }
  for (const capability of response.capability_list ?? []) {
    if (typeof capability === 'string' && capability.trim()) signals.add(capability.trim())
  }
  for (const capability of response.sender?.capabilities ?? []) {
    if (typeof capability === 'string' && capability.trim()) signals.add(capability.trim())
  }
  for (const [group, capabilities] of Object.entries(response.capabilities ?? {})) {
    for (const [capability, enabled] of Object.entries(capabilities ?? {})) {
      if (enabled !== true) continue
      signals.add(`${group}.${capability}`)
      const legacyCapability = GROUPED_CAPABILITY_ALIASES[`${group}.${capability}`]
      if (legacyCapability) signals.add(legacyCapability)
    }
  }
  return signals
}
const GROUPED_CAPABILITY_ALIASES: Readonly<Record<string, string>> = {
  'file.tree': 'file_tree',
  'file.read': 'file_read',
  'file.write': 'file_write',
  'file.create': 'file_create',
  'file.rename': 'file_rename',
  'file.delete': 'file_delete',
  'shell.terminal_workspace_pty': 'terminal_workspace_pty',
  'agent.stream_json_input': 'stream_json_input',
  'agent.runtime_select': 'runtime_select',
  'session.streaming': 'session_streaming',
}
function valueAsString(value: string | number | undefined): string | undefined {
  return value == null ? undefined : String(value)
}
type SessionDiagnosticStringField =
  | 'requestId'
  | 'traceId'
  | 'messageId'
  | 'status'
  | 'code'
  | 'tool'
  | 'toolState'
  | 'finalState'
function diagnosticString(value: unknown): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  const normalized = String(value).trim()
  return normalized ? sanitizeDiagnosticText(normalized, 500) : undefined
}
function diagnosticField(
  key: SessionDiagnosticStringField,
  value: unknown,
): Partial<Pick<RemoteAgentSessionDiagnosticEvent, SessionDiagnosticStringField>> {
  const normalized = diagnosticString(value)
  return normalized
    ? ({ [key]: normalized } as { [K in SessionDiagnosticStringField]?: string })
    : {}
}
function protocolCompatibility(
  remoteVersion: string | undefined,
  remoteMinimum: string | undefined,
): RemoteStatus['compatibility'] {
  const version = Number(remoteVersion)
  const minimum = Number(remoteMinimum)
  if (Number.isFinite(minimum) && minimum > CCLINK_PROTOCOL_VERSION) return 'upgrade-required'
  if (Number.isFinite(version) && version < CCLINK_MIN_PROTOCOL_VERSION) return 'upgrade-required'
  return Number.isFinite(version) ? 'compatible' : 'unknown'
}
function text(value: unknown): string {
  return value == null ? '' : String(value).trim()
}
function timestamp(value: unknown): number {
  if (typeof value === 'number') return value < 10_000_000_000 ? value * 1000 : value
  const time = value ? new Date(String(value)).getTime() : 0
  return Number.isFinite(time) ? time : 0
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1_000)
}

function isValidTimestamp(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function normalizeTimestamp(value: number | undefined): number {
  if (!value || !Number.isFinite(value)) return nowSeconds()
  return value > 10_000_000_000 ? Math.floor(value / 1_000) : Math.floor(value)
}

function assertSessionBinding(
  response: CclinkSessionResponseMessage,
  ref: RemoteWorkspaceRef,
  sessionId: string,
): void {
  if (response.status === 'error' || response.ok === false) {
    throw new Error(response.message || response.error || 'Agent 创建远程会话失败')
  }
  const mismatches = [
    response.session_id !== sessionId ? `session_id=${JSON.stringify(response.session_id)}` : null,
    response.agent_id !== ref.endpointId ? `agent_id=${JSON.stringify(response.agent_id)}` : null,
    response.workspace_id !== ref.workspaceId
      ? `workspace_id=${JSON.stringify(response.workspace_id)}`
      : null,
    response.workspace_path !== ref.path
      ? `workspace_path=${JSON.stringify(response.workspace_path)}`
      : null,
    response.workspace_restricted !== true
      ? `workspace_restricted=${JSON.stringify(response.workspace_restricted)}`
      : null,
    response.project_mode !== 'remote_workspace'
      ? `project_mode=${JSON.stringify(response.project_mode)}`
      : null,
  ].filter((value): value is string => Boolean(value))
  if (mismatches.length > 0) {
    throw new Error(`Agent 未确认当前远程项目绑定，已中止创建会话：${mismatches.join('；')}`)
  }
}

function relativeRemotePath(root: string, target: string): string {
  const api = remotePathApi(root)
  const relative = api.relative(api.normalize(root), api.normalize(target))
  if (!relative || relative.startsWith('..') || api.isAbsolute(relative)) {
    throw new Error('远程文件路径必须位于当前工作空间内，且不能指向工作空间根目录')
  }
  return relative.split(api.sep).join('/')
}

function mutationFailure(message: string, unavailable = false): RemoteFileMutationResult {
  return {
    success: false,
    unavailable,
    error: message,
    remoteError: {
      layer: 'file-provider',
      code: unavailable ? 'REMOTE_FILE_CAPABILITY_UNAVAILABLE' : 'REMOTE_FILE_MUTATION_FAILED',
      message,
      retryable: unavailable,
    },
  }
}

function sha256(value: Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

function stableTransferId(operationId: string): string {
  const bytes = createHash('sha256')
    .update(`chatcc-file-transfer-v1:${operationId}`)
    .digest()
    .subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function mutationFingerprint(input: {
  actualSender: string
  agentId: string
  sessionId: string
  workspaceId: string
  operation: 'write' | 'create_file'
  operationId: string
  operationCreatedAt: number
  operationExpiresAt: number
  path: string
  totalBytes: number
  contentSha256: string
  expectedSha256?: string
}): string {
  const value = {
    authorization: {
      actual_sender: input.actualSender,
      agent_id: input.agentId,
      session_id: input.sessionId,
      workspace_id: input.workspaceId,
    },
    content_sha256: input.contentSha256,
    encoding: 'utf8',
    ...(input.expectedSha256 ? { expected_sha256: input.expectedSha256 } : {}),
    fingerprint_v: 1,
    ...(input.operation === 'create_file' ? { kind: 'file' as const } : {}),
    operation: input.operation,
    operation_created_at: input.operationCreatedAt,
    operation_expires_at: input.operationExpiresAt,
    operation_id: input.operationId,
    overwrite: false,
    path: input.path,
    recursive: false,
    total_bytes: input.totalBytes,
  }
  return createHash('sha256').update(jcsCanonicalize(value), 'utf8').digest('hex')
}

function jcsCanonicalize(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value)
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('JCS 不允许非有限数字')
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map(jcsCanonicalize).join(',')}]`
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${jcsCanonicalize(record[key])}`)
      .join(',')}}`
  }
  throw new Error('JCS 不允许 undefined、function 或 symbol')
}

function indexesFromRanges(
  ranges: Array<[number, number]> | undefined,
  chunkCount: number,
): number[] {
  const source = ranges ?? [[0, chunkCount - 1]]
  const indexes: number[] = []
  for (const [start, end] of source) {
    for (let index = start; index <= end; index += 1) {
      if (index >= 0 && index < chunkCount) indexes.push(index)
    }
  }
  return [...new Set(indexes)]
}

function imageTotalBytes(images: TransientImageAttachment[]): number {
  return images.reduce((sum, image) => sum + image.size, 0)
}

function transferResult(
  response: CclinkFileTransferResponseMessage,
): RemoteFileMutationResult | null {
  if (response.status !== 'ok' || response.state !== 'committed' || !response.result) return null
  return {
    success: true,
    operationId: response.operation_id,
    replayed: response.replayed,
    diskState: response.disk_state,
    path: response.result.path,
    sha256: response.result.sha256,
  }
}

function transferFailure(response: CclinkFileTransferResponseMessage): RemoteFileMutationResult {
  return {
    success: false,
    operationId: response.operation_id,
    replayed: response.replayed,
    diskState: response.disk_state,
    error: response.message || response.code || '远程文件分块修改失败',
    remoteError: {
      layer: 'file-provider',
      code: response.code || 'REMOTE_FILE_MUTATION_FAILED',
      message: response.message || '远程文件分块修改失败',
      retryable: response.retryable === true,
    },
  }
}

function reportEngine(source: unknown) {
  const row = source as Record<string, unknown>
  const safe = (v: unknown) =>
    typeof v === 'string' && /^[a-z0-9_.:/-]{1,128}$/i.test(v) ? v : undefined
  const harness = safe(row.runtime),
    model = safe(row.model ?? row.claude_model)
  return { ...(harness ? { harness } : {}), ...(model ? { model } : {}) }
}
