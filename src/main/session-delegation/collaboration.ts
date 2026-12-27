import { randomUUID } from 'node:crypto'
import { DelegationRefusal } from './delegation'

export const MAX_AUTO_ADVANCES = 12
export const BURST_WINDOW_MS = 120_000
export const MAX_ADVANCES_PER_WINDOW = 4
export const MAX_CONSECUTIVE_FAILED_BATCHES = 2
export const WAITING_GRACE_MS = 30_000
export const MAX_AUTO_CREATED = 8
export const MAX_IN_FLIGHT = 8

type Refusal = 'budget' | 'burst' | 'circuit' | 'fanout'
type Batch = 'failed' | 'ok' | 'neutral'
interface AdvanceEvent {
  id: string
  at: number
  kind: 'wake' | 'reverse-send' | 'new-session'
  state: 'reserved' | 'confirmed'
  batch: Batch
}
interface Scope {
  members: Set<string>
  advances: Map<string, AdvanceEvent>
  created: Set<string>
  notified: Set<Refusal>
  failures: number
  stopped?: Exclude<Refusal, 'fanout'>
}
export interface Reservation {
  confirm(): void
  release(): void
}
export interface Initiator {
  id: string
  path: string
  runId: string
}
export interface RunAdmission {
  target?: string
  turn?: string
  create?: boolean
  advance?: 'reverse-send' | 'new-session'
}
export interface RunReservation extends Reservation {
  bind(target: string, turn: string): void
  end(): void
}
type Flight = { parent: string; target?: string; turn?: string; pending: boolean }
export const remoteNode = (id: string) => 'codexhost:' + id

export class CollaborationGuard {
  constructor(
    private readonly notify?: (caller: Initiator, count: number, reason: Refusal) => void,
  ) {}

  private readonly scopes = new Map<string, Scope>()
  private readonly flights = new Set<Flight>()
  // Wakes are automatic, but are not delegated runs occupying a fan-out slot.
  private readonly wakes = new Map<string, string>()

  private get(id: string) {
    let state = this.scopes.get(id)
    if (!state) {
      state = {
        members: new Set([id]),
        advances: new Map(),
        created: new Set(),
        notified: new Set(),
        failures: 0,
      }
      this.scopes.set(id, state)
    }
    return state
  }

  private union(a: Scope, b: Scope) {
    for (const id of b.members) a.members.add(id)
    for (const [id, event] of b.advances) a.advances.set(id, event)
    for (const id of b.created) a.created.add(id)
    for (const reason of b.notified) a.notified.add(reason)
    a.failures = Math.max(a.failures, b.failures)
    a.stopped ??= b.stopped
  }

  // Include the proposed edge and all concurrent admissions when checking
  // limits, but only a confirmed submission may permanently join two chains.
  private projected(parent: string, target?: string) {
    const base = this.get(parent)
    let view = base
    const include = (id: string) => {
      const other = this.scopes.get(id)
      if (view.members.has(id)) return
      if (view === base) {
        view = {
          ...base,
          members: new Set(base.members),
          advances: new Map(base.advances),
          created: new Set(base.created),
          notified: new Set(base.notified),
        }
      }
      if (other) this.union(view, other)
      else view.members.add(id)
    }
    if (target) include(target)
    let size
    do {
      size = view.members.size
      for (const f of this.flights) {
        if (!f.pending || !f.target) continue
        if (view.members.has(f.parent)) include(f.target)
        if (view.members.has(f.target)) include(f.parent)
      }
    } while (size !== view.members.size)
    return view
  }

  merge(parent: string, target: string) {
    const a = this.get(parent)
    const b = this.get(target)
    if (a === b) return
    this.union(a, b)
    for (const id of b.members) this.scopes.set(id, a)
    this.latchOverflow(a)
  }

  private limit(state: Scope, charging: boolean, confirmedOnly = false) {
    const now = Date.now()
    const events = [...state.advances.values()].filter(
      (e) => !confirmedOnly || e.state === 'confirmed',
    )
    const next = charging ? 1 : 0
    if (events.length + next > MAX_AUTO_ADVANCES) return 'budget'
    if (events.filter((e) => now - e.at < BURST_WINDOW_MS).length + next > MAX_ADVANCES_PER_WINDOW)
      return 'burst'
    return undefined
  }

  private latchOverflow(state: Scope) {
    state.stopped ??= this.limit(state, false, true)
  }

  notifyOnce(id: string, reason: Refusal) {
    const state = this.get(id)
    if (state.notified.has(reason)) return false
    state.notified.add(reason)
    return true
  }

  reserve(
    scope: string,
    kind: AdvanceEvent['kind'],
    batch: Batch = 'neutral',
  ): Reservation | { refused: Exclude<Refusal, 'fanout'> } {
    const state = this.get(scope)
    const view = this.projected(scope)
    const before = view.advances.size
    const entry: AdvanceEvent = { id: randomUUID(), at: Date.now(), kind, batch, state: 'reserved' }
    if (batch === 'failed' && state.failures + 1 >= MAX_CONSECUTIVE_FAILED_BATCHES)
      state.stopped ??= 'circuit'
    // A temporary reservation may still roll back. Only confirmed events
    // in this chain can latch a stop until the next user message.
    state.stopped ??= this.limit(state, true, true)
    const limit = view.stopped ?? this.limit(view, true)
    const log = (outcome: string) =>
      console.info('[SessionDelegation]', {
        parent: scope,
        kind,
        before,
        after: this.scopes.get(scope)?.advances.size ?? 0,
        outcome,
      })
    const refused = state.stopped ?? limit
    if (refused) {
      log(refused)
      return { refused }
    }
    state.advances.set(entry.id, entry)
    let settled = false
    return {
      confirm: () => {
        if (settled) return
        settled = true
        entry.state = 'confirmed'
        const current = this.scopes.get(scope)
        if (current?.advances.has(entry.id)) {
          this.finished(scope, batch)
          this.latchOverflow(current)
        }
        log('confirmed')
      },
      release: () => {
        if (settled) return
        settled = true
        this.scopes.get(scope)?.advances.delete(entry.id)
        log('released')
      },
    }
  }

  pendingFailure(scope: string) {
    return [...this.projected(scope).advances.values()].some(
      (e) => e.state === 'reserved' && e.batch === 'failed',
    )
  }

  finished(scope: string, batch: Batch) {
    const state = this.get(scope)
    if (batch === 'ok') state.failures = 0
    if (batch === 'failed' && ++state.failures >= MAX_CONSECUTIVE_FAILED_BATCHES)
      state.stopped ??= 'circuit'
  }

  waking(id: string, turn: string) {
    this.wakes.set(id, turn)
  }

  automatic(id: string, turn: string) {
    return (
      this.wakes.get(id) === turn ||
      [...this.flights].some((f) => f.target === id && f.turn === turn)
    )
  }

  ended(id: string, turn: string) {
    if (this.wakes.get(id) === turn) this.wakes.delete(id)
    for (const f of this.flights) if (f.target === id && f.turn === turn) this.flights.delete(f)
  }

  reserveFor(caller: Initiator, input: RunAdmission, replay = false) {
    return this.withNotification(caller, () =>
      this.reserveRun(caller.id, {
        ...input,
        automatic: replay || this.automatic(caller.id, caller.runId),
      }),
    )
  }

  // Automatic limits known before a remote preview must not cause a probe.
  checkAutomatic(caller: Initiator, input: RunAdmission) {
    if (!this.automatic(caller.id, caller.runId)) return
    this.withNotification(caller, () => this.checkRun(caller.id, { ...input, automatic: true }))
  }

  private withNotification<T>({ id, runId, path }: Initiator, action: () => T) {
    try {
      return action()
    } catch (error) {
      if (error instanceof DelegationRefusal) {
        const reason = error.reason
        if (
          (reason === 'fanout' ||
            reason === 'budget' ||
            reason === 'burst' ||
            reason === 'circuit') &&
          this.notifyOnce(id, reason)
        ) {
          console.info('[SessionDelegation]', { parent: id, turn: runId, outcome: reason })
          this.notify?.({ id, runId, path }, 1, reason)
        }
      }
      throw error
    }
  }

  private checkRun(parent: string, input: RunAdmission & { automatic: boolean }) {
    const view = this.projected(parent, input.target)
    const active = [...this.flights].filter((f) => view.members.has(f.parent)).length
    if (active >= MAX_IN_FLIGHT)
      throw new DelegationRefusal('fanout', '同时运行的委派已达上限，请等待已有任务结束。')
    if (!input.automatic) return
    if (input.create && view.created.size >= MAX_AUTO_CREATED)
      throw new DelegationRefusal('fanout', '自动新建会话已达上限，请用户发一条消息后继续。')
    const state = this.get(parent)
    state.stopped ??= this.limit(state, !!input.advance, true)
    const refusal = state.stopped ?? view.stopped ?? this.limit(view, !!input.advance)
    if (refusal) throw new DelegationRefusal(refusal, '自动推进已暂停，请用户发一条消息后继续。')
  }

  reserveRun(parent: string, input: RunAdmission & { automatic: boolean }): RunReservation {
    this.checkRun(parent, input)
    const { target, turn, automatic } = input
    const state = this.get(parent)
    const created = automatic && input.create ? randomUUID() : undefined
    const advance = automatic && input.advance ? this.reserve(parent, input.advance) : undefined
    if (advance && 'refused' in advance)
      throw new DelegationRefusal(advance.refused, '自动推进已暂停，请用户发一条消息后继续。')
    const flight = { parent, target, turn, pending: true }
    if (created) state.created.add(created)
    this.flights.add(flight)
    let settled = false
    return {
      bind: (id, run) => {
        if (settled || !this.flights.has(flight)) return
        flight.target = id
        flight.turn = run
      },
      confirm: () => {
        if (settled) return
        settled = true
        flight.pending = false
        if (flight.target) this.merge(parent, flight.target)
        advance?.confirm()
      },
      release: () => {
        if (settled) return
        settled = true
        advance?.release()
        const current = this.scopes.get(parent)
        if (created) current?.created.delete(created)
        this.flights.delete(flight)
      },
      end: () => {
        this.flights.delete(flight)
      },
    }
  }

  reset(scope: string, edges: Iterable<[string, string]> = []) {
    // Follow waits off pending targets too, without clearing their independent history.
    const connected = new Set(this.projected(scope).members)
    const old = this.get(scope)
    for (const id of old.members) this.scopes.delete(id)
    // Rebuild only live components touching the old chain. Waits may
    // extend across several previously independent chains in either order.
    const live = [...edges]
    for (const f of this.flights) if (!f.pending && f.target) live.push([f.parent, f.target])
    let size
    do {
      size = connected.size
      for (const [parent, target] of live) {
        if (!connected.has(parent) && !connected.has(target)) continue
        this.merge(parent, target)
        for (const id of this.get(parent).members) connected.add(id)
      }
    } while (size !== connected.size)
  }
}
