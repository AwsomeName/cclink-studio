import { ordinaryAgentChat } from '../../shared/agent-handoff'
import type { AgentRuntimeRunRecord } from '../../shared/agent-protocol'
import type { SessionOpenCoordinator } from '../agent/session-open-coordinator'
import type { AgentRuntimeStateStore } from '../agent/agent-runtime-state-store'
import { DelegationRefusal, isDelegationTerminal, type DelegatedSessionStatus } from './delegation'
import { watchKey, type WatchRecord, type Outcome } from './records'

export interface Initiator {
  id: string
  path: string
  runId: string
}
type Waiting = 'waiting_approval' | 'waiting_question'
export type RemoteWaitingNotification = (sessionId: string, status: Waiting) => void
export type UpdateDelegation = (
  status: DelegatedSessionStatus,
  requests?: (string | number)[],
) => void
interface Watch {
  caller: Initiator
  child: string
  turn: string
  origin: WatchRecord['origin']
  key: string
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
    turn: w.turn,
    record: w.record?.id,
    group: w.record?.group,
    generation: w.record?.generation,
    origin: w.origin,
    status: w.status,
    outcome,
  })
}
const BUSY_RETRY_MS = 5_000

// Only live submissions install watches. No persisted record can start an Agent.
export class DelegationWake {
  private watches = new Map<string, Watch>()
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private flushing = new Set<string>()
  private counts = new Map<string, number>()
  private disposed = false
  constructor(
    private open: SessionOpenCoordinator,
    private state: () => AgentRuntimeStateStore | null,
    private enabled: (origin: Watch['origin']) => boolean,
    private notify: (parent: Initiator, count: number) => void,
    private notifyRemoteWaiting?: RemoteWaitingNotification,
  ) {}
  async track(
    caller: Initiator,
    child: string,
    turn: string,
    origin: Watch['origin'],
    subscribe?: (update: UpdateDelegation) => () => void,
  ) {
    if (this.disposed || !this.enabled(origin))
      throw new DelegationRefusal('unavailable', '盯防已停用')
    if (
      !ordinaryAgentChat(caller.id) ||
      !caller.path ||
      this.state()?.getRun(caller.id, caller.runId)?.workspaceKey !== caller.path
    )
      throw new DelegationRefusal('source', '发起会话已变化')
    const verify = () => {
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
    verify()
    const key = watchKey({ parent: caller.id, child, turn, origin })
    const current = this.watches.get(key)
    if (current) return current.registration
    const w: Watch = {
      caller: { id: caller.id, runId: caller.runId, path: caller.path },
      child,
      turn,
      origin,
      key,
    }
    this.watches.set(key, w)
    w.registration = this.register(w, verify, subscribe)
    return w.registration
  }
  private async register(
    w: Watch,
    verify: () => AgentRuntimeRunRecord | undefined,
    subscribe?: (update: UpdateDelegation) => () => void,
  ) {
    const { caller, key, child, turn, origin } = w
    try {
      // Buffer events immediately. Only a committed record may become ready.
      w.off = subscribe?.((status, requests) => {
        if (this.watches.get(key) === w) this.update(w, status, requests)
      })
      if (this.watches.get(key) !== w) {
        w.off?.()
        throw new DelegationRefusal('unavailable', '盯防已取消')
      }
      const result = await this.open.records.trackBatch({
        parent: caller.id,
        members: [{ child, turn, origin, kind: 'delegated' }],
      })
      w.record = result.added[0] ?? result.reactivated[0]
      if (!w.record) {
        this.remove(w)
        return
      }
      if (this.watches.get(key) !== w) {
        if (w.ended) await this.transition([w], ['pending'], w.ended)
        if (w.ended === 'disabled' || this.disposed)
          throw new DelegationRefusal('unavailable', '盯防已停用')
        verify()
        return
      }
      const run = verify()
      audit(w, 'pending')
      if (w.readDuringRegistration)
        this.read(caller.id, child, turn, w.readDuringRegistration, origin)
      if (run) this.run(run)
      if (w.status) this.schedule(caller.id)
    } catch (error) {
      this.remove(w)
      audit(w, 'registration-failed')
      if (w.record && !w.ended && !this.disposed) await this.transition([w], ['pending'], 'failed')
      throw error
    }
  }
  run(run: AgentRuntimeRunRecord) {
    const { conversationId: id, runId } = run
    if (run.status === 'running' || run.status === 'cancelling') return
    this.status(
      id,
      runId,
      run.status === 'succeeded'
        ? 'completed'
        : run.status === 'cancelled'
          ? 'interrupted'
          : 'failed',
    )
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
      if (changed) this.notifyRemoteWaiting?.(w.child, status)
      return
    }
    if (!isDelegationTerminal(status)) return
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
    if (!turn || !isDelegationTerminal(status)) return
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
    if (origin === 'local') this.counts.delete(id)
    for (const w of this.watches.values())
      if (w.origin === origin && w.child === id) this.finish([w], 'takeover')
  }
  private remove(w: Watch, outcome?: Outcome) {
    if (this.watches.get(w.key) !== w) return
    this.watches.delete(w.key)
    w.ended = outcome
    w.off?.()
    if (outcome) audit(w, outcome)
  }
  private transition(items: Watch[], from: Outcome[], to: Outcome) {
    const generations = new Map<string, number>()
    for (const { record } of items) if (record) generations.set(record.id, record.generation)
    return this.open.records.transition([...generations.keys()], from, to, generations)
  }
  private finish(items: Watch[], outcome: Outcome) {
    if (!items.length) return
    for (const w of items) this.remove(w, outcome)
    const from: Outcome[] = outcome === 'delivered' ? ['claimed'] : ['pending']
    if (outcome === 'failed' || outcome === 'takeover' || outcome === 'notified')
      from.push('claimed')
    void this.transition(items, from, outcome).catch(() => audit(items[0], 'record-failed'))
  }
  private ready(parent: string) {
    return [...this.watches.values()].filter((w) => w.caller.id === parent && w.record && w.status)
  }
  private schedule(parent: string, delay = 60) {
    if (
      this.disposed ||
      this.flushing.has(parent) ||
      this.timers.has(parent) ||
      !this.ready(parent).length ||
      this.state()?.hasActiveRuns(parent)
    )
      return
    const timer = setTimeout(() => {
      this.timers.delete(parent)
      void this.flush(parent)
    }, delay)
    timer.unref?.()
    this.timers.set(parent, timer)
  }
  private async flush(parent: string) {
    const batch = this.ready(parent)
    if (!batch.length || this.disposed) return
    const caller = batch[0].caller
    const live = () => batch.filter((w) => this.watches.get(w.key) === w)
    const state = this.state()
    if (!state || state.hasActiveRuns(parent)) return
    this.flushing.add(parent)
    let retry = 300
    let batchChangedBeforeStart = false
    try {
      const latest = state.latestRunId(parent)
      // Respect a stop on the most recent parent turn, including a later turn
      // the user started while the delegated task was running.
      const lastRun = latest ? state.getRun(parent, latest) : null
      const canResume = lastRun?.workspaceKey === caller.path && lastRun.status !== 'cancelled'
      const view = canResume ? await this.open.inspect(parent, caller.path) : null
      if (view?.busy || state.hasActiveRuns(parent)) {
        // A paused message queue can keep the parent busy for hours without any run event.
        retry = BUSY_RETRY_MS
        return
      }
      let items = live()
      if (!items.length) return
      if (
        !view ||
        (this.counts.get(parent) ?? 0) >= 5 ||
        items.some((w) => !this.enabled(w.origin) || w.caller.path !== caller.path)
      ) {
        this.finish(items, 'notified')
        this.notify(caller, items.length)
        return
      }
      // Persist before sending. A crash after the claim deliberately loses this wake.
      const claimed = await this.transition(items, ['pending'], 'claimed')
      for (const w of items) if (!claimed.some((row) => row.id === w.record?.id)) this.remove(w)
      items = live()
      if (!items.length) return
      if (this.disposed || state.hasActiveRuns(parent) || latest !== state.latestRunId(parent)) {
        await this.transition(items, ['claimed'], 'pending')
        return
      }
      const text = [
        '〔委派进展〕有 read 指令时，请先读取对应结果，核验后再向用户汇总。审批卡和提问卡仅可由用户在子会话处理。',
        ...items.map((w) => {
          // Local read has no turn parameter. Never present a later reply as
          // evidence for an earlier unread turn in the same conversation.
          if (w.origin === 'local' && state.latestRunId(w.child) !== w.turn)
            return (
              w.child +
              ' 历史轮次 ' +
              w.turn +
              ' ' +
              w.status +
              '，read 只能读取最新轮次，请勿据此推断历史回复。'
            )
          return (
            (w.origin === 'local' ? 'studio' : 'codexhost') +
            '_delegate_read ' +
            w.child +
            ' ' +
            w.status
          )
        }),
      ].join('\n')
      const { runtimeBinding, configuration, modelId, skills, continuity } = view
      await this.open.startLocalRun(
        parent,
        caller.path,
        text,
        { runtimeBinding, configuration, modelId, skills, continuity },
        { kind: 'wake' },
        '委派进展',
        undefined,
        {
          links: [...new Set(items.map((w) => w.child))],
          current: () => {
            batchChangedBeforeStart = live().length !== items.length
            return (
              !this.disposed &&
              !batchChangedBeforeStart &&
              items.every((w) => this.enabled(w.origin)) &&
              latest === state.latestRunId(parent) &&
              !state.hasActiveRuns(parent)
            )
          },
        },
      )
      this.counts.set(parent, (this.counts.get(parent) ?? 0) + 1)
      this.finish(live(), 'delivered')
    } catch {
      const items = live()
      // A local disable may invalidate a mixed message during access issuance.
      // Only retry surviving watches if the pre-start check rejected the message.
      if (batchChangedBeforeStart && items.length) {
        try {
          await this.transition(items, ['claimed'], 'pending')
          return
        } catch {
          // Fall through to the existing failure notification.
        }
      }
      this.finish(items, 'failed')
      if (items.length) this.notify(caller, items.length)
    } finally {
      this.flushing.delete(parent)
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
    for (const parent of new Set(removed.map((w) => w.caller.id))) {
      if (this.ready(parent).length) continue
      clearTimeout(this.timers.get(parent))
      this.timers.delete(parent)
    }
  }
  dispose() {
    this.disposed = true
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
    for (const w of this.watches.values()) w.off?.()
    this.watches.clear()
  }
}
