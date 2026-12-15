import { randomUUID } from 'node:crypto'
import {
  CODEXHOST_HARNESS_LABEL,
  CODEXHOST_IMAGE_HARNESSES,
  HARNESS_ID_PATTERN,
  NATIVE_CODEX_OPTION,
  type CodexHostHarnessOption,
  type CodexHostInterruptReason,
  type CodexHostLinkState,
  type CodexHostSessionChangedEvent,
  type CodexHostSessionHarness,
  type CodexHostSessionSummary,
  type CodexHostSessionView,
  type CodexHostWorkspaceSessions,
} from '../../shared/codexhost-session'
import type { TransientImageAttachment } from '../../shared/image-attachment'
import type { RemoteWorkspaceRef } from '../../shared/workspace-ref'
import {
  CodexHostClient,
  CodexHostError,
  record,
  text,
  type CodexHostEventCursor,
} from './codexhost-client'
import type { CodexHostConnection } from './codexhost-connection-store'
import type { CodexHostConnections } from './codexhost-remote-provider'
import { parseCodexHostOrigin } from './codexhost-origin'
import { projectSnapshot } from './codexhost-session-projection'
import type { CodexHostSessionStore } from './codexhost-session-store'

/**
 * Conversations of CodexHost remote workspaces (ADR 0045 §3, §6, §7).
 *
 * CodexHost is the source of truth; this service keeps the index of sessions Studio created,
 * gates every method that makes an AI run behind the per-machine chat switch, and watches the
 * Host's change notifications so the renderer re-reads what changed (Web edits included).
 * Tokens stay here. Quitting Studio never interrupts a remote turn.
 */

/** Without events for this long, the stream is considered stuck and reopened. */
const STREAM_IDLE_MS = 90_000
/** Reconnecting this long without success shows the machine as offline. */
const OFFLINE_AFTER_MS = 15_000
const MAX_BACKOFF_MS = 10_000
const MAX_MESSAGE_CHARS = 100_000

export interface CodexHostSessionServiceOptions {
  connections: CodexHostConnections
  store: CodexHostSessionStore
  emit: (event: CodexHostSessionChangedEvent) => void
  createClient?: (connection: CodexHostConnection) => CodexHostClient
  networkOnline?: () => boolean
  now?: () => number
}

interface MachineLink {
  retries: number
  state: CodexHostLinkState
  controller: AbortController
  cursor?: CodexHostEventCursor
  offlineTimer?: ReturnType<typeof setTimeout>
  timer?: ReturnType<typeof setTimeout>
}

interface SessionRuntime {
  history?: {
    epoch: string
    cursor: string
    until: number
    pages: Promise<Record<string, unknown>[]>
  }
  /** Turn that was active at `epoch`; a new epoch interrupts it (Host restart). */
  activeTurn?: { id: string; epoch: string }
  reasons: Map<string, CodexHostInterruptReason>
  stopping: Set<string>
}

export class CodexHostSessionError extends Error {
  constructor(
    readonly code: 'CHAT_DISABLED' | 'NOT_FOUND' | 'OFFLINE' | 'STALE' | 'FAILED',
    message: string,
  ) {
    super(message)
  }
}

export class CodexHostSessionService {
  private readonly links = new Map<string, MachineLink>()
  private readonly runtimes = new Map<string, SessionRuntime>()
  private readonly createClient: (connection: CodexHostConnection) => CodexHostClient
  private readonly now: () => number
  private disposed = false

  constructor(private readonly options: CodexHostSessionServiceOptions) {
    this.createClient =
      options.createClient ??
      ((connection) => new CodexHostClient({ origin: connection.origin, token: connection.token }))
    this.now = options.now ?? Date.now
  }

  /** Most recently active Studio session of a workspace: the first file-scope choice (§4). */
  studioScopeThread(ref: RemoteWorkspaceRef): string | undefined {
    return this.options.store.list(ref.endpointId, ref.path)[0]?.id
  }

  listWorkspace(ref: RemoteWorkspaceRef): CodexHostWorkspaceSessions {
    const connection = this.connection(ref.endpointId)
    return {
      machineName: connection.name,
      ...(parseCodexHostOrigin(connection.origin).kind === 'loopback'
        ? {}
        : { remoteHost: new URL(connection.origin).host }),
      chatEnabled: this.options.store.isChatEnabled(connection.id),
      link: this.links.get(connection.id)?.state ?? 'idle',
      sessions: this.options.store.list(connection.id, ref.path),
    }
  }

  linkDiagnostics(machineId: string) {
    const link = this.links.get(machineId)
    return { state: link?.state ?? 'idle', epoch: link?.cursor?.epoch, retries: link?.retries ?? 0 }
  }

  private async discover(machineId: string, selectedId?: string) {
    const connection = this.connection(machineId)
    const client = this.createClient(connection)
    const { plugins } = record(
      await this.remote(connection, () => client.call('codexhost/harness/plugins/list', {})),
    )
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
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 8000)
        try {
          const result = await client.call(
            'codexhost/harness/inspect',
            { harnessId: id },
            { signal: controller.signal },
          )
          return inspectSessionOption(id, name, record(result))
        } catch (error) {
          if (
            error instanceof CodexHostError &&
            (error.code === 'auth' || error.code === 'local-token-rejected')
          )
            throw this.mapError(error, connection)
          const option = inspectSessionOption(id, name, {})
          if (
            controller.signal.aborted ||
            (error instanceof CodexHostError && error.code === 'timeout')
          )
            option.reason = '远端检测超时'
          return option
        } finally {
          clearTimeout(timer)
        }
      }),
    )
    return selectedId ? external : [NATIVE_CODEX_OPTION, ...external]
  }

  async listHarnesses(machineId: string): Promise<CodexHostHarnessOption[]> {
    return (await this.discover(machineId)).map(({ id, name, ready, verified, reason }) => ({
      id,
      name,
      ready,
      verified,
      reason,
    }))
  }

  credentialsChanged(machineId: string): void {
    const link = this.links.get(machineId)
    if (!link) return
    this.stopLink(machineId, link)
    this.startLink(machineId)
  }

  /** Called after the user confirmed the whole-computer risk in Studio (a Studio-side gate). */
  setChatEnabled(machineId: string, enabled: boolean): void {
    this.connection(machineId)
    this.options.store.setChatEnabled(machineId, enabled)
  }

  /**
   * Keeps one notification stream per machine that has an open CodexHost workspace and closes
   * the others (§7).
   */
  watch(machineIds: string[]): void {
    const wanted = new Set(machineIds.filter((id) => this.options.connections.get(id)))
    for (const [id, link] of this.links) {
      if (!wanted.has(id)) this.stopLink(id, link)
    }
    for (const id of wanted) if (!this.links.has(id)) this.startLink(id)
  }

  async createSession(input: {
    ref: RemoteWorkspaceRef
    harness: CodexHostSessionHarness
    text: string
    images?: TransientImageAttachment[]
  }): Promise<CodexHostSessionSummary> {
    const { connection, client } = this.chatClient(input.ref.endpointId)
    const images = imageInputs(input.images, input.harness)
    const runtime: (CodexHostHarnessOption & { permissionModeId?: string }) | undefined =
      input.harness === 'codex'
        ? NATIVE_CODEX_OPTION
        : (await this.discover(connection.id, input.harness))[0]
    if (!runtime) throw new CodexHostSessionError('FAILED', '不支持此远端运行时')
    if (!runtime.ready)
      throw new CodexHostSessionError('FAILED', runtime.name + ' 未就绪：' + runtime.reason)
    const message = messageText(input.text, images.length > 0)
    const params: Record<string, unknown> = { cwd: input.ref.path }
    if (input.harness !== 'codex') {
      params['model'] = harnessRoute({
        harnessId: input.harness,
        ...(runtime.permissionModeId ? { permissionModeId: runtime.permissionModeId } : {}),
      })
    }
    this.requireChat(connection.id)
    const started = await this.remote(connection, () => client.chat('thread/start', params))
    const threadId = text(record(started['thread'])['id'])
    if (!threadId) throw new CodexHostSessionError('FAILED', 'CodexHost 没有返回会话 id')
    const now = this.now()
    const session: CodexHostSessionSummary = {
      id: threadId,
      machineId: connection.id,
      workspacePath: input.ref.path,
      title: titleOf(message || '图片', runtime.name),
      harnessName: runtime.name,
      harness: input.harness,
      createdAt: now,
      updatedAt: now,
    }
    // Saved before the first turn: a failed send still leaves a session the user can retry in.
    this.options.store.upsert(session)
    await this.startTurn(connection, client, threadId, message, images)
    return session
  }

  async sendMessage(input: {
    sessionId: string
    text: string
    images?: TransientImageAttachment[]
  }): Promise<void> {
    const session = this.session(input.sessionId)
    const { connection, client } = this.chatClient(session.machineId)
    const images = imageInputs(input.images, session.harness)
    const message = messageText(input.text, images.length > 0)
    try {
      await this.startTurn(connection, client, session.id, message, images)
    } catch (error) {
      if (
        session.harness === 'claude-code' &&
        error instanceof CodexHostSessionError &&
        error.code === 'FAILED' &&
        this.links.get(connection.id)?.state !== 'auth-failed' &&
        !(await this.discover(connection.id, 'claude-code'))[0]?.ready
      ) {
        throw new CodexHostSessionError(
          'FAILED',
          '对端 Claude Code 未就绪或无法核验，请检查 CLI 或新建会话选择其他 AI',
        )
      }
      throw error
    }
    this.options.store.touch(session.id)
  }

  async readSession(sessionId: string, includeHistory = true): Promise<CodexHostSessionView> {
    const session = this.session(sessionId)
    const connection = this.connection(session.machineId)
    const client = this.createClient(connection)
    const link = this.links.get(connection.id)?.state ?? 'idle'
    if (link === 'auth-failed')
      throw new CodexHostSessionError('FAILED', '令牌失效，请更新登录链接')
    let snapshot: Record<string, unknown>
    try {
      snapshot = await client.snapshot(session.id)
      const page = record(snapshot['turnsPage'])
      const cursor = text(page['nextCursor'])
      if (includeHistory && cursor) {
        const epoch = text(record(snapshot['cursor'])['epoch']) ?? ''
        const runtime = this.runtime(sessionId)
        let history = runtime.history
        if (
          !history ||
          history.epoch !== epoch ||
          history.cursor !== cursor ||
          history.until < this.now()
        ) {
          history = {
            epoch,
            cursor,
            until: this.now() + 30_000,
            pages: this.historyPages(client, sessionId, cursor),
          }
          runtime.history = history
        }
        const older = await history.pages.catch((error) => {
          if (runtime.history === history) runtime.history = undefined
          throw error
        })
        const recent = Array.isArray(page['data']) ? page['data'].map(record) : []
        const ids = new Set(recent.map((turn) => turn['id']))
        snapshot = {
          ...snapshot,
          turnsPage: { data: [...recent, ...older.filter((turn) => !ids.has(turn['id']))] },
        }
      }
    } catch (error) {
      if (threadGone(error)) return { session, link, turns: [], interactions: [], removed: true }
      throw this.mapError(error, connection)
    }
    const runtime = this.runtime(session.id)
    const epoch = text(record(snapshot['cursor'])['epoch'])
    // A turn that was running under an older epoch was interrupted by the Host restarting.
    if (epoch && runtime.activeTurn && runtime.activeTurn.epoch !== epoch) {
      if (!runtime.reasons.has(runtime.activeTurn.id)) {
        runtime.reasons.set(runtime.activeTurn.id, 'host-restart')
      }
      runtime.activeTurn = undefined
    }
    const projected = projectSnapshot(snapshot, runtime)
    for (const turn of projected.turns) {
      if (!['running', 'waiting-question', 'waiting-approval', 'stopping'].includes(turn.state)) {
        runtime.stopping.delete(turn.id)
      }
    }
    if (projected.activeTurnId && epoch) {
      runtime.activeTurn = { id: projected.activeTurnId, epoch }
    }
    return {
      session,
      link,
      epoch,
      turns: projected.turns,
      interactions: projected.interactions,
      ...(projected.activeTurnId ? { activeTurnId: projected.activeTurnId } : {}),
    }
  }

  private async historyPages(client: CodexHostClient, threadId: string, firstCursor: string) {
    const turns = new Map<string, Record<string, unknown>>()
    const seen = new Set<string>()
    let cursor: string | undefined = firstCursor
    let bytes = 0
    while (cursor) {
      if (seen.has(cursor) || seen.size >= 64)
        throw new CodexHostSessionError('FAILED', '历史分页异常或过长，请在 CodexHost Web 查看')
      seen.add(cursor)
      const page = record(
        await client.call('thread/turns/list', {
          threadId,
          cursor,
          limit: 50,
          sortDirection: 'desc',
          itemsView: 'full',
        }),
      )
      const data = page['data']
      if (!Array.isArray(data)) throw new CodexHostSessionError('FAILED', '会话历史页无效')
      bytes += Buffer.byteLength(JSON.stringify(data))
      if (bytes > 16 * 1024 * 1024)
        throw new CodexHostSessionError('FAILED', '会话历史超出显示上限，请在 CodexHost Web 查看')
      for (const raw of data) {
        const turn = record(raw)
        const id = text(turn['id'])
        if (id && !turns.has(id)) turns.set(id, turn)
      }
      cursor = text(page['nextCursor'])
    }
    return [...turns.values()]
  }

  /** Studio-side bookkeeping only: the Thread keeps its own title and stays on that computer. */
  updateSession(input: {
    sessionId: string
    title?: string
    annotation?: string
    archived?: boolean
  }): CodexHostSessionSummary {
    const session = this.session(input.sessionId)
    this.options.store.annotate(session.id, {
      ...(input.title ? { title: input.title } : {}),
      ...(input.annotation !== undefined ? { annotation: input.annotation || undefined } : {}),
      ...(input.archived !== undefined
        ? { archivedAt: input.archived ? this.now() : undefined }
        : {}),
    })
    return this.session(session.id)
  }

  /** Hides the session in Studio for good; the Thread itself is never deleted (§6). */
  removeSession(sessionId: string): void {
    this.options.store.annotate(this.session(sessionId).id, { hidden: true })
    this.runtimes.delete(sessionId)
  }

  async forgetRemoved(sessionId: string): Promise<void> {
    const view = await this.readSession(sessionId, false)
    if (!view.removed) throw new CodexHostSessionError('STALE', '远端会话仍然存在')
    this.options.store.forget(sessionId)
    this.runtimes.delete(sessionId)
  }

  async interrupt(sessionId: string): Promise<void> {
    const session = this.session(sessionId)
    const { connection, client } = this.chatClient(session.machineId)
    const snapshot = await this.remote(connection, () => client.snapshot(session.id))
    const turnId = text(snapshot['activeTurnId'])
    if (!turnId) return
    const runtime = this.runtime(session.id)
    const restore = this.tentativeReason(runtime, turnId, 'stopped')
    runtime.stopping.add(turnId)
    try {
      this.requireChat(connection.id)
      await client.chat('turn/interrupt', { threadId: session.id, turnId })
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

  async respond(input: {
    sessionId: string
    requestId: string
    actionId: string
    epoch?: string
    answers?: Record<string, string[]>
  }): Promise<void> {
    const session = this.session(input.sessionId)
    const { connection, client } = this.chatClient(session.machineId)
    const runtime = this.runtime(session.id)
    // Read the current state: the answer must carry the live epoch and a still-pending request.
    const view = await this.readSession(session.id, false)
    const interaction = view.interactions.find((item) => item.requestId === input.requestId)
    if (!interaction || !interaction.epoch || (input.epoch && input.epoch !== interaction.epoch)) {
      throw new CodexHostSessionError('STALE', '这条审批已经处理或失效')
    }
    const action = interaction.actions.find((item) => item.id === input.actionId)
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
      result = interaction.native
        ? { decision: action.id }
        : interaction.actionIdSchema
          ? { action: 'accept', content: { actionId: action.id } }
          : action.effect === 'deny'
            ? { action: 'decline' }
            : { action: 'accept', content: {} }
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
    const link = this.links.get(machineId)
    if (link) this.stopLink(machineId, link)
    for (const id of this.runtimes.keys())
      if (this.options.store.machineOf(id) === machineId) this.runtimes.delete(id)
    this.options.store.forgetMachine(machineId)
  }

  dispose(): void {
    this.disposed = true
    for (const [id, link] of this.links) this.stopLink(id, link)
  }

  private async startTurn(
    connection: CodexHostConnection,
    client: CodexHostClient,
    threadId: string,
    message: string,
    images: CodexHostImageInput[] = [],
  ) {
    this.requireChat(connection.id)
    await this.remote(connection, () =>
      client.chat('turn/start', {
        threadId,
        clientUserMessageId: randomUUID(),
        input: [...(message ? [{ type: 'text', text: message }] : []), ...images],
      }),
    )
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
    try {
      return await call()
    } catch (error) {
      throw this.mapError(error, connection)
    }
  }

  private mapError(error: unknown, connection: CodexHostConnection): Error {
    if (error instanceof CodexHostSessionError) return error
    if (error instanceof CodexHostError) {
      if (error.code === 'auth' || error.code === 'local-token-rejected') {
        const link = this.links.get(connection.id)
        const current = this.options.connections.get(connection.id)
        if (
          link &&
          current?.token === connection.token &&
          current.origin === connection.origin &&
          link.state !== 'auth-failed'
        ) {
          link.controller.abort()
          this.setLinkState(connection.id, link, 'auth-failed', [])
        }
        return new CodexHostSessionError('FAILED', '令牌失效，请更新登录链接')
      }
      if (['unreachable', 'timeout', 'not-ready'].includes(error.code)) {
        return new CodexHostSessionError('OFFLINE', 'CodexHost 当前离线，无法完成操作')
      }
      if (/CH is disconnected/i.test(error.message)) {
        return new CodexHostSessionError('OFFLINE', 'CodexHost 正在重连，请稍后再试')
      }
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
    const session = this.options.store.get(id)
    if (!session) throw new CodexHostSessionError('NOT_FOUND', '找不到这个会话')
    return session
  }

  private connection(machineId: string): CodexHostConnection {
    const connection = this.options.connections.get(machineId)
    if (!connection)
      throw new CodexHostSessionError(
        'NOT_FOUND',
        '这台电脑的连接已移除，请到「设置 → 远程设备与主机」重新添加',
      )
    return connection
  }

  private runtime(sessionId: string): SessionRuntime {
    let runtime = this.runtimes.get(sessionId)
    if (!runtime) {
      runtime = { reasons: new Map(), stopping: new Set() }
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
    this.options.emit({
      machineId: session.machineId,
      link: this.links.get(session.machineId)?.state ?? 'idle',
      sessionIds: [session.id],
    })
  }

  // ---- change notifications (§7) ----

  private startLink(machineId: string): void {
    const link: MachineLink = { retries: 0, state: 'idle', controller: new AbortController() }
    this.links.set(machineId, link)
    this.setLinkState(machineId, link, 'connecting', [])
    void this.runLink(machineId, link)
  }

  private stopLink(machineId: string, link: MachineLink): void {
    link.controller.abort()
    clearTimeout(link.offlineTimer)
    if (link.timer) clearTimeout(link.timer)
    this.links.delete(machineId)
  }

  private async runLink(machineId: string, link: MachineLink): Promise<void> {
    let backoff = 1000
    while (!this.disposed && this.links.get(machineId) === link) {
      const connection = this.options.connections.get(machineId)
      if (!connection) {
        this.stopLink(machineId, link)
        return
      }
      const attempt = new AbortController()
      const abortAttempt = () => attempt.abort()
      link.controller.signal.addEventListener('abort', abortAttempt, { once: true })
      const monitor =
        this.options.networkOnline && parseCodexHostOrigin(connection.origin).kind !== 'loopback'
          ? setInterval(() => {
              if (!this.options.networkOnline!()) attempt.abort()
            }, 1000)
          : undefined
      try {
        const connecting = setTimeout(() => attempt.abort(), 5000)
        const stream = await this.createClient(connection)
          .openEvents(link.cursor, attempt.signal)
          .finally(() => clearTimeout(connecting))
        await this.consume(machineId, link, stream, attempt, () => {
          backoff = 1000
        })
      } catch (error) {
        if (this.links.get(machineId) !== link || link.controller.signal.aborted) return
        if (
          error instanceof CodexHostError &&
          (error.code === 'auth' || error.code === 'local-token-rejected')
        ) {
          // An invalid token stops retrying until the user updates the connection.
          this.setLinkState(machineId, link, 'auth-failed', 'all')
          return
        }
      } finally {
        clearInterval(monitor)
        link.controller.signal.removeEventListener('abort', abortAttempt)
      }
      if (link.controller.signal.aborted || this.links.get(machineId) !== link) return
      if (link.state !== 'offline' && link.state !== 'reconnecting') {
        this.setLinkState(machineId, link, 'reconnecting', [])
        link.offlineTimer = setTimeout(() => {
          if (link.state === 'reconnecting') this.setLinkState(machineId, link, 'offline', [])
        }, OFFLINE_AFTER_MS)
      }
      await new Promise<void>((resolve) => {
        const done = () => {
          link.controller.signal.removeEventListener('abort', done)
          resolve()
        }
        link.timer = setTimeout(done, backoff)
        link.controller.signal.addEventListener('abort', done, { once: true })
      })
      link.retries++
      backoff = Math.min(backoff * 2, MAX_BACKOFF_MS)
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
    const decoder = new TextDecoder()
    let buffer = ''
    let idle = setTimeout(() => attempt.abort(), STREAM_IDLE_MS)
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) return
        clearTimeout(idle)
        idle = setTimeout(() => attempt.abort(), STREAM_IDLE_MS)
        buffer += decoder.decode(value, { stream: true })
        if (buffer.length > 1_000_000) throw new Error('event line too long')
        let index: number
        while ((index = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, index).trim()
          buffer = buffer.slice(index + 1)
          if (line) this.handleEvent(machineId, link, line, onOnline)
        }
      }
    } finally {
      clearTimeout(idle)
      reader.cancel().catch(() => {})
    }
  }

  private handleEvent(
    machineId: string,
    link: MachineLink,
    line: string,
    onOnline: () => void,
  ): void {
    let event: Record<string, unknown>
    try {
      event = record(JSON.parse(line))
    } catch {
      return
    }
    const cursor = record(event['cursor'])
    const epoch = text(cursor['epoch'])
    const sequence = typeof cursor['sequence'] === 'number' ? cursor['sequence'] : undefined
    if (event['type'] === 'hello') {
      if (link.state !== 'online' || event['reset'] === true) {
        for (const [id, runtime] of this.runtimes)
          if (runtime.history && this.options.store.machineOf(id) === machineId)
            runtime.history = undefined
      }
      onOnline()
      const reset = event['reset'] === true || (link.cursor && link.cursor.epoch !== epoch)
      // hello's cursor is the end of a replay: keep the old one until the replay was handled.
      if ((reset || !link.cursor) && epoch && sequence !== undefined)
        link.cursor = { epoch, sequence }
      this.setLinkState(machineId, link, 'online', reset || link.state !== 'online' ? 'all' : [])
      return
    }
    if (event['type'] !== 'changed') return
    if (epoch && sequence !== undefined) link.cursor = { epoch, sequence }
    const threadId = text(event['threadId'])
    if (threadId && this.options.store.machineOf(threadId) === machineId) {
      this.options.emit({ machineId, link: link.state, sessionIds: [threadId] })
    }
  }

  private setLinkState(
    machineId: string,
    link: MachineLink,
    state: CodexHostLinkState,
    sessionIds: string[] | 'all',
  ): void {
    const changed = link.state !== state
    link.state = state
    if (state !== 'reconnecting') clearTimeout(link.offlineTimer)
    if (changed || sessionIds === 'all' || sessionIds.length) {
      this.options.emit({ machineId, link: state, sessionIds })
    }
  }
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
  inspection: Record<string, unknown>,
): CodexHostHarnessOption & { permissionModeId?: string } {
  const catalog = record(inspection['permissionModes'])
  const preferred =
    id === 'codex' ? undefined : (INTERACTIVE_MODE.get(id) ?? catalog['defaultModeId'])
  const validMode = typeof preferred === 'string' && /^[A-Za-z0-9._~:-]{1,128}$/.test(preferred)
  const modes = Array.isArray(catalog['modes']) ? catalog['modes'].map(record) : []
  const advertised = modes.find((mode) => mode['id'] === preferred)
  let reason: string | undefined
  if (inspection['status'] !== 'ready')
    reason =
      inspection['status'] === 'notInstalled' ? '远端 CLI 未安装' : '远端 CLI 未就绪或无法确认'
  else if (
    id !== 'codex' &&
    ((preferred !== undefined && !validMode) || (modes.length > 0 && !advertised))
  )
    reason = '无法核验远端默认权限'
  else if (advertised?.['dangerous'] === true) reason = '远端默认权限跳过审批'
  return {
    id,
    name,
    verified: Object.hasOwn(CODEXHOST_HARNESS_LABEL, id),
    ready: !reason,
    ...(reason ? { reason } : {}),
    ...(validMode ? { permissionModeId: preferred } : {}),
  }
}

/** Selects an external Harness in `thread/start{model}` (CodexHost plugin route, v1). */
export function harnessRoute(route: { harnessId: string; permissionModeId?: string }): string {
  return `codexhost/plugin-v1@${Buffer.from(JSON.stringify(route), 'utf8').toString('hex')}`
}

/**
 * The Host no longer has this Thread (deleted on the CodexHost side). Only a Host answer about
 * the Thread itself counts; offline, auth and other errors keep the session.
 */
function threadGone(error: unknown): boolean {
  return (
    error instanceof CodexHostError &&
    error.code === 'remote-error' &&
    /\b(?:thread|rollout|conversation)\b[^\n]{0,80}\bnot found\b|\bunknown thread\b|\bno rollout\b|\bthread[^\n]{0,40}\bdoes not exist\b/i.test(
      error.message,
    )
  )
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
  const firstLine = message.split('\n')[0]!.trim()
  const title = firstLine.length > 40 ? `${firstLine.slice(0, 40)}…` : firstLine
  return title || `${harnessName} 会话`
}
