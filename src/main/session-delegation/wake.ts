import { RestartResume, displayTurn } from './restart-resume'
import { randomUUID } from 'node:crypto'
import type { PermissionEvent, PendingPermission } from '../mcp/permission'
import { CollaborationGuard, remoteNode, type Initiator, WAITING_GRACE_MS } from './collaboration'
import { localTurnStatus } from './local'
import { ordinaryAgentChat } from '../../shared/agent-handoff'
import type { AgentRuntimeRunRecord } from '../../shared/agent-protocol'
import type { SessionOpenCoordinator } from '../agent/session-open-coordinator'
import type { AgentRuntimeStateStore } from '../agent/agent-runtime-state-store'
import { DelegationRefusal, isDelegationTerminal, type DelegatedSessionStatus } from './delegation'
import { watchKey, type WatchRecord, type Outcome } from './records'

export type { Initiator } from './collaboration'
type Waiting = 'waiting_approval' | 'waiting_question'
export type RemoteWaitingNotification = (
  sessionId: string,
  status: Waiting,
  detail: { turn: string; requests: (string | number)[] },
) => void
export type UpdateDelegation = (
  status: DelegatedSessionStatus,
  requests?: (string | number)[],
) => void
export type WakeNotificationReason =
  | 'fanout'
  | 'budget'
  | 'burst'
  | 'circuit'
  | 'stopped'
  | 'closed'
  | 'unavailable'
interface Group {
  id: string
  early: 'available' | 'sending' | 'used'
  members: Set<Watch>
}
interface Delivery {
  watch: Watch
  generation: number
  trigger: 'each' | 'final' | 'early-failed' | 'early-waiting'
  reminder?: Group
}
interface Watch {
  group?: Group
  approvals?: Map<string, { since: number; timer: ReturnType<typeof setTimeout> }>
  caller: Initiator
  child: string
  turn: string
  origin: WatchRecord['origin']
  key: string
  kind: WatchRecord['kind']
  registration?: Promise<void>
  readDuringRegistration?: DelegatedSessionStatus
  record?: WatchRecord
  ended?: Outcome
  status?: DelegatedSessionStatus
  waiting?: { kind: Waiting; requests: Set<string | number> }
  off?: () => void
}
function audit(w: Watch, outcome: string) {
  console.info('[SessionDelegation]', {
    parent: w.caller.id,
    child: w.child,
    turn: displayTurn(w.turn),
    record: w.record?.id,
    group: w.record?.group,
    generation: w.record?.generation,
    origin: w.origin,
    status: w.status,
    outcome,
  })
}
const BUSY_RETRY_MS = 5_000
const MAX_DELIVERY_ATTEMPTS = 3

// Only live submissions install watches. No persisted record can start an Agent.
export class DelegationWake {
  private watches = new Map<string, Watch>()
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private flushing = new Map<string, Promise<void>>()
  private suspension?: Promise<void>
  readonly resumptions: RestartResume
  readonly guard: CollaborationGuard
  // Reminder attempts belong to the group, independently of its final results.
  private readonly attempts = new WeakMap<Watch | Group, number>()
  private readonly edits = new Map<string, Promise<unknown>>()
  private disposed = false
  constructor(
    private open: SessionOpenCoordinator,
    private state: () => AgentRuntimeStateStore | null,
    private enabled: (origin: Watch['origin']) => boolean,
    private notify: (parent: Initiator, count: number, reason: WakeNotificationReason) => void,
    private notifyRemoteWaiting?: RemoteWaitingNotification,
  ) {
    this.guard = new CollaborationGuard(notify)
    this.resumptions = new RestartResume(open, state, () => enabled('local'))
  }
  checkRemoteCaller(caller: Initiator) {
    this.verifyCaller(caller, 'codexhost')
    const active = this.state()?.getActiveRun(caller.id)
    if (active?.runId !== caller.runId || active.status !== 'running')
      throw new DelegationRefusal('source', '发起会话或本轮项目授权已变化')
  }

  private verifyCaller(caller: Initiator, origin: Watch['origin']) {
    if (this.disposed || !this.enabled(origin))
      throw new DelegationRefusal('unavailable', '盯防已停用')
    if (
      !ordinaryAgentChat(caller.id) ||
      !caller.path ||
      this.state()?.getRun(caller.id, caller.runId)?.workspaceKey !== caller.path
    )
      throw new DelegationRefusal('source', '发起会话已变化')
  }
  private verifyTurn({ caller, origin, child, turn }: Watch) {
    if (origin !== 'local') return
    const state = this.state()
    if (!ordinaryAgentChat(child) || child === caller.id)
      throw new DelegationRefusal('special-session', '目标不是其他普通会话')
    if (state?.latestRunId(child) !== turn)
      throw new DelegationRefusal('stale', '目标会话轮次已变化')
    const run = state.getRun(child, turn)
    if (
      run?.workspaceKey !== caller.path ||
      (state.getSession(child)?.workspaceKey ?? caller.path) !== caller.path
    )
      throw new DelegationRefusal('workspace', '目标不属于当前项目')
    return run
  }
  // Serialize explicit changes per parent. Runtime events still flow while the
  // durable batch is in flight, including terminal reads and module teardown.
  private async edit<T>(caller: Initiator & { signal?: AbortSignal }, action: () => Promise<T>) {
    const task = (this.edits.get(caller.id) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        const registering = [...this.watches.values()].filter(
          (w) => w.caller.id === caller.id && w.origin === 'local' && !w.record,
        )
        await Promise.allSettled(registering.map((w) => w.registration))
        caller.signal?.throwIfAborted()
        this.verifyCaller(caller, 'local')
        return action()
      })
    this.edits.set(caller.id, task)
    try {
      return await task
    } finally {
      if (this.edits.get(caller.id) === task) {
        this.edits.delete(caller.id)
        this.schedule(caller.id)
      }
    }
  }

  unwatch(caller: Initiator, ids: string[], validate?: () => void) {
    return this.edit(caller, async () => {
      validate?.()
      const items = [...this.watches.values()].filter(
        (w) =>
          w.caller.id === caller.id &&
          w.caller.path === caller.path &&
          w.origin === 'local' &&
          ids.includes(w.child),
      )
      const removed = await this.transition(items, ['pending'], 'unwatched')
      for (const w of items)
        if (removed.some((row) => row.id === w.record?.id)) this.remove(w, 'unwatched')
      return removed.length
    })
  }

  observe(
    caller: Initiator,
    targets: { child: string; turn: string }[],
    mode: 'all' | 'each',
    finished: { child: string; turn: string }[],
    validate: () => void,
  ) {
    return this.edit(caller, async () => {
      validate()
      const items: Watch[] = targets.map(({ child, turn }) => {
        const key = watchKey({ parent: caller.id, origin: 'local', child, turn })
        return (
          this.watches.get(key) ?? {
            caller: { id: caller.id, runId: caller.runId, path: caller.path },
            child,
            turn,
            key,
            origin: 'local' as const,
            kind: 'observed' as const,
          }
        )
      })
      // A repeat may include members that finished since the first watch.
      // Match them to the original group without registering terminal turns.
      const original = items.find((w) => w.group)?.group
      if (original && mode === 'all') {
        for (const { child, turn } of finished) {
          const w = this.watches.get(watchKey({ parent: caller.id, origin: 'local', child, turn }))
          if (w?.group === original) items.push(w)
        }
      }
      for (const w of items) this.verifyTurn(w)
      const result = await this.register(items, mode, undefined, validate)
      return { ...result, registered: Math.min(result.registered, targets.length) }
    })
  }

  async track(
    caller: Initiator,
    child: string,
    turn: string,
    origin: Watch['origin'],
    subscribe?: (update: UpdateDelegation) => () => void,
  ) {
    this.verifyCaller(caller, origin)
    const key = watchKey({ parent: caller.id, child, turn, origin })
    const w: Watch = {
      caller: { id: caller.id, runId: caller.runId, path: caller.path },
      child,
      turn,
      origin,
      key,
      kind: 'delegated',
    }
    this.verifyTurn(w)
    const current = this.watches.get(key)
    if (current) return current.registration
    w.registration = this.register([w], undefined, subscribe).then(() => {})
    return w.registration
  }

  private async register(
    items: Watch[],
    mode?: 'all' | 'each',
    subscribe?: (update: UpdateDelegation) => () => void,
    validate?: () => void,
  ) {
    const first = items[0]
    const parent = first.caller.id
    const fresh = items.filter((w) => !w.record)
    let promoted: Watch[] = []
    for (const w of fresh) this.watches.set(w.key, w)
    try {
      if (subscribe)
        first.off = subscribe((status, requests) => {
          if (this.watches.get(first.key) === first) this.update(first, status, requests)
        })
      if (this.watches.get(first.key) !== first) {
        first.off?.()
        throw new DelegationRefusal('unavailable', '盯防已取消')
      }
      const result = await this.open.records.trackBatch({
        parent,
        members: items.map(({ child, turn, origin, kind }) => ({
          child,
          turn,
          origin,
          kind,
        })),
        group: mode === 'all' ? randomUUID() : undefined,
      })
      const rows = new Map(
        [...result.added, ...result.reactivated, ...result.existing].map((row) => [
          watchKey(row),
          row,
        ]),
      )
      promoted = items.filter((w) => w.record && !w.group && rows.get(w.key)?.group)
      for (const w of fresh) {
        const row = rows.get(w.key)
        if (row?.outcome !== 'pending') {
          this.remove(w)
          continue
        }
        w.record = row
        if (w.ended) await this.transition([w], ['pending'], w.ended)
      }
      if (this.disposed || items.some((w) => w.ended === 'disabled'))
        throw new DelegationRefusal('unavailable', '盯防已停用')
      validate?.()
      const runs = items.map((w) => this.verifyTurn(w))
      let group = items.find((w) => w.group)?.group
      let registered = 0
      for (const [i, w] of items.entries()) {
        const row = rows.get(w.key)
        if (this.watches.get(w.key) !== w || row?.outcome !== 'pending') continue
        registered++
        w.record = row
        w.kind = row.kind
        if (row.group) {
          group ??= { id: row.group, early: 'available', members: new Set() }
          group.members.add(w)
          w.group = group
          for (const req of this.open.pendingFor(w.child, w.turn)) this.arm(w, req)
        }
        audit(w, 'pending')
        if (w.readDuringRegistration) {
          this.read(parent, w.child, w.turn, w.readDuringRegistration, w.origin)
          w.readDuringRegistration = undefined
        }
        const run = runs[i]
        if (run) this.run(run)
      }
      this.schedule(parent)
      return { registered, ...(group ? { group: group.id } : {}) }
    } catch (error) {
      for (const w of fresh) this.remove(w)
      audit(first, 'registration-failed')
      const committed = fresh.filter((w) => w.record && !w.ended)
      if (!this.disposed && (committed.length || promoted.length)) {
        const reverted = await this.transition(
          [...committed, ...promoted],
          ['pending'],
          mode ? 'unwatched' : 'failed',
        )
        // A turn can advance during persistence. Undo only this promotion, keeping
        // pre-existing individual watches live under a new generation.
        const restore = promoted.filter(
          (w) => this.watches.get(w.key) === w && reverted.some((row) => row.id === w.record?.id),
        )
        if (restore.length) {
          for (const w of restore) w.record = undefined
          await this.register(restore, 'each')
        }
      }
      if (error instanceof DelegationRefusal && error.reason === 'overlap')
        throw new DelegationRefusal('overlap', error.message + '。请先用 unwatch=true 解除。')
      throw error
    }
  }

  permission({ type, request }: PermissionEvent) {
    for (const w of this.watches.values()) {
      if (!w.group || request.conversationId !== w.child || request.runId !== w.turn) continue
      if (type === 'opened') this.arm(w, request)
      else {
        const pending = w.approvals?.get(request.id)
        if (pending?.since !== request.since) continue
        clearTimeout(pending.timer)
        w.approvals?.delete(request.id)
        this.clearIdleTimer(w.caller.id)
      }
    }
  }
  private arm(w: Watch, { id, since }: PendingPermission) {
    if (w.status || w.group?.early === 'used') return
    const approvals = (w.approvals ??= new Map())
    const old = approvals.get(id)
    if (old?.since === since) return
    clearTimeout(old?.timer)
    const timer = setTimeout(
      () => {
        if (this.watches.get(w.key) === w && approvals.get(id)?.timer === timer && this.waiting(w))
          this.schedule(w.caller.id, 0)
      },
      Math.max(0, since + WAITING_GRACE_MS - Date.now()),
    )
    timer.unref?.()
    approvals.set(id, { since, timer })
  }
  private waiting(w: Watch) {
    return (
      !!w.approvals?.size &&
      this.open
        .pendingFor(w.child, w.turn)
        .some(
          (req) =>
            w.approvals?.get(req.id)?.since === req.since &&
            Date.now() - req.since >= WAITING_GRACE_MS,
        )
    )
  }
  private clearApprovals(w: Watch) {
    for (const { timer } of w.approvals?.values() ?? []) clearTimeout(timer)
    w.approvals?.clear()
  }
  run(run: AgentRuntimeRunRecord) {
    if (this.disposed) return
    const { conversationId: id, runId } = run
    if (run.status === 'running' || run.status === 'cancelling') return
    this.resumptions.end(id, runId)
    this.guard.ended(id, runId)
    this.status(id, runId, localTurnStatus(run))
    this.schedule(id)
  }
  status(child: string, turn: string, status: DelegatedSessionStatus) {
    // Local runtime events belong to the turn and reach each parent independently.
    for (const w of this.watches.values()) {
      if (w.origin === 'local' && w.child === child && w.turn === turn) this.update(w, status)
    }
  }
  private update(w: Watch, status: DelegatedSessionStatus, requests: (string | number)[] = []) {
    if (w.status) return
    if (status === 'running') w.waiting = undefined
    if (status === 'waiting_approval' || status === 'waiting_question') {
      // PermissionManager already notifies for local cards. Remote snapshots can
      // repeat the same request or expose its id a little after its waiting state.
      if (w.origin !== 'codexhost') return
      const previous = w.waiting
      const changed =
        !previous ||
        previous.kind !== status ||
        (previous.requests.size > 0 && requests.some((id) => !previous.requests.has(id)))
      if (changed) w.waiting = { kind: status, requests: new Set(requests) }
      else for (const id of requests) previous.requests.add(id)
      if (changed) this.notifyRemoteWaiting?.(w.child, status, { turn: w.turn, requests })
      return
    }
    if (!isDelegationTerminal(status)) return
    this.clearApprovals(w)
    w.status = status
    audit(w, 'ready')
    this.schedule(w.caller.id)
  }
  read(
    parent: string,
    child: string,
    turn: string | undefined,
    status: DelegatedSessionStatus,
    origin: Watch['origin'] = 'local',
  ) {
    if (this.disposed || !turn || !isDelegationTerminal(status)) return
    const target = { parent, child, turn, origin }
    const w = this.watches.get(watchKey(target))
    if (w && !w.record) {
      w.readDuringRegistration = status
      return
    }
    // A late read must not withdraw a claim that won the race.
    void this.open.records
      .consume(target, w?.record?.generation)
      .then((rows) => {
        if (
          w &&
          rows.some((row) => row.id === w.record?.id && row.generation === w.record.generation)
        )
          this.remove(w, 'read')
      })
      .catch(() => {
        // The caller has the terminal reply even when persistence fails.
        if (w) this.remove(w)
        console.warn('[SessionDelegation]', {
          parent,
          child,
          turn,
          origin,
          outcome: 'record-failed',
        })
      })
  }
  cancel(
    parent: string,
    origin: Watch['origin'],
    child: string,
    turn: string,
    outcome: 'failed' | 'notified' = 'failed',
  ) {
    const w = this.watches.get(watchKey({ parent, origin, child, turn }))
    if (w) this.finish([w], outcome)
  }
  takeover(id: string, origin: Watch['origin'] = 'local') {
    if (this.disposed) return
    for (const w of this.watches.values())
      if (w.origin === origin && w.child === id && w.kind === 'delegated')
        this.finish([w], 'takeover')
    if (origin === 'local') {
      const edges = this.open.waitEdges()
      for (const w of this.watches.values())
        if (w.kind === 'delegated')
          edges.push([w.caller.id, w.origin === 'local' ? w.child : remoteNode(w.child)])
      this.guard.reset(id, edges)
    }
  }
  private remove(w: Watch, outcome?: Outcome) {
    if (this.watches.get(w.key) !== w) return
    this.watches.delete(w.key)
    w.group?.members.delete(w)
    this.clearApprovals(w)
    w.ended = outcome
    this.clearIdleTimer(w.caller.id)
    this.schedule(w.caller.id)
    w.off?.()
    if (outcome) audit(w, outcome)
  }
  private transition(items: Watch[], from: Outcome[], to: Outcome) {
    const generations = new Map<string, number>()
    for (const { record } of items) if (record) generations.set(record.id, record.generation)
    return this.open.records.transition(
      [...generations.keys()],
      from,
      to,
      generations,
      to === 'claimed' || to === 'pending' ? () => !this.disposed : undefined,
    )
  }
  private finish(items: Watch[], outcome: Outcome) {
    if (!items.length) return
    for (const w of items) this.remove(w, outcome)
    const from: Outcome[] = outcome === 'delivered' ? ['claimed'] : ['pending']
    void this.transition(items, from, outcome).catch(() => audit(items[0], 'record-failed'))
  }
  private ready(parent: string, state?: AgentRuntimeStateStore) {
    const batch: Delivery[] = []
    const groups = new Set<Group>()
    for (const w of this.watches.values()) {
      if (w.caller.id !== parent || !w.record) continue
      // finishRun updates runtime state before the terminal event is forwarded.
      // Reconcile the exact turn at each delivery barrier, including preparation.
      if (state && !w.status && w.origin === 'local') {
        const run = state.getRun(w.child, w.turn)
        if (run?.workspaceKey === w.caller.path && localTurnStatus(run) !== 'running') {
          this.clearApprovals(w)
          w.status = localTurnStatus(run)
        }
      }
      if (w.group) groups.add(w.group)
      else if (w.status) batch.push({ watch: w, generation: w.record.generation, trigger: 'each' })
    }
    for (const group of groups) {
      const members = [...group.members]
      const final = members.every((w) => w.status)
      for (const watch of members) {
        const generation = watch.record!.generation
        if (final) batch.push({ watch, generation, trigger: 'final' })
        else if (group.early !== 'used') {
          if (watch.status === 'failed')
            batch.push({ watch, generation, trigger: 'early-failed', reminder: group })
          else if (!watch.status && this.waiting(watch))
            batch.push({ watch, generation, trigger: 'early-waiting', reminder: group })
        }
      }
    }
    return batch
  }

  private clearIdleTimer(parent: string) {
    if (!this.timers.has(parent) || this.ready(parent).length) return
    clearTimeout(this.timers.get(parent))
    this.timers.delete(parent)
  }

  private schedule(parent: string, delay = 60) {
    if (
      this.disposed ||
      this.edits.has(parent) ||
      this.flushing.has(parent) ||
      this.timers.has(parent) ||
      this.state()?.hasActiveRuns(parent) ||
      !this.ready(parent).length
    )
      return
    if (delay === 0) {
      void this.flush(parent)
      return
    }
    const timer = setTimeout(() => {
      this.timers.delete(parent)
      void this.flush(parent)
    }, delay)
    timer.unref?.()
    this.timers.set(parent, timer)
  }

  private message(batch: Delivery[], state: AgentRuntimeStateStore) {
    const lines = [
      '〔委派进展〕有 read 指令时，请先读取对应回复，核验后再向用户汇总。审批卡和提问卡仅可由用户在子会话处理。',
    ]
    for (const { watch: w, trigger } of batch.slice(0, 20)) {
      const entry = w.child + ' · 轮次 ' + displayTurn(w.turn) + ' · '
      if (trigger === 'early-waiting') {
        lines.push('提前提醒：' + entry + '请用户前往子会话处理')
        continue
      }
      if (w.origin === 'local' && state.latestRunId(w.child) !== w.turn) {
        lines.push(entry + w.status + '，历史轮次，read 只能读取最新轮次，请勿据此推断历史回复。')
        continue
      }
      if (w.origin === 'codexhost') {
        lines.push(
          'codexhost_delegate_read ' + w.child + ' ' + w.status + ' · 轮次 ' + displayTurn(w.turn),
        )
        continue
      }
      lines.push(
        (trigger === 'early-failed' ? '提前提醒，其余成员仍在运行：' : '') +
          'studio_delegate_read ' +
          entry +
          w.status,
      )
    }
    if (batch.length > 20) lines.push('另有 ' + (batch.length - 20) + ' 个，请用 list 查看')
    return lines.join('\n')
  }

  private async flush(parent: string) {
    const state = this.state()
    if (!state || this.disposed || this.flushing.has(parent) || state.hasActiveRuns(parent)) return
    const batch = this.ready(parent, state)
    if (!batch.length) return
    // Register before inspect() can re-enter shutdown.
    let done!: () => void
    this.flushing.set(
      parent,
      new Promise<void>((resolve) => {
        done = resolve
      }),
    )
    const caller = batch[0].watch.caller
    const latest = state.latestRunId(parent)
    const finals = batch.filter((item) => !item.reminder).map((item) => item.watch)
    const reminders = new Set(batch.flatMap((item) => (item.reminder ? [item.reminder] : [])))
    const runId = 'run-' + randomUUID()
    const current = (phase: 'idle' | 'preparing' | 'failed' = 'idle') => {
      const head = state.latestRunId(parent)
      const ownRun = phase !== 'idle' && head === runId
      if (
        this.disposed ||
        this.edits.has(parent) ||
        (ownRun
          ? state.getRun(parent, runId)?.status !== (phase === 'preparing' ? 'running' : 'failed')
          : latest !== head || state.hasActiveRuns(parent))
      )
        return false
      const now = this.ready(parent, state)
      return (
        now.length === batch.length &&
        batch.every(
          ({ watch, generation, trigger }, i) =>
            now[i].watch === watch &&
            now[i].generation === generation &&
            now[i].trigger === trigger &&
            this.enabled(watch.origin),
        )
      )
    }
    const settleReminder = (group: Group, used: boolean) => {
      group.early = used ? 'used' : 'available'
      if (used) for (const w of group.members) this.clearApprovals(w)
    }
    const notify = (reason: WakeNotificationReason) => {
      for (const group of reminders) settleReminder(group, true)
      this.finish(finals, 'notified')
      if (
        (reason === 'budget' || reason === 'burst' || reason === 'circuit') &&
        !this.guard.notifyOnce(parent, reason)
      )
        return
      this.notify(caller, batch.length, reason)
    }
    let retry = 300
    try {
      const lastRun = latest ? state.getRun(parent, latest) : null
      const stopped = lastRun?.status === 'cancelled'
      const canResume =
        !stopped &&
        lastRun?.workspaceKey === caller.path &&
        (state.getSession(parent)?.workspaceKey ?? caller.path) === caller.path &&
        batch.every((item) => item.watch.caller.path === caller.path)
      const view = canResume ? await this.open.inspect(parent, caller.path) : null
      if (!current()) return
      if (view?.busy) {
        retry = BUSY_RETRY_MS
        return
      }
      if (
        !view ||
        (view.lastRunId && view.lastRunId !== latest) ||
        (state.getSession(parent)?.workspaceKey ?? caller.path) !== caller.path
      ) {
        notify(stopped ? 'stopped' : 'closed')
        return
      }
      for (const item of batch) audit(item.watch, item.trigger)
      const outcome = finals.some((w) => w.status === 'completed')
        ? 'ok'
        : finals.length && finals.every((w) => w.status === 'failed')
          ? 'failed'
          : 'neutral'
      // Different parents can flush in parallel. Wait for an earlier failure
      // to be confirmed or released before deciding whether this is the second.
      if (outcome === 'failed' && this.guard.pendingFailure(parent)) return
      const reservation = this.guard.reserve(parent, 'wake', outcome)
      if ('refused' in reservation) {
        notify(reservation.refused)
        return
      }
      for (const group of reminders) group.early = 'sending'
      let claimed: Watch[] = []
      let prepared = false
      let started = false
      let failed = false
      try {
        if (finals.length) {
          const rows = await this.transition(finals, ['pending'], 'claimed')
          claimed = finals.filter((w) =>
            rows.some((row) => row.id === w.record?.id && row.generation === w.record.generation),
          )
          if (claimed.length !== finals.length) {
            for (const w of finals) if (!claimed.includes(w)) this.remove(w)
            return
          }
        }
        if (!current()) return
        const text = this.message(batch, state)
        const { runtimeBinding, configuration, modelId, skills, continuity } = view
        this.guard.waking(parent, runId)
        await this.open.startLocalRun(
          parent,
          caller.path,
          text,
          { runId, runtimeBinding, configuration, modelId, skills, continuity },
          { kind: 'wake' },
          '委派进展',
          undefined,
          {
            links: [...new Set(batch.map((item) => item.watch.child))],
            current: (preparing) =>
              current(preparing ? 'preparing' : 'idle') &&
              (state.getSession(parent)?.workspaceKey ?? caller.path) === caller.path &&
              this.message(batch, state) === text,
            prepared: () => {
              prepared = true
            },
          },
        )
        started = true
      } catch (error) {
        if (!prepared && current('failed')) {
          retry = BUSY_RETRY_MS
          failed = !(error instanceof DelegationRefusal && error.reason === 'busy')
        }
        audit(batch[0].watch, prepared ? 'start-unknown' : 'not-started')
      } finally {
        if (started || prepared) {
          reservation.confirm()
          for (const group of reminders) settleReminder(group, true)
          if (started && !this.disposed) this.finish(claimed, 'delivered')
          else for (const w of claimed) this.remove(w)
        } else {
          this.guard.ended(parent, runId)
          reservation.release()
          for (const group of reminders) settleReminder(group, false)
          if (!this.disposed && claimed.length) {
            await this.transition(claimed, ['claimed'], 'pending')
            for (const w of claimed) if (w.ended) await this.transition([w], ['pending'], w.ended)
          }
          if (failed && current('failed')) {
            // Count only actual failures, never a busy parent or a changed batch.
            // A newly joined result must not inherit another result's retries.
            const exhausted = (item: Watch | Group) => {
              const count = (this.attempts.get(item) ?? 0) + 1
              this.attempts.set(item, count)
              return count >= MAX_DELIVERY_ATTEMPTS
            }
            const stopped = finals.filter(exhausted)
            const early = new Set([...reminders].filter(exhausted))
            for (const group of early) settleReminder(group, true)
            this.finish(stopped, 'notified')
            const count =
              stopped.length +
              batch.filter((item) => item.reminder && early.has(item.reminder)).length
            if (count) this.notify(caller, count, 'unavailable')
          }
        }
      }
    } catch {
      if (current()) notify('unavailable')
    } finally {
      this.flushing.delete(parent)
      done()
      this.schedule(parent, retry)
    }
  }
  disable(origin: Watch['origin']) {
    const removed = [...this.watches.values()].filter((w) => w.origin === origin)
    if (this.disposed) return
    for (const w of removed) this.remove(w, 'disabled')
    void this.open.records
      .disable(origin)
      .catch(() => console.warn('[SessionDelegation]', { origin, outcome: 'disable-failed' }))
  }
  suspend() {
    if (this.suspension) return this.suspension
    this.dispose()
    const inFlight = [...this.flushing.values()]
    this.suspension = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          Promise.allSettled(inFlight),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 2000)
          }),
        ])
      } finally {
        clearTimeout(timer)
      }
      await this.resumptions.drain()
      await this.open.records.flush()
    })()
    return this.suspension
  }
  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.resumptions.suspend()
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
    for (const w of this.watches.values()) this.remove(w)
    this.watches.clear()
  }
}
