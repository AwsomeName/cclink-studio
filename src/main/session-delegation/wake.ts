import { ordinaryAgentChat } from '../../shared/agent-handoff'
import type { AgentRuntimeRunRecord } from '../../shared/agent-protocol'
import type { SessionOpenCoordinator } from '../agent/session-open-coordinator'
import type { AgentRuntimeStateStore } from '../agent/agent-runtime-state-store'
import { isDelegationTerminal, type DelegatedSessionStatus } from './delegation'
import type { WakeRecord } from './records'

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
  origin: WakeRecord['origin']
  status?: DelegatedSessionStatus
  waiting?: { kind: Waiting; requests: Set<string | number> }
  off?: () => void
}
type Outcome = WakeRecord['outcome']
function audit(w: Watch, outcome: string) {
  console.info('[SessionDelegation]', {
    parent: w.caller.id,
    child: w.child,
    origin: w.origin,
    status: w.status,
    outcome,
  })
}
const BUSY_RETRY_MS = 5_000
const key = (child: string, turn: string) => JSON.stringify([child, turn])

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
    if (
      this.disposed ||
      !ordinaryAgentChat(caller.id) ||
      !caller.path ||
      this.state()?.getRun(caller.id, caller.runId)?.workspaceKey !== caller.path
    )
      return
    const id = key(child, turn)
    if (this.watches.has(id)) return
    const w: Watch = {
      caller: { id: caller.id, runId: caller.runId, path: caller.path },
      child,
      turn,
      origin,
    }
    this.watches.set(id, w)
    try {
      const added = await this.open.records.track({ parent: caller.id, child, turn, origin })
      if (!added || this.watches.get(id) !== w) {
        if (this.watches.get(id) === w) this.watches.delete(id)
        return
      }
      audit(w, 'pending')
      if (subscribe) {
        const off = subscribe((status, requests) => this.status(child, turn, status, requests))
        if (this.watches.has(id)) w.off = off
        else off()
      } else {
        const run = this.state()?.getRun(child, turn)
        if (run) this.run(run)
      }
    } catch {
      this.watches.delete(id)
      audit(w, 'registration-failed')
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
  status(
    child: string,
    turn: string,
    status: DelegatedSessionStatus,
    requests: (string | number)[] = [],
  ) {
    const w = this.watches.get(key(child, turn))
    if (!w || w.status) return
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
      if (changed) this.notifyRemoteWaiting?.(child, status)
      return
    }
    if (!isDelegationTerminal(status)) return
    w.status = status
    audit(w, 'ready')
    this.schedule(w.caller.id)
  }
  read(parent: string, child: string, turn: string | undefined, status: DelegatedSessionStatus) {
    if (!turn || !isDelegationTerminal(status)) return
    // An older finished turn is part of the history the parent has just read past.
    this.finish(
      [...this.watches.values()].filter(
        (w) => w.caller.id === parent && w.child === child && (w.turn === turn || w.status),
      ),
      'read',
    )
  }
  cancel(child: string, turn: string, outcome: 'failed' | 'notified' = 'failed') {
    const w = this.watches.get(key(child, turn))
    if (w) this.finish([w], outcome)
  }
  takeover(id: string) {
    this.counts.delete(id)
    for (const w of this.watches.values()) if (w.child === id) this.finish([w], 'takeover')
  }
  private finish(items: Watch[], outcome: Outcome) {
    if (!items.length) return
    for (const w of items) {
      this.watches.delete(key(w.child, w.turn))
      w.off?.()
      audit(w, outcome)
    }
    void this.open.records.mark(items, outcome).catch(() => audit(items[0], 'record-failed'))
  }
  private ready(parent: string) {
    return [...this.watches.values()].filter((w) => w.caller.id === parent && w.status)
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
    const live = () => batch.filter((w) => this.watches.get(key(w.child, w.turn)) === w)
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
      await this.open.records.mark(items, 'claimed')
      items = live()
      if (!items.length) return
      if (this.disposed || state.hasActiveRuns(parent) || latest !== state.latestRunId(parent)) {
        await this.open.records.mark(items, 'pending')
        return
      }
      const text = [
        '〔委派进展〕请先用对应的 read 工具读取每个结果，核验后再向用户汇总。审批卡和提问卡仅可由用户在子会话处理。',
        ...items.map(
          (w) =>
            (w.origin === 'local' ? 'studio' : 'codexhost') +
            '_delegate_read ' +
            w.child +
            ' ' +
            w.status,
        ),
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
          links: items.map((w) => w.child),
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
          await this.open.records.mark(items, 'pending')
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
    this.finish(removed, 'notified')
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
