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
type Flight = { parent: string; target?: string; turn?: string }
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

  merge(parent: string, target: string) {
    const a = this.get(parent)
    const b = this.get(target)
    if (a === b) return
    for (const id of b.members) {
      a.members.add(id)
      this.scopes.set(id, a)
    }
    for (const [id, event] of b.advances) a.advances.set(id, event)
    for (const id of b.created) a.created.add(id)
    for (const reason of b.notified) a.notified.add(reason)
    a.failures = Math.max(a.failures, b.failures)
    a.stopped ??= b.stopped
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
    const before = state.advances.size
    const entry: AdvanceEvent = { id: randomUUID(), at: Date.now(), kind, batch, state: 'reserved' }
    const recent = [...state.advances.values()].filter((e) => entry.at - e.at < BURST_WINDOW_MS)
    if (batch === 'failed' && state.failures + 1 >= MAX_CONSECUTIVE_FAILED_BATCHES)
      state.stopped ??= 'circuit'
    // Reservations block concurrent admissions. Only actual consumption
    // can latch a stop: an in-progress launch may still roll back.
    const limit =
      before >= MAX_AUTO_ADVANCES
        ? 'budget'
        : recent.length >= MAX_ADVANCES_PER_WINDOW
          ? 'burst'
          : undefined
    if (limit) {
      const events = limit === 'budget' ? [...state.advances.values()] : recent
      const max = limit === 'budget' ? MAX_AUTO_ADVANCES : MAX_ADVANCES_PER_WINDOW
      if (events.filter((e) => e.state === 'confirmed').length >= max) state.stopped ??= limit
    }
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
        if (this.scopes.get(scope)?.advances.has(entry.id)) this.finished(scope, batch)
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
    return [...this.get(scope).advances.values()].some(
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

  reserveFor({ id, runId, path }: Initiator, input: RunAdmission, replay = false) {
    try {
      return this.reserveRun(id, {
        ...input,
        automatic: replay || this.automatic(id, runId),
      })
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

  reserveRun(parent: string, input: RunAdmission & { automatic: boolean }): RunReservation {
    const { target, turn, automatic } = input
    if (target && !input.create) this.merge(parent, target)
    const state = this.get(parent)
    const created = automatic && input.create ? randomUUID() : undefined
    const active = [...this.flights].filter((f) => state.members.has(f.parent)).length
    if (active >= MAX_IN_FLIGHT)
      throw new DelegationRefusal('fanout', '同时运行的委派已达上限，请等待已有任务结束。')
    if (created && state.created.size >= MAX_AUTO_CREATED)
      throw new DelegationRefusal('fanout', '自动新建会话已达上限，请用户发一条消息后继续。')
    const advance = automatic && input.advance ? this.reserve(parent, input.advance) : undefined
    const refusal = advance && 'refused' in advance ? advance.refused : state.stopped
    if (automatic && refusal)
      throw new DelegationRefusal(refusal, '自动推进已暂停，请用户发一条消息后继续。')
    if (target && input.create) this.merge(parent, target)
    const flight = { parent, target, turn }
    if (created) state.created.add(created)
    this.flights.add(flight)
    let settled = false
    return {
      bind: (id, run) => {
        if (settled || !this.flights.has(flight)) return
        this.merge(parent, id)
        flight.target = id
        flight.turn = run
      },
      confirm: () => {
        if (settled) return
        settled = true
        if (advance && 'confirm' in advance) advance.confirm()
      },
      release: () => {
        if (settled) return
        settled = true
        if (advance && 'release' in advance) advance.release()
        const current = this.scopes.get(parent)
        if (created) current?.created.delete(created)
        if (target && input.create && current && this.scopes.get(target) === current) {
          current.members.delete(target)
          this.scopes.delete(target)
        }
        this.flights.delete(flight)
      },
      end: () => {
        this.flights.delete(flight)
      },
    }
  }

  reset(scope: string, edges: Iterable<[string, string]> = []) {
    const old = this.scopes.get(scope)
    if (!old) return
    for (const id of old.members) this.scopes.delete(id)
    for (const { parent, target } of this.flights)
      if (target && old.members.has(parent)) this.merge(parent, target)
    for (const [parent, target] of edges)
      if (old.members.has(parent) || old.members.has(target)) this.merge(parent, target)
  }
}
