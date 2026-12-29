import { basename, join } from 'node:path'
import { capabilityId } from '../../shared/custom-capability/capability-schema'
import { executionRoot, projectIdentity } from '../agent-core/tools/workspace-identity'
import type { SessionWorktreeRegistry } from './session-worktrees'
import type { ToolExecutionContext } from '../agent-core/tools/types'
import { isLocalProjectRun } from '../agent-core/tools/run-access'
import { randomUUID } from 'node:crypto'
import { handoffKindOf, ordinaryAgentChat } from '../../shared/agent-handoff'
import type { AgentOpenSessionHarness } from '../../shared/ipc/agent-session-open'
import type { AgentRuntimeRunRecord } from '../../shared/agent-protocol'
import type { SessionListResponse } from '../../shared/ipc/agent-session-view'
import type { AgentRuntimeStateStore } from '../agent/agent-runtime-state-store'
import type { AgentBridge } from '../agent/agent-bridge'
import type { LocalWaitLease, SessionOpenCoordinator } from '../agent/session-open-coordinator'
import type { RunReservation } from './collaboration'
import type { DelegationRecords } from './records'
import {
  DelegationRefusal,
  followSubmitted,
  formatSnapshot,
  sessionIds,
  turnStatus,
  waitForSessions,
  watchFailure,
  type DelegatedSessionStatus,
  type WaitOptions,
} from './delegation'

export function localCaller(context?: ToolExecutionContext, registry?: SessionWorktreeRegistry) {
  const ws = context?.trustedWorkspace
  if (
    !context?.agentBackend ||
    !context.agentRunId ||
    !context.conversationId ||
    !ordinaryAgentChat(context.conversationId) ||
    !isLocalProjectRun(context) ||
    ws?.kind !== 'local' ||
    !ws.rootPath ||
    !ws.workspaceKey ||
    (context.workspaceKey !== undefined && context.workspaceKey !== ws.workspaceKey) ||
    (registry?.isBound(context.conversationId)
      ? ws.execution !== 'session-worktree' ||
        !registry.matches(context.conversationId, ws.workspaceKey, ws.rootPath)
      : ws.execution === 'capability-definition'
        ? !capabilityId.safeParse(basename(ws.rootPath)).success ||
          ws.rootPath !==
            join(ws.workspaceKey, '.cclink-studio', 'capabilities', basename(ws.rootPath))
        : ws.rootPath !== ws.workspaceKey || !!ws.execution)
  )
    return
  return {
    path: projectIdentity(ws),
    cwd: executionRoot(ws),
    id: context.conversationId,
    runId: context.agentRunId,
    signal: context.abortSignal,
  }
}
export interface LocalCaller {
  id: string
  runId: string
  path: string
  cwd?: string
  signal?: AbortSignal
}
function meta(sessionId: string, workspacePath: string, harness = '') {
  return { sessionId, workspacePath, machineId: 'local', machineName: '本机', harness }
}
type Summary = SessionListResponse['sessions'][number]
export interface LocalSessionListItem {
  sessionId: string
  title: string
  harness: string
  status: DelegatedSessionStatus | 'idle'
  busy: boolean
  parentSessionId?: string
  isSelf: boolean
  isWorktree: boolean
  addressable: boolean
  reason?: string
  updatedAt: number
}

export function localTurnStatus(
  run: AgentRuntimeRunRecord,
  waiting?: Summary['waiting'],
): DelegatedSessionStatus {
  if (run.status === 'running' || run.status === 'cancelling') return waiting ?? 'running'
  return turnStatus(
    run.status === 'succeeded'
      ? 'completed'
      : run.status === 'cancelled' || run.errorCode === 'runtime_owner_lost'
        ? 'interrupted'
        : run.status,
    'local',
  )
}

// Only sessions without runtime evidence may fall back to the local index.
export function localOwnership(state: AgentRuntimeStateStore, id: string, path: string) {
  if (!ordinaryAgentChat(id)) return false
  const last = state.latestRunId(id)
  const session = state.getSession(id)
  if (!last && !session) return undefined
  return (
    (!last || state.getRun(id, last)?.workspaceKey === path) &&
    (!session || session.workspaceKey === path)
  )
}

export class LocalDelegation {
  caller(context?: ToolExecutionContext) {
    return localCaller(context, this.open.worktrees)
  }
  private cwd(id: string, root: string) {
    return this.open.worktrees?.isBound(id) ? this.open.worktrees.treeFor(id, root)?.path : root
  }
  private scoped(c: LocalCaller) {
    const signal = this.open.localSignal
    return { ...c, signal: c.signal ? AbortSignal.any([c.signal, signal]) : signal }
  }
  private sending = new Set<string>()
  constructor(
    readonly records: DelegationRecords,
    private readonly state: AgentRuntimeStateStore,
    private readonly open: SessionOpenCoordinator,
    private readonly bridge: () => AgentBridge | null,
  ) {}
  // Backends can discover the catalog before a run exists. Never advertise it
  // against a conflicting binding, and require a live turn for every execution.
  matchesCaller(c: LocalCaller, phase: 'inventory' | 'execute') {
    if ((c.cwd ?? c.path) !== this.cwd(c.id, c.path)) return false
    const run = this.state.getActiveRun(c.id)
    if (phase === 'inventory' && !run && !this.latest(c.id) && !this.state.getSession(c.id))
      return !c.signal?.aborted && ordinaryAgentChat(c.id)
    return (
      !c.signal?.aborted &&
      ordinaryAgentChat(c.id) &&
      run?.runId === c.runId &&
      run.status === 'running' &&
      run.workspaceKey === c.path
    )
  }
  check(c: LocalCaller) {
    c.signal?.throwIfAborted()
    if (!this.matchesCaller(c, 'execute'))
      throw new DelegationRefusal('source', '发起会话或本轮项目授权已变化')
  }
  private latest(id: string) {
    const runId = this.state.latestRunId(id)
    return runId ? this.state.getRun(id, runId) : null
  }
  private async owned(ids: readonly string[], path: string) {
    const candidates = [...new Set(ids.filter(ordinaryAgentChat))]
    const missing = candidates.filter((id) => localOwnership(this.state, id, path) === undefined)
    const indexed = missing.length
      ? await this.open.indexed(path, missing).catch(() => new Set<string>())
      : new Set<string>()
    return new Set(
      candidates.filter((id) => localOwnership(this.state, id, path) ?? indexed.has(id)),
    )
  }
  private verifyView(
    run: AgentRuntimeRunRecord | null,
    view: Pick<Summary, 'lastRunId' | 'runtimeBinding'>,
  ) {
    if (run && view.lastRunId && view.lastRunId !== run.runId)
      throw new DelegationRefusal('stale', '目标会话轮次已变化，请核对')
    const harness = handoffKindOf(view.runtimeBinding)
    if (!harness) throw new DelegationRefusal('unavailable', '目标 AI 已停用')
    return harness
  }
  async list(c: LocalCaller) {
    c = this.scoped(c)
    this.check(c)
    const rows = await this.open.list(c.path, c.id)
    this.check(c)
    await this.records.load()
    const owned = await this.owned(
      rows.map((row) => row.sessionId),
      c.path,
    )
    const sessions: LocalSessionListItem[] = []
    const seen = new Set<string>()
    for (const row of rows.sort(
      (a, b) => b.updatedAt - a.updatedAt || a.sessionId.localeCompare(b.sessionId),
    )) {
      const id = row.sessionId
      if (!owned.has(id) || seen.has(id)) continue
      seen.add(id)
      if (seen.size > 200) break
      const parent = await this.records.parentOf(id)
      const run = this.latest(id)
      let reason: string | undefined
      try {
        if (c.id === id) throw new DelegationRefusal('cycle', '不能以自己为目标')
        this.verifyView(run, row)
      } catch (error) {
        if (!(error instanceof DelegationRefusal)) throw error
        reason = error.reason
      }
      sessions.push({
        sessionId: id,
        title: Array.from(row.title.replace(/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, ''))
          .slice(0, 80)
          .join(''),
        harness: handoffKindOf(row.runtimeBinding) ?? '',
        status: run ? localTurnStatus(run, row.waiting) : 'idle',
        busy: row.busy || this.sending.has(id) || this.state.hasActiveRuns(id),
        ...(parent && owned.has(parent) ? { parentSessionId: parent } : {}),
        isSelf: id === c.id,
        isWorktree: !!this.open.worktrees?.isBound(id),
        addressable: !reason,
        ...(reason ? { reason } : {}),
        updatedAt: row.updatedAt,
      })
    }
    this.check(c)
    return { sessions, truncated: seen.size > 200 }
  }
  private async requireOwned(c: LocalCaller, id: string) {
    if (!(await this.owned([id], c.path)).has(id))
      throw new DelegationRefusal('workspace', '无法核验同一项目的目标会话')
    this.check(c)
  }
  private async target(c: LocalCaller, id: string, interrupt = false, expected?: string | null) {
    this.check(c)
    await this.records.assertPeer(c.id, id)
    await this.requireOwned(c, id)
    if (interrupt) await this.records.assertInterruptTarget(c.id, id)
    const runId = this.state.latestRunId(id)
    this.checkTurn(id, expected)
    const view = await this.open.inspect(id, c.path, c.id).catch((error) => {
      this.checkTurn(id, expected)
      throw error
    })
    this.check(c)
    this.checkTurn(id, expected)
    if (!view)
      throw new DelegationRefusal('unavailable', '目标已关闭、已归档或不属于本项目普通用户会话')
    // A restored session or a changed draft index need not advance the run id.
    await this.requireOwned(c, id)
    if (expected !== undefined && this.expected(c, id) !== undefined && view.lastRunId !== expected)
      throw new DelegationRefusal('stale', '子会话已进入下一轮，请打开会话核对')
    if (this.state.latestRunId(id) !== runId) {
      this.checkTurn(id, expected)
      throw new DelegationRefusal('stale', '目标会话轮次已变化，请核对')
    }
    const run = this.latest(id)
    return { view, run, harness: this.verifyView(run, view) }
  }
  expected(c: LocalCaller, id: string) {
    return this.open.wake.resumptions.expected(c.id, c.runId, id)
  }
  private checkTurn(id: string, expected?: string | null) {
    if (expected !== undefined && (this.state.latestRunId(id) ?? null) !== expected)
      throw new DelegationRefusal('stale', '子会话已进入下一轮，请打开会话核对')
  }
  async read(
    c: LocalCaller,
    id: string,
    expected: string | null | undefined = this.expected(c, id),
    consume: boolean | 'defer' = true,
  ) {
    c = this.scoped(c)
    const { view, run, harness } = await this.target(c, id, false, expected)
    this.check(c)
    this.checkTurn(id, expected)
    const snapshot = this.snapshot(c, id, { view, run, harness })
    this.checkTurn(id, expected)
    if (consume === true) this.open.wake.read(c.id, id, run?.runId, snapshot.status)
    else if (consume === false && run) this.open.wake.status(id, run.runId, snapshot.status)
    return snapshot
  }
  private snapshot(
    c: LocalCaller,
    id: string,
    { view, run, harness }: Awaited<ReturnType<LocalDelegation['target']>>,
  ) {
    const active = run?.status === 'running' || run?.status === 'cancelling'
    const status = run ? localTurnStatus(run, view.waiting) : 'unknown'
    return formatSnapshot(meta(id, c.path, harness), {
      status,
      link: 'local',
      ...this.open.worktrees?.turnFacts(id, c.path, run?.runId),
      turnCount: view.turnCount,
      ...(active ? { activeTurnId: run.runId } : {}),
      ...(active && view.waiting
        ? { actionHint: '请用户前往子会话处理，发起会话不能代为审批或回答。' }
        : { reply: view.reply }),
      ...(run?.errorMessage ? { error: run.errorMessage } : {}),
    })
  }
  async watch(
    c: LocalCaller,
    input: { sessionIds: string[]; mode?: 'all' | 'each'; unwatch?: boolean },
  ) {
    c = this.scoped(c)
    this.check(c)
    const ids = sessionIds(input.sessionIds)
    if (input.unwatch) {
      const unwatched = await this.open.wake.unwatch(c, ids, () => this.check(c))
      return { registered: 0, unwatched, sessions: [] }
    }
    const initial = ids.map((id) => this.latest(id))
    const targets = await Promise.all(ids.map((id) => this.target(c, id)))
    // A view fetched before a sibling finished can still contain partial text.
    // Refresh each such view at most once, never following a replacement turn.
    const refresh = new Set(
      initial.flatMap((run, i) => (run && localTurnStatus(run) === 'running' ? [i] : [])),
    )
    let owned = await this.owned(ids, c.path)
    while (refresh.size) {
      const ended = [...refresh].filter((i) => {
        const run = this.latest(ids[i])
        return run && run.runId === initial[i]?.runId && localTurnStatus(run) !== 'running'
      })
      if (!ended.length) break
      await Promise.all(
        ended.map(async (i) => {
          refresh.delete(i)
          targets[i] = await this.target(c, ids[i])
        }),
      )
      owned = await this.owned(ids, c.path)
    }
    const validate = () => {
      this.check(c)
      ids.forEach((id, index) => {
        const run = this.latest(id)
        if (
          !owned.has(id) ||
          (run && run.workspaceKey !== c.path) ||
          (this.state.getSession(id)?.workspaceKey ?? c.path) !== c.path
        )
          throw new DelegationRefusal('workspace', '目标不属于当前项目')
        if (initial[index]?.runId !== run?.runId || targets[index].run?.runId !== run?.runId)
          throw new DelegationRefusal('stale', '目标会话状态已变化，请重新核对')
      })
    }
    validate()
    const running: { child: string; turn: string }[] = []
    const finished: { child: string; turn: string; status: DelegatedSessionStatus }[] = []
    const sessions = targets.map((target, index) => {
      const id = ids[index]
      const run = target.run
      const snapshot = this.snapshot(c, id, target)
      if (snapshot.activeTurnId) running.push({ child: id, turn: snapshot.activeTurnId })
      else if (run) finished.push({ child: id, turn: run.runId, status: snapshot.status })
      return run ? snapshot : { ...snapshot, status: 'idle' as const }
    })
    const result = running.length
      ? await this.open.wake.observe(c, running, input.mode ?? 'all', finished, validate)
      : { registered: 0 }
    // Returning a terminal snapshot is a read. Only consume after the whole
    // request succeeds, so a rejected overlap leaves the original group intact.
    for (const { child, turn, status } of finished) this.open.wake.read(c.id, child, turn, status)
    return { ...result, sessions }
  }
  private waitTarget(c: LocalCaller, id: string, turn: string | null) {
    return turn &&
      ordinaryAgentChat(id) &&
      this.state.getRun(id, turn)?.workspaceKey === c.path &&
      (this.state.getSession(id)?.workspaceKey ?? c.path) === c.path
      ? { id, turn }
      : undefined
  }
  async wait(caller: LocalCaller, ids: string[], options: WaitOptions) {
    const c = this.scoped(caller)
    this.check(c)
    const turns = new Map(
      sessionIds(ids).map((id) => {
        const expected = this.expected(c, id)
        this.checkTurn(id, expected)
        return [id, expected ?? this.state.latestRunId(id) ?? null] as const
      }),
    )
    const bound = [...turns.keys()].filter((id) => this.expected(c, id) !== undefined)
    const targets = [...turns].flatMap(([id, turn]) => this.waitTarget(c, id, turn) ?? [])
    const lease = this.open.reserveWait({ id: c.id, turn: c.runId }, targets, c.signal)
    try {
      const snapshots = await this.waitReserved(c, turns, options, lease, bound.length > 0)
      // A takeover can cancel an outstanding inspect, or a sibling can
      // finish after this member has already returned its terminal snapshot.
      if (bound.length) {
        this.check(c)
        for (const id of bound) this.checkTurn(id, turns.get(id))
        // Commit reads only once the entire bound batch can be returned.
        for (const { sessionId, status } of snapshots)
          this.open.wake.read(c.id, sessionId, turns.get(sessionId) ?? undefined, status)
      }
      return snapshots
    } finally {
      lease.release()
    }
  }
  private waitReserved(
    c: LocalCaller,
    turns: Map<string, string | null>,
    options: WaitOptions,
    lease: LocalWaitLease,
    deferConsumption = false,
  ) {
    return waitForSessions(
      [...turns.keys()].map((id) => meta(id, c.path)),
      { ...options, signal: lease.signal },
      {
        local: true,
        // A stale bound member must fail the whole wait, even in a batch.
        // Preserve partial results for unrelated unavailable sessions.
        errorCode: (error) => {
          if (
            error instanceof DelegationRefusal &&
            error.reason === 'stale' &&
            [...turns.keys()].some((id) => this.expected(c, id) !== undefined)
          )
            throw error
          return undefined
        },
        takeoverSignal: lease.takeoverSignal,
        read: ({ sessionId }, signal) => {
          // An indexed draft has no turn to reserve yet. Preserve wait's
          // polling behavior, then bind once, before inspecting its first run.
          if (turns.get(sessionId) === null) {
            const node = this.waitTarget(c, sessionId, this.state.latestRunId(sessionId) ?? null)
            if (node) {
              lease.bind(node)
              turns.set(sessionId, node.turn)
            }
          }
          return this.read(
            { ...c, signal },
            sessionId,
            turns.get(sessionId),
            deferConsumption ? 'defer' : true,
          )
        },
        subscribe: (notify) => this.open.subscribe(notify),
        settle: lease.settle,
      },
    )
  }
  async interrupt(c: LocalCaller, id: string) {
    c = this.scoped(c)
    this.check(c)
    const { run } = await this.target(c, id, true)
    this.check(c)
    if (run && (run.status === 'running' || run.status === 'cancelling')) {
      const result = await this.bridge()?.abort(id, run.runId)
      // A natural completion can win the race with abort. Only a confirmed
      // snapshot for the requested turn consumes its wake.
      if (
        !result?.accepted &&
        (!result?.run || result.run.status === 'running' || result.run.status === 'cancelling')
      )
        throw Error(result?.error ?? '中断未确认')
    }
    return this.read(c, id, run?.runId)
  }
  async submit(
    caller: LocalCaller,
    input: WaitOptions & { watch?: boolean } & (
        | {
            task: string
            harness?: AgentOpenSessionHarness
            reuseSession?: boolean
            worktree?: string
            base?: string
          }
        | { sessionId: string; message: string }
      ),
  ) {
    const c = this.scoped(caller)
    this.check(c)
    const turn = 'run-' + randomUUID()
    const text = 'task' in input ? input.task : input.message
    let id = 'sessionId' in input ? input.sessionId : ''
    let harness = 'task' in input ? (input.harness ?? 'codex') : ''
    const worktree = 'task' in input ? input.worktree : undefined
    if (
      'task' in input &&
      ((input.base !== undefined && !worktree) || (worktree !== undefined && input.reuseSession))
    )
      throw new DelegationRefusal(
        'worktree',
        'base 需要 worktree，独立目录不能与 reuseSession 同用',
      )
    let warning: string | undefined
    if ('task' in input && input.reuseSession) {
      for (const candidate of await this.records.children(c.id)) {
        const target = await this.target(c, candidate).catch(() => null)
        if (
          target &&
          this.cwd(candidate, c.path) === (c.cwd ?? c.path) &&
          !target.view.busy &&
          !this.state.hasActiveRuns(candidate) &&
          target.harness === (harness === 'antigravity' ? 'agy' : harness)
        ) {
          id = candidate
          break
        }
      }
    }
    const creating = !id
    if (creating) await this.records.assertNewChild(c.id)
    this.check(c)
    let rollback: (() => Promise<void> | void) | undefined
    let slot: RunReservation | undefined
    let reserved = false
    let lease: LocalWaitLease | undefined
    const from = { id: c.id, turn: c.runId }
    const prepare = async (child: string, runId: string, busy = false) => {
      id = child
      this.check(c)
      const active = this.state.getActiveRun(id)
      if (active && this.open.waits.waitsFor({ id, turn: active.runId }, from))
        throw new DelegationRefusal('busy', '对方正在等你，请直接结束本轮并给出结论。')
      if (busy || this.sending.has(id) || active) {
        throw new DelegationRefusal('busy', '目标会话正忙，请稍后追问')
      }
      if (input.wait !== false) lease = this.open.reserveWait(from, [{ id, turn: runId }], c.signal)
      this.sending.add(id)
      reserved = true
      if (creating) rollback = await this.records.reserve({ parent: c.id, child: id, turn: runId })
      else
        slot = this.open.wake.guard.reserveFor(c, {
          target: id,
          turn: runId,
          advance: this.records.isCreatedDescendant(c.id, id) ? undefined : 'reverse-send',
        })
      this.check(c)
    }
    try {
      if (id) {
        const target = await this.target(c, id)
        harness = target.harness
        await prepare(id, turn, target.view.busy)
        const { runtimeBinding, configuration, modelId, skills, continuity } = target.view
        await this.open.startLocalRun(
          id,
          c.path,
          text,
          {
            runId: turn,
            runtimeBinding,
            configuration,
            modelId,
            skills,
            continuity,
            assertSessionSource: () => {
              this.check(c)
              if (this.state.latestRunId(id) !== target.run?.runId)
                throw new DelegationRefusal('stale', '目标会话轮次已变化，请核对')
            },
          },
          { kind: 'delegation', from: c.id },
          '会话委派',
        )
        slot?.confirm()
        if ('sessionId' in input) this.open.wake.resumptions.submitted(c.id, c.runId, id, turn)
      } else {
        const created = await this.open.requestOpenSession(
          {
            workspaceKind: 'local',
            workspaceKey: c.path,
            sourceConversationId: c.id,
            prompt: text,
            send: true,
            focus: false,
            harness: 'task' in input ? (input.harness ?? 'codex') : 'codex',
            title: text.split('\n')[0].slice(0, 64),
          },
          {
            runId: turn,
            prepare,
            check: () => this.check(c),
            ...(worktree !== undefined || this.open.worktrees?.isBound(c.id)
              ? {
                  withBinding: async (requestId, open) => {
                    const registry = this.open.worktrees
                    if (!registry) throw new DelegationRefusal('worktree', '独立目录登记服务不可用')
                    if (worktree !== undefined) {
                      const created = await registry.create(
                        {
                          sourceId: c.id,
                          projectRoot: c.path,
                          requestId,
                          worktree,
                          base: 'task' in input ? input.base : undefined,
                        },
                        open,
                      )
                      warning = created.warning
                      return created.result
                    }
                    const child = 'agent-' + requestId
                    const inherited = await registry.inherit(c.id, child, c.path)
                    if (inherited.kind !== 'bound' || inherited.cwd !== c.cwd)
                      throw new DelegationRefusal('worktree', '发起会话独立目录已变化')
                    const result = await open()
                    if (
                      !result.ok &&
                      !result.mode &&
                      !result.sessionId &&
                      result.requestId === requestId
                    ) {
                      if (result.code === 'NO_WORKSPACE')
                        await registry.releaseInherited(child, c.path)
                      else if (result.code === 'CREATE_FAILED')
                        await registry.rollbackDraft(child, c.path, c.id)
                    }
                    return result
                  },
                }
              : {}),
          },
        )
        if (!created.ok || !id) throw Error(created.message ?? '委派启动失败')
      }
    } catch (error) {
      lease?.release()
      slot?.release()
      await rollback?.()
      throw error
    } finally {
      if (reserved) this.sending.delete(id)
    }
    try {
      const watchError =
        input.watch === false
          ? undefined
          : c.signal?.aborted
            ? 'unavailable'
            : lease?.takeoverSignal(id).aborted
              ? 'stale'
              : await this.open.wake.track(c, id, turn, 'local').then(() => undefined, watchFailure)
      if (watchError) lease?.release()
      const cwd = this.cwd(id, c.path)
      const parallel = this.state
        .activeRuns()
        .filter((r) => r.workspaceKey === c.path)
        .map((r) => r.conversationId)
        .filter(
          (other) =>
            other !== id && ordinaryAgentChat(other) && cwd && this.cwd(other, c.path) === cwd,
        )
      const result = await followSubmitted(
        meta(id, c.path, harness),
        input,
        () => this.read(c, id, turn, false),
        () => this.waitReserved(c, new Map([[id, turn]]), input, lease!),
        true,
        watchError,
      )
      const tree = result.worktree ?? this.open.worktrees?.treeFor(id, c.path)
      const warnings = [
        warning,
        result.warning,
        tree &&
          '独立目录仅分开工作文件。完全访问或自动档获机器访问授权时没有强隔离，外部 MCP 不受目录限制。',
        parallel.length ? '同项目还有其他会话正在运行，请注意并行修改冲突。' : undefined,
      ]
        .filter(Boolean)
        .join('')
      return {
        ...result,
        ...(tree ? { worktree: tree } : {}),
        ...(parallel.length ? { parallelSessions: parallel } : {}),
        ...(warnings ? { warning: warnings } : {}),
      }
    } finally {
      lease?.release()
    }
  }
}
