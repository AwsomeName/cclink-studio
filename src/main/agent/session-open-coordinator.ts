import type { PermissionEvent, PermissionManager } from '../mcp/permission'
import { DelegationRefusal } from '../session-delegation/delegation'
import type { TurnSource } from './turn-source'
import type { SessionListResponse, SessionViewResponse } from '../../shared/ipc/agent-session-view'
import {
  DelegationWake,
  type Initiator,
  type RemoteWaitingNotification,
  type WakeNotificationReason,
} from '../session-delegation/wake'
import { WaitGraph, type WaitLease, type WaitNode } from '../session-delegation/wait-graph'
import { DelegationRecords } from '../session-delegation/records'
import { randomUUID } from 'node:crypto'
import { ordinaryAgentChat } from '../../shared/agent-handoff'
import {
  MAX_AGENT_OPEN_SESSION_PROMPT_CHARS,
  MAX_AGENT_OPEN_SESSION_TITLE_CHARS,
  toLocalRuntimeBinding,
} from '../../shared/ipc/agent-session-open'
import type { AgentBridge } from './agent-bridge'
import type { AgentRuntimeStateStore } from './agent-runtime-state-store'
import type { SessionWorktreeRegistry } from '../session-delegation/session-worktrees'
import type { AgentSendMessageContext } from './message-context'
import type { LocalWorkspaceRef } from '../../shared/workspace-ref'
import type { BrowserWindow } from 'electron'
import { agentIpcEvents } from '../../shared/ipc/agent'
import type {
  AgentOpenSessionRequest,
  AgentOpenSessionResult,
} from '../../shared/ipc/agent-session-open'

const DEFAULT_TIMEOUT_MS = 15_000

interface PendingOpenSession {
  resolve: (result: AgentOpenSessionResult) => void
  timeout: ReturnType<typeof setTimeout>
}

export interface SessionOpenCoordinatorOptions {
  worktrees?: SessionWorktreeRegistry
  getWindow: () => BrowserWindow | null
  bridge?: () => AgentBridge | null
  state?: () => AgentRuntimeStateStore | null
  issueAccess?: (
    id: string,
    ref: LocalWorkspaceRef,
  ) => Promise<AgentSendMessageContext['machineAccess']>
  enabled?: (origin: 'local' | 'codexhost') => boolean
  notifyRemoteWaiting?: RemoteWaitingNotification
  notify?: (parent: Initiator, count: number, reason: WakeNotificationReason) => void
  indexed?: (root: string, ids: readonly string[]) => Promise<Set<string>>
  recordsFile?: string
  timeoutMs?: number
}

// The runtime reports both new human turns and accepted in-turn supplements
// through wake.takeover. Forward that same event to active local waits only.
class SessionWake extends DelegationWake {
  constructor(
    coordinator: SessionOpenCoordinator,
    options: SessionOpenCoordinatorOptions,
    private readonly cancelWaits: (id: string) => void,
  ) {
    super(
      coordinator,
      () => options.state?.() ?? null,
      (origin) => options.enabled?.(origin) ?? true,
      (parent, count, reason) => options.notify?.(parent, count, reason),
      options.notifyRemoteWaiting,
    )
  }
  override takeover(id: string, origin: 'local' | 'codexhost' = 'local') {
    if (origin === 'local') this.cancelWaits(id)
    super.takeover(id, origin)
  }
}

export interface LocalWaitLease extends WaitLease {
  signal: AbortSignal
  takeoverSignal: (id: string) => AbortSignal
  bind: (node: WaitNode) => void
}

/**
 * Single main-process coordinator that routes "open a new Studio session"
 * requests (from both local MCP tools and CodexHost remote turn actions)
 * to the renderer's unified session opener and awaits acknowledgement.
 */
export class SessionOpenCoordinator {
  private readonly pending = new Map<string, PendingOpenSession>()
  private readonly timeoutMs: number

  readonly wake: DelegationWake
  readonly records: DelegationRecords
  readonly worktrees?: SessionWorktreeRegistry
  constructor(private readonly options: SessionOpenCoordinatorOptions) {
    this.worktrees = options.worktrees
    this.records = new DelegationRecords(
      options.recordsFile,
      (parent, runId) => options.state?.()?.getRun(parent, runId)?.status === 'succeeded',
    )
    this.wake = new SessionWake(this, options, (id) => {
      for (const listener of this.takeovers.keys()) listener(id)
      this.runChanged()
    })
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  private permissions?: Pick<PermissionManager, 'subscribePending' | 'pendingFor'>
  private offPermissions?: () => void
  connectPermissions(manager: Pick<PermissionManager, 'subscribePending' | 'pendingFor'>) {
    this.offPermissions?.()
    this.offPermissions = undefined
    this.permissions = manager
    this.listenForPermissions()
  }
  private listenForPermissions() {
    if (this.offPermissions || !this.permissions) return
    this.offPermissions = this.permissions.subscribePending((event) => {
      this.wake.permission(event)
      this.runChanged(event)
    })
  }
  pendingFor(conversationId: string, runId: string) {
    return this.permissions?.pendingFor(conversationId, runId) ?? []
  }

  readonly waits = new WaitGraph()
  private readonly takeovers = new Map<
    (id: string) => void,
    { from: WaitNode; nodes: Map<string, WaitNode> }
  >()
  waitEdges() {
    const edges: [string, string][] = []
    for (const { nodes, from } of this.takeovers.values())
      for (const node of nodes.values())
        if (this.waits.waitsFor(from, node)) edges.push([from.id, node.id])
    return edges
  }
  reserveWait(from: WaitNode, targets: WaitNode[], signal: AbortSignal): LocalWaitLease {
    signal.throwIfAborted()
    const leases = [this.waits.reserve(from, targets)]
    const nodes = new Map(targets.map((node) => [node.id, node]))
    const cancelled = new AbortController()
    const takeovers = new Map<string, AbortController>()
    const takeover = (id: string) => {
      let controller = takeovers.get(id)
      if (!controller) {
        controller = new AbortController()
        takeovers.set(id, controller)
      }
      return controller
    }
    const settle = (id: string) => {
      nodes.delete(id)
      for (const lease of leases) lease.settle(id)
    }
    const release = () => {
      signal.removeEventListener('abort', release)
      this.listeners.delete(onChange)
      this.takeovers.delete(onTakeover)
      for (const lease of leases) lease.release()
      cancelled.abort()
    }
    const onTakeover = (id: string) => {
      if (from.id === id) release()
      else if (nodes.has(id)) {
        takeover(id).abort()
        settle(id)
      }
    }
    const onChange = () => {
      const state = this.options.state?.()
      const caller = state?.getActiveRun(from.id)
      if (!state || caller?.runId !== from.turn || caller.status !== 'running') {
        if (caller?.runId !== from.turn) this.waits.turnEnded(from)
        release()
        return
      }
      for (const node of nodes.values()) {
        // A prepared turn may not exist yet. Only a known terminal run can
        // retire all leases for this exact node.
        const run = state.getRun(node.id, node.turn)
        if (run && run.status !== 'running' && run.status !== 'cancelling')
          this.waits.turnEnded(node)
      }
    }
    this.listeners.add(onChange)
    this.takeovers.set(onTakeover, { from, nodes })
    signal.addEventListener('abort', release, { once: true })
    return {
      signal: cancelled.signal,
      takeoverSignal: (id) => takeover(id).signal,
      bind: (node) => {
        cancelled.signal.throwIfAborted()
        leases.push(this.waits.reserve(from, [node]))
        nodes.set(node.id, node)
      },
      settle,
      release,
    }
  }

  private localLifetime = new AbortController()
  get localSignal() {
    this.listenForPermissions()
    return this.localLifetime.signal
  }
  disableLocal() {
    this.localLifetime.abort()
    this.localLifetime = new AbortController()
    this.offPermissions?.()
    this.offPermissions = undefined
    this.wake.disable('local')
  }

  reserveReplay(
    id: string,
    turn: string,
    path: string,
    source: Exclude<TurnSource, { kind: 'user' | 'automation' }>,
  ) {
    if (source.kind === 'ui-background') throw Error('请从原任务显式重试后台派发')
    if (source.kind === 'wake') {
      this.wake.guard.waking(id, turn)
      return { confirm: () => {}, release: () => this.wake.guard.ended(id, turn) }
    }
    // The original advance/creation is already charged. A replacement run
    // still needs its own slot and the original initiator edge.
    return this.wake.guard.reserveFor(
      { id: source.from, runId: turn, path },
      { target: id, turn },
      true,
    )
  }

  async requestOpenSession(
    input: Omit<AgentOpenSessionRequest, 'requestId' | 'worktree'>,
    delegation?: {
      // Main-only reservation. Never accept an id from the IPC payload.
      requestId?: ReturnType<typeof randomUUID>
      withBinding?: (
        requestId: string,
        open: () => Promise<AgentOpenSessionResult>,
      ) => Promise<AgentOpenSessionResult>
      runId: string
      prepare: (id: string, turn: string) => Promise<void>
      check: () => void
    },
  ): Promise<AgentOpenSessionResult> {
    // A standalone window coordinator can open drafts without a runtime store.
    // Production always supplies state and validates the caller even for drafts.
    if (input.workspaceKind !== 'local' || (!input.send && !this.options.state))
      return this.open(input)
    const signal = this.localSignal
    const initial = this.options.state?.()?.getActiveRun(input.sourceConversationId)
    if (
      !initial ||
      initial.status !== 'running' ||
      initial.workspaceKey !== input.workspaceKey ||
      !ordinaryAgentChat(input.sourceConversationId)
    )
      return {
        requestId: randomUUID(),
        ok: false,
        code: 'CREATE_FAILED',
        message: '无法核验发起方的项目或身份',
      }
    if (!input.send || !input.prompt?.trim()) return this.open(input)
    const requestId = delegation?.requestId ?? randomUUID()
    const runId = delegation?.runId ?? 'run-' + randomUUID()
    const caller = {
      id: input.sourceConversationId,
      runId: initial.runId,
      path: input.workspaceKey,
    }
    delegation?.check()
    const slot = this.wake.guard.reserveFor(caller, {
      target: 'agent-' + requestId,
      turn: runId,
      create: true,
      advance: delegation ? undefined : 'new-session',
    })
    let result: AgentOpenSessionResult
    try {
      result = delegation?.withBinding
        ? await delegation.withBinding(requestId, () => {
            signal.throwIfAborted()
            delegation.check()
            const current = this.options.state?.()?.getActiveRun(caller.id)
            if (
              current?.runId !== caller.runId ||
              current.status !== 'running' ||
              current.workspaceKey !== caller.path
            )
              throw new DelegationRefusal('source', '发起会话或本轮项目授权已变化')
            return this.open(input, requestId)
          })
        : await this.open(input, requestId)
    } catch (error) {
      slot.release()
      throw error
    }
    if (!result.ok) {
      slot.release()
      return result
    }
    try {
      signal.throwIfAborted()
      const source = this.options.state?.()?.getActiveRun(input.sourceConversationId)
      if (
        !source ||
        source.status !== 'running' ||
        source.workspaceKey !== input.workspaceKey ||
        source.runId !== initial.runId ||
        result.sessionId !== 'agent-' + result.requestId
      )
        throw Error('无法核验发起方的项目或新会话身份')
      const bridge = this.options.bridge?.()
      if (!bridge) throw Error('本机 AI 尚未就绪')
      const runtimeBinding =
        toLocalRuntimeBinding(input.harness) ??
        bridge.getStatus(source.conversationId).runtimeBinding
      await delegation?.prepare(result.sessionId, delegation.runId)
      await this.startLocalRun(
        result.sessionId,
        source.workspaceKey,
        input.prompt.trim(),
        {
          runtimeBinding,
          sessionId: null,
          runId,
          assertSessionSource: () => {
            signal.throwIfAborted()
            delegation?.check()
            const current = this.options.state?.()?.getActiveRun(source.conversationId)
            if (
              current?.runId !== source.runId ||
              current.status !== 'running' ||
              current.workspaceKey !== source.workspaceKey
            )
              throw Error('发起会话或本轮项目授权已变化')
          },
        },
        { kind: delegation ? 'delegation' : 'new-session', from: source.conversationId },
        input.title,
        delegation ? source.conversationId : undefined,
      )
      slot.confirm()
      return { ...result, mode: 'started' }
    } catch (error) {
      slot.release()
      if (delegation && error instanceof DelegationRefusal) throw error
      return {
        ...result,
        ok: false,
        mode: 'draft',
        code: 'CREATE_FAILED',
        message: error instanceof Error ? error.message : '会话启动失败',
      }
    }
  }

  // UI actions have no parent turn. Only main issues the new thread and run ids.
  async startBackgroundSession(
    path: string,
    title: string,
    prompt: string,
    bind: (conversationId: string, runId: string) => void,
  ) {
    const requestId = randomUUID()
    const conversationId = 'agent-' + requestId
    const runId = 'run-' + randomUUID()
    if (!prompt.trim() || prompt.length > MAX_AGENT_OPEN_SESSION_PROMPT_CHARS)
      throw Error('后台任务指令为空或过长，请缩小派发范围')
    title = title.slice(0, MAX_AGENT_OPEN_SESSION_TITLE_CHARS)
    const result = await this.open(
      {
        workspaceKind: 'local',
        workspaceKey: path,
        sourceConversationId: 'ui-background',
        title,
        prompt,
        send: true,
        focus: false,
      },
      requestId,
    )
    if (!result.ok || result.sessionId !== conversationId)
      throw Error(result.message || '后台会话创建失败或身份不符')
    bind(conversationId, runId)
    const actual = await this.startLocalRun(
      conversationId,
      path,
      prompt,
      { runId, sessionId: null },
      { kind: 'ui-background' },
      title,
    )
    if (actual !== runId) throw Error('后台运行标识不符')
    return { conversationId, runId }
  }

  backgroundStatus(path: string, id: string, runId: string) {
    const run = this.options.state?.()?.getRun(id, runId)
    return run?.workspaceKey === path ? run.status : undefined
  }

  async stopBackgroundSession(path: string, id: string, runId: string) {
    const bridge = this.options.bridge?.()
    const state = this.backgroundStatus(path, id, runId)
    if (!bridge || !state) throw Error('无法核对后台运行归属')
    if (state !== 'running' && state !== 'cancelling') return
    const stopped = await bridge.abort(id, runId, true)
    if (!stopped.accepted || this.options.state?.()?.getActiveRun(id)?.runId === runId)
      throw Error(stopped.error || '后台任务尚未停止，请重试')
  }

  async startLocalRun(
    id: string,
    path: string,
    text: string,
    context: Pick<
      AgentSendMessageContext,
      | 'assertSessionSource'
      | 'runtimeBinding'
      | 'sessionId'
      | 'runId'
      | 'configuration'
      | 'modelId'
      | 'skills'
      | 'continuity'
    >,
    source: Exclude<TurnSource, { kind: 'user' | 'automation' }>,
    title = '新会话',
    parentId?: string,
    wake?: { links: string[]; current: (preparing?: string) => boolean; prepared: () => void },
  ): Promise<string> {
    const workspaceRef = { kind: 'local', path } as const
    const machineAccess = await this.options.issueAccess?.(id, workspaceRef)
    const bridge = this.options.bridge?.()
    if (!bridge) throw Error('本机 AI 尚未就绪')
    const assertSessionSource = wake
      ? () => {
          if (!wake.current()) throw Error('委派送达条件已变化')
        }
      : context.assertSessionSource
    assertSessionSource?.()
    if (wake) {
      // A paused renderer queue does not have a corresponding active Run.
      const view = await this.inspect(id, path)
      assertSessionSource?.()
      if (!view || (view.lastRunId && view.lastRunId !== this.options.state?.()?.latestRunId(id)))
        throw new DelegationRefusal('unavailable', '发起会话已关闭或已变化')
      if (view.busy) throw new DelegationRefusal('busy', '发起会话正忙')
      const { runtimeBinding, configuration, modelId, skills, continuity } = view
      context = { ...context, runtimeBinding, configuration, modelId, skills, continuity }
    }
    // Some backends resolve sendMessage only at completion. Return on preparation so
    // the initiating tool can wait, interrupt, or continue independently.
    return new Promise<string>((resolve, reject) => {
      void bridge
        .startStudioRun({
          origin: 'session-delegation',
          parentId,
          source,
          delegationLinks: wake?.links,
          conversationId: id,
          title,
          text,
          context: {
            ...context,
            assertSessionSource,
            workspaceRef,
            machineAccess,
            interactiveLocalMessage: true,
            onRunPrepared: async ({ runId }) => {
              // Wake delivery needs the actual receipt: rejection after preparation
              // leaves a durable claim. Interactive submitters still return early.
              if (wake) {
                if (!wake.current(runId)) throw Error('委派送达条件已变化')
                wake.prepared()
              } else resolve(runId)
            },
          },
        })
        .then(({ runId }) => resolve(runId), reject)
    })
  }

  private open(
    input: Omit<AgentOpenSessionRequest, 'requestId' | 'worktree'>,
    requestId = randomUUID(),
  ): Promise<AgentOpenSessionResult> {
    if (this.pending.has(requestId))
      throw new DelegationRefusal('overlap', '会话打开请求已在处理中')
    const window = this.options.getWindow()
    if (!window || window.isDestroyed()) {
      return Promise.resolve({
        requestId,
        ok: false,
        code: 'WINDOW_UNAVAILABLE',
        message: 'Studio 窗口当前不可用，无法新建会话。',
      })
    }

    const worktree =
      input.workspaceKind === 'local'
        ? this.worktrees?.treeFor('agent-' + requestId, input.workspaceKey)?.branch
        : undefined
    const request: AgentOpenSessionRequest = {
      ...input,
      ...(worktree ? { worktree } : {}),
      requestId,
    }

    return new Promise<AgentOpenSessionResult>((resolve) => {
      const timeout = setTimeout(() => {
        if (!this.pending.delete(requestId)) return
        resolve({
          requestId,
          ok: false,
          code: 'TIMEOUT',
          message: '等待 Studio 新建会话响应超时。',
        })
      }, this.timeoutMs)
      timeout.unref?.()
      this.pending.set(requestId, { resolve, timeout })

      try {
        window.webContents.send(agentIpcEvents.openSessionRequest, request)
      } catch (error) {
        const entry = this.pending.get(requestId)
        if (entry) {
          clearTimeout(entry.timeout)
          this.pending.delete(requestId)
        }
        resolve({
          requestId,
          ok: false,
          code: 'WINDOW_UNAVAILABLE',
          message: error instanceof Error ? error.message : '发送新建会话请求失败。',
        })
      }
    })
  }

  resolveOpenSession(result: AgentOpenSessionResult): void {
    const entry = this.pending.get(result.requestId)
    if (!entry) return
    clearTimeout(entry.timeout)
    this.pending.delete(result.requestId)
    entry.resolve(result)
  }

  private readonly listeners = new Set<(event?: PermissionEvent) => void>()
  subscribe(listener: (event?: PermissionEvent) => void) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  runChanged(event?: PermissionEvent) {
    for (const listener of this.listeners) listener(event)
  }
  indexed(path: string, ids: readonly string[]) {
    return this.options.indexed?.(path, ids) ?? Promise.resolve(new Set<string>())
  }

  private readonly views = new Map<
    string,
    (response?: SessionViewResponse | SessionListResponse) => void
  >()
  private query(workspacePath: string, conversationId?: string, sourceConversationId?: string) {
    const requestId = randomUUID()
    return new Promise<SessionViewResponse | SessionListResponse>((resolve, reject) => {
      const window = this.options.getWindow()
      if (!window || window.isDestroyed()) return reject(Error('会话窗口不可用'))
      const timer = setTimeout(() => this.views.get(requestId)?.(), Math.min(this.timeoutMs, 3000))
      this.views.set(requestId, (response) => {
        clearTimeout(timer)
        this.views.delete(requestId)
        if (response) resolve(response)
        else reject(Error('未收到会话快照，窗口已关闭或响应超时'))
      })
      try {
        if (conversationId !== undefined)
          window.webContents.send(agentIpcEvents.sessionViewRequest, {
            requestId,
            conversationId,
            sourceConversationId,
            workspacePath,
          })
        else
          window.webContents.send(agentIpcEvents.sessionListRequest, {
            requestId,
            workspacePath,
            sourceConversationId,
          })
      } catch {
        this.views.get(requestId)?.()
      }
    })
  }
  async inspect(
    conversationId: string,
    workspacePath: string,
    sourceConversationId = conversationId,
  ) {
    const response = await this.query(workspacePath, conversationId, sourceConversationId)
    if (!('view' in response)) throw Error('会话响应不匹配')
    return response.view
  }
  async list(path: string, sourceConversationId?: string) {
    const response = await this.query(path, undefined, sourceConversationId)
    if (!('sessions' in response)) throw Error('会话列表响应不匹配')
    return response.sessions
  }
  resolveSessionView(response: SessionViewResponse) {
    this.views.get(response.requestId)?.(response)
  }
  resolveSessionList(response: SessionListResponse) {
    this.views.get(response.requestId)?.(response)
  }

  dispose(): void {
    this.localLifetime.abort()
    this.offPermissions?.()
    this.offPermissions = undefined
    this.permissions = undefined
    this.wake.dispose()
    this.listeners.clear()
    for (const finish of this.views.values()) finish()
    for (const [requestId, entry] of this.pending) {
      clearTimeout(entry.timeout)
      entry.resolve({
        requestId,
        ok: false,
        code: 'WINDOW_UNAVAILABLE',
        message: 'Studio 窗口已关闭，新建会话请求已取消。',
      })
    }
    this.pending.clear()
  }
}
