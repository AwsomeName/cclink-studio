import { planningDefaults } from '../../shared/owner/overrides'
import { constants } from 'node:fs'
import { mkdir, open, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { BrowserWindow } from 'electron'
import {
  createOwnerWork,
  sessionTitle,
  type OwnerWork,
} from '../../shared/owner/research-work-core'
import type { OwnerAgentKind, OwnerWorkPort } from '../../shared/owner/research-work-port'
import { ownerDeskConversation, parseOwnerConversation } from '../../shared/owner/profile'
import { OWNER_MEMORY_TOOLS } from '../mcp/modules/owner-memory'
import { workerEditorTools } from '../agent-core/tools/owner-tool-policy'
import type { Affair, PlanVersion } from '../../shared/owner/affair'
import { ownerDirectoryIpc, ownerDirectoryIpcEvents } from '../../shared/ipc/owner-directory'
import { ownerSourceIpc } from '../../shared/ipc/owner-source'
import { ownerResearchIpc } from '../../shared/ipc/owner-research'
import { ownerWebIpc } from '../../shared/ipc/owner-web'
import { ownerPreferencesIpc } from '../../shared/ipc/owner-preferences'
import { ownerMemoryIpc } from '../../shared/ipc/owner-memory'
import { ownerRuntimeIpc, ownerRuntimeIpcEvents } from '../../shared/ipc/owner-runtime'
import {
  invokeTrustedLocally,
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { AgentBridge } from '../agent/agent-bridge'
import type { AgentRuntimeEvent } from '../agent-core/runtime/agent-runtime'
import type { AffairDirectoryService } from './affair-directory'
import type { OwnerProfileService } from './owner-profiles'

const kindSchema = z.enum(['codex', 'claude-code', 'agy'])
const sessionsSchema = z.object({ version: z.literal(1), kinds: z.record(z.string(), kindSchema) })
// Only an unfinished worker can resume by checking the original ticket (ADR 0039).
const MAX_RECOVERABLE = 16
const RECOVERY_MS = 3 * 60_000
const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'interrupted'])

export interface OwnerRuntimeDeps {
  identity: Pick<import('./owner-identity-context').OwnerIdentityContext, 'notes'>
  affairs: AffairDirectoryService
  profiles: OwnerProfileService
  activeRuns: () => ReadonlyArray<{ conversationId: string; runId: string }>
  bridge: () => AgentBridge | null
  window: () => BrowserWindow | null
  /** Where the runtime records which Agent each Owner session uses. */
  sessionsFile: string
}

function affairSessionIds(affairId: string): string[] {
  return ['main', 'chat', ...'abcdefghijklmnopqrstuvwxyz'].map(
    (mode) => 'owner-' + affairId + '-' + mode,
  )
}

/**
 * The Owner runtime (ADR 0039): the only thing that advances Owner affairs. It runs the shared
 * research loop in the main process, so affairs keep moving whatever the windows show. Affair
 * records stay owned by AffairDirectoryService, conversations and runs by AgentBridge; the runtime
 * only keeps a cache of the affairs, the runtime chosen for each session, and the replies of the
 * runs it started. The renderer shows affairs and sends commands.
 */
export class OwnerRuntime {
  private readonly cache = new Map<string, Affair>()
  private readonly disabled = new Set<string>()
  private kinds: Record<string, OwnerAgentKind> = {}
  private readonly watched = new Map<string, { reply?: string }>()
  private readonly recovery = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly unsubscribeWork: () => void
  private disposed = false
  private unsubscribe: (() => void) | null = null
  private loaded: Promise<void> | null = null
  readonly work: OwnerWork

  constructor(private readonly deps: OwnerRuntimeDeps) {
    this.work = createOwnerWork(this.port())
    this.unsubscribeWork = this.work.subscribeWork(() => this.broadcastState())
  }

  /** Reads affairs, Owner states and session runtimes once; safe to call repeatedly. */
  ready(): Promise<void> {
    this.loaded ??= Promise.all([
      this.refreshOwners().then(() => this.reload()),
      this.loadKinds(),
    ]).then(
      () => {},
      (e) => {
        this.loaded = null
        throw e
      },
    )
    return this.loaded
  }
  async reload(): Promise<void> {
    const { items } = await this.deps.affairs.list()
    this.cache.clear()
    for (const a of items) this.cache.set(a.id, a)
  }
  async refreshOwners(): Promise<void> {
    const { items, error, deletedNames } = await this.deps.profiles.list()
    if (error) throw Error(error)
    this.disabled.clear()
    for (const id of Object.keys(deletedNames ?? {})) this.disabled.add(id)
    for (const p of items) if (p.status === 'disabled') this.disabled.add(p.id)
  }
  /** An affair saved through any path (the renderer's commands included) becomes the latest. */
  saved(a: Affair, notify = false): void {
    this.cache.set(a.id, a)
    if (notify) this.notifyAffair(a.id)
  }
  private activeAffairRuns(id: string) {
    return this.deps
      .activeRuns()
      .filter((run) => run.conversationId.startsWith('owner-' + id + '-'))
  }

  async stopAffairRuns(id: string): Promise<void> {
    this.work.cancelPendingWork(id)
    const bridge = this.deps.bridge()
    if (!bridge) return
    await Promise.all(
      this.activeAffairRuns(id).map((run) => bridge.abort(run.conversationId, run.runId, true)),
    )
  }

  /** Work receipts and terminal run records can settle independently. */
  async waitForPausedWork(id: string): Promise<void> {
    const deadline = Date.now() + 10000
    while (
      !this.work.interrupted(id) ||
      this.work.activeQuestion(id) ||
      this.activeAffairRuns(id).length
    ) {
      if (Date.now() >= deadline)
        throw Error('owner_running：已请求暂停，待在途操作结束后请重新提议')
      await new Promise<void>((resolve) => setTimeout(resolve, 50))
    }
  }
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.unsubscribeWork()
    this.work.dispose()
    this.unsubscribe?.()
    this.unsubscribe = null
    for (const timer of this.recovery.values()) clearTimeout(timer)
    this.recovery.clear()
    this.watched.clear()
  }

  private release(key: string, recoverable = false): void {
    const timer = this.recovery.get(key)
    if (recoverable && this.watched.has(key)) {
      if (timer) return
      const oldest = this.recovery.keys().next().value
      if (oldest && this.recovery.size >= MAX_RECOVERABLE) this.release(oldest)
      const expiry = setTimeout(() => this.release(key), RECOVERY_MS)
      expiry.unref()
      this.recovery.set(key, expiry)
      return
    }
    if (timer) clearTimeout(timer)
    this.recovery.delete(key)
    this.watched.delete(key)
  }

  /** Drop native continuity, including disk-only sessions. Visible transcripts remain in workspace state. */
  async forgetAffairSessions(affairId: string): Promise<void> {
    const bridge = this.deps.bridge()
    if (!bridge) throw Error('Agent 服务未就绪，无法清除旧 Bot 的原生会话')
    await Promise.all(affairSessionIds(affairId).map((id) => bridge.closeConversation(id)))
  }

  async changeRole<T>(ownerId: string, commit: () => Promise<T>): Promise<T> {
    const bridge = this.deps.bridge()
    if (!bridge) throw Error('Agent 服务未就绪，无法清除原角色的会话')
    const { items, errors } = await this.deps.affairs.list()
    if (errors.length) throw Error(errors.join('；'))
    const ids = [ownerDeskConversation(ownerId)]
    for (const affair of items) {
      if (affair.ownerId !== ownerId) continue
      ids.push('owner-' + affair.id + '-main', 'owner-' + affair.id + '-chat')
    }
    return bridge.withClosedOwnerSessions(ids, commit)
  }

  async forgetOwnerSessions<T>(ownerId: string, commit: () => Promise<T>): Promise<T> {
    const { items, errors } = await this.deps.affairs.list()
    if (errors.length) throw Error(errors.join('；'))
    const bridge = this.deps.bridge()
    if (!bridge) throw Error('Agent 服务未就绪，无法清除主聊天会话')
    const ids = [ownerDeskConversation(ownerId)]
    for (const affair of items)
      if (affair.ownerId === ownerId) ids.push(...affairSessionIds(affair.id))
    return bridge.withClosedOwnerSessions(ids, commit)
  }

  private async loadKinds() {
    try {
      const handle = await open(this.deps.sessionsFile, constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        this.kinds = sessionsSchema.parse(JSON.parse(await handle.readFile('utf8'))).kinds
      } finally {
        await handle.close()
      }
    } catch {
      this.kinds = {}
    }
  }
  private async storeKinds() {
    const file = this.deps.sessionsFile
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    const tmp = join(dirname(file), '.owner-sessions-' + randomUUID() + '.tmp')
    await writeFile(tmp, JSON.stringify({ version: 1, kinds: this.kinds }), {
      flag: 'wx',
      mode: 0o600,
    })
    try {
      await rename(tmp, file)
    } finally {
      await unlink(tmp).catch(() => {})
    }
  }
  /** The runtime a session already used: recorded here, or (older affairs) on the affair. */
  private knownKind(a: Affair, mode: string, id: string): OwnerAgentKind | undefined {
    if (this.kinds[id]) return this.kinds[id]
    const r = a.research
    const kind = mode === 'main' ? r?.owner?.agent : r?.workers?.find((w) => w.key === mode)?.agent
    return kindSchema.safeParse(kind).data
  }

  private notifyAffair(id: string) {
    if (this.disposed) return
    const window = this.deps.window()
    if (window && !window.isDestroyed())
      window.webContents.send(ownerDirectoryIpcEvents.changed, id)
  }
  private broadcastState() {
    const window = this.deps.window()
    if (window && !window.isDestroyed())
      window.webContents.send(ownerRuntimeIpcEvents.state, this.work.snapshot())
  }
  /** Accept only the first final reply for this exact outstanding run. */
  private watch(bridge: AgentBridge) {
    if (this.unsubscribe) return
    this.unsubscribe = bridge.onRuntimeEvent((event: AgentRuntimeEvent) => {
      if (!event.runId || (event.type !== 'complete' && event.type !== 'error')) return
      const key = event.conversationId + '\0' + event.runId
      const entry = this.watched.get(key)
      if (!entry) return
      if (event.type === 'error') return this.release(key)
      if (entry.reply !== undefined) return
      const result =
        event.data && typeof event.data === 'object'
          ? (event.data as { result?: unknown }).result
          : null
      entry.reply = typeof result === 'string' ? result : ''
    })
  }

  private port(): OwnerWorkPort {
    const call: typeof invokeTrustedLocally = (contract, ...args) => {
      if (this.disposed) throw Error('Bot 运行时已停止')
      return invokeTrustedLocally(contract, ...args)
    }
    const bridge = () => {
      if (this.disposed) throw Error('Bot 运行时已停止')
      const b = this.deps.bridge()
      if (!b) throw Error('Agent 服务未就绪')
      this.watch(b)
      return b
    }
    return {
      affair: (id) => this.cache.get(id),
      accept: (a) => {
        this.cache.set(a.id, a)
        this.notifyAffair(a.id)
        return a
      },
      unacknowledged: (_candidate, cause) => {
        console.warn('[OwnerRuntime] 事务保存未确认', String(cause))
        void this.reload().catch(() => {})
      },
      // Records without a directory predate Owner directories and are never advanced here.
      saveLocal: () => false,
      reload: () => this.reload(),
      ownerActive: (ownerId) => !this.disabled.has(ownerId),
      memoryChanged: () => {},
      ownerDirectories: {
        save: (a, revision) => call(ownerDirectoryIpc.save, a, revision),
        confirm: (id, revision) => call(ownerDirectoryIpc.confirm, id, revision),
        amend: (id, revision, accept) => call(ownerDirectoryIpc.amend, id, revision, accept),
      },
      ownerSources: {
        list: (...a) => call(ownerSourceIpc.list, ...a),
        find: (...a) => call(ownerSourceIpc.find, ...a),
        excerpt: (...a) => call(ownerSourceIpc.excerpt, ...a),
        fileExcerpt: (...a) => call(ownerSourceIpc.fileExcerpt, ...a),
        requestFile: (...a) => call(ownerSourceIpc.requestFile, ...a),
        grantFile: (...a) => call(ownerSourceIpc.grantFile, ...a),
      },
      ownerResearch: {
        findPaths: (...a) => call(ownerResearchIpc.findPaths, ...a),
        readFile: (...a) => call(ownerResearchIpc.readFile, ...a),
      },
      ownerWeb: {
        status: (...a) => call(ownerWebIpc.status, ...a),
        search: (...a) => call(ownerWebIpc.search, ...a),
        fetch: (...a) => call(ownerWebIpc.fetch, ...a),
        more: (...a) => call(ownerWebIpc.more, ...a),
      },
      planningDefaults: async (ownerId) =>
        planningDefaults(
          await call(ownerPreferencesIpc.get),
          ownerId ? (await this.deps.profiles.get(ownerId))?.affairOverride : undefined,
        ),
      ownerMemory: {
        propose: (...a) => call(ownerMemoryIpc.propose, ...a),
      },
      agent: {
        conversation: (a, mode) => 'owner-' + a.id + '-' + mode,
        prepare: async (a, mode) => {
          const id = 'owner-' + a.id + '-' + mode
          const known = this.knownKind(a, mode, id)
          if (known) {
            this.kinds[id] = known
            return { id }
          }
          const type = mode === 'main' || mode === 'chat' ? 'coordinate' : 'research'
          const choice = await call(
            ownerResearchIpc.selectAgent,
            type,
            a.agentPins?.[type] ?? null,
            a.ownerId ?? undefined,
          )
          if (!choice.ok) throw Error('没有可用的 Agent：' + choice.error)
          this.kinds[id] = choice.kind
          await this.storeKinds()
          return { id, created: choice.kind, why: choice.reason }
        },
        busy: (id) => {
          const b = this.deps.bridge()
          return !!b && b.isBusy(id)
        },
        send: async (id, text, title, pausedAt, externalInput) => {
          const b = bridge()
          if (b.isBusy(id)) return { status: 'ignored', reason: 'busy' }
          const kind = this.kinds[id] ?? 'codex'
          const runId = 'run-' + randomUUID()
          const key = id + '\0' + runId
          this.watched.set(key, {})
          try {
            const parsed = parseOwnerConversation(id)
            const affair = parsed ? await this.deps.affairs.read(parsed.affairId) : null
            const session = affair?.ownerId
              ? { ownerId: affair.ownerId, affairId: affair.id }
              : undefined
            const coordinator = parsed?.mode === 'main' || parsed?.mode === 'chat'
            const notes =
              session && coordinator ? await this.deps.identity.notes(session, text, id) : null
            const worker = parsed && /^[a-z]$/.test(parsed.mode) ? affair : null
            const writable =
              worker?.ownerId &&
              worker.confirmed &&
              worker.directory &&
              !worker.directory.error &&
              !worker.paused &&
              kind !== 'agy'
            const project = writable
              ? await this.deps.profiles.deskPath(worker.ownerId!)
              : undefined
            const tools = writable
              ? workerEditorTools
              : coordinator && session && kind !== 'agy'
                ? OWNER_MEMORY_TOOLS
                : []
            // A question begun while paused may run. An earlier turn cannot start across a pause.
            if (
              affair &&
              (affair.paused?.at !== pausedAt ||
                (this.cache.get(affair.id) ?? affair).paused?.at !== pausedAt)
            )
              throw Error('交办暂停状态已变化')
            if (this.disposed) throw Error('Bot 运行时已停止')
            await b.startStudioRun({
              conversationId: id,
              title,
              text: writable
                ? text +
                  '\n本轮可写目录：' +
                  [
                    worker.directory!.path,
                    ...(worker.writableSubdirs ?? []).map((dir) => join(project!, dir)),
                  ].join('、') +
                  '。项目子目录使用绝对路径。'
                : text,
              origin: 'owner',
              context: {
                runId,
                runtimeBinding:
                  kind === 'agy' ? { kind: 'acp', implementationId: 'agy' } : { kind },
                ownerSession: session,
                // Only questions saved by converse. Exclude synthesized user-labelled decisions and amendments.
                reviewUserMessages: affair?.research?.chat
                  .filter((m) => m.who === '你' && m.questionId)
                  .slice(-3)
                  .map((m) => m.text),
                ownerNotes: notes ?? undefined,
                ...(writable
                  ? {
                      ownerExecutionId: worker.ownerId!,
                      ownerExternalInput: externalInput,
                      workspaceRef: { kind: 'local' as const, path: worker.directory!.path },
                    }
                  : {}),
                allowedTools: tools.map((name) => 'mcp__cclink_studio__' + name),
                disableBuiltinTools: true,
              },
            })
            return { status: 'accepted', runId, memoryUsed: notes?.used }
          } catch (e) {
            this.release(key)
            return { status: 'failed', error: e instanceof Error ? e.message : String(e) }
          }
        },
        getStatus: async (id) => ({ busy: bridge().isBusy(id) }),
        getRunStatus: async (id, runId) => {
          const state = bridge().getRunStatus(id, runId)
          if (state && TERMINAL.has(state.status) && state.status !== 'succeeded')
            this.release(id + '\0' + runId)
          return state
        },
        releaseReceipt: (id, runId, recoverable) => this.release(id + '\0' + runId, recoverable),
        replies: (id, runId, worker) => {
          const key = id + '\0' + runId
          const entry = this.watched.get(key)
          if (entry?.reply !== undefined) {
            if (!worker) this.release(key)
            return [entry.reply]
          }
          const run = this.deps.bridge()?.getRunStatus(id, runId)
          // A success can precede its complete event. Older runs have no local reply.
          if (!run || !TERMINAL.has(run.status)) return null
          if (entry && run.status === 'succeeded') return null
          this.release(key)
          return []
        },
      },
    }
  }

  /** Renderer commands. Each waits for the runtime's caches before it acts. */
  register(guard: TrustedRendererGuard): void {
    const w = this.work
    const r = <T>(fn: () => Promise<T>) => this.ready().then(fn)
    const current = (id: string) => {
      const a = this.cache.get(id)
      if (!a) throw Error('事务不存在')
      return a
    }
    registerTrustedIpcContract(ownerRuntimeIpc.snapshot, guard, async () => w.snapshot())
    registerTrustedIpcContract(ownerRuntimeIpc.converse, guard, (_e, id, text, retryId) =>
      r(() => w.converse(id, text, retryId ?? undefined)),
    )
    registerTrustedIpcContract(ownerRuntimeIpc.research, guard, (_e, id, reassign, partial) =>
      r(() => w.research(id, reassign, partial)),
    )
    registerTrustedIpcContract(
      ownerRuntimeIpc.confirmResearch,
      guard,
      (_e, id, version?: PlanVersion) =>
        r(async () => {
          await w.confirmResearch(current(id), version)
        }),
    )
    registerTrustedIpcContract(ownerRuntimeIpc.grantSkip, guard, (_e, id, skip) =>
      r(() => w.grantSkip(id, skip)),
    )
    registerTrustedIpcContract(ownerRuntimeIpc.declineSkip, guard, (_e, id, skip) =>
      r(() => w.declineSkip(id, skip)),
    )
    registerTrustedIpcContract(ownerRuntimeIpc.proposeSources, guard, (_e, id) =>
      r(() => w.proposeSources(id)),
    )
    registerTrustedIpcContract(
      ownerRuntimeIpc.withdrawProposal,
      guard,
      (_e, id, version?: PlanVersion) => r(() => w.withdrawProposal(id, version)),
    )
    registerTrustedIpcContract(
      ownerRuntimeIpc.confirmAmendment,
      guard,
      (_e, id, version?: PlanVersion) => r(() => w.confirmAmendment(id, version)),
    )
    registerTrustedIpcContract(ownerRuntimeIpc.deliverPartial, guard, (_e, id) =>
      r(() => w.deliverPartial(id)),
    )
    registerTrustedIpcContract(ownerRuntimeIpc.continueSameSources, guard, (_e, id) =>
      r(() => w.continueSameSources(id)),
    )
    registerTrustedIpcContract(ownerRuntimeIpc.withdrawStep, guard, async (_e, decision) => {
      w.withdrawStep(decision)
    })
    registerTrustedIpcContract(ownerRuntimeIpc.dispatchNow, guard, async (_e, decision) => {
      w.dispatchNow(decision)
    })
  }
}

export { sessionTitle }
