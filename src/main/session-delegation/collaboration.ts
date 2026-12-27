export const MAX_AUTO_ADVANCES = 12
export const BURST_WINDOW_MS = 120_000
export const MAX_ADVANCES_PER_WINDOW = 4
export const MAX_CONSECUTIVE_FAILED_BATCHES = 2
export const WAITING_GRACE_MS = 30_000

type Refusal = 'budget' | 'burst' | 'circuit'
type Batch = 'failed' | 'ok' | 'neutral'
interface Scope {
  advances: Set<{ at: number }>
  failures: number
  stopped?: Refusal
}
export interface Reservation {
  confirm(): void
  release(): void
}

export class CollaborationGuard {
  private readonly scopes = new Map<string, Scope>()

  private get(scope: string) {
    let state = this.scopes.get(scope)
    if (!state) {
      state = { advances: new Set(), failures: 0 }
      this.scopes.set(scope, state)
    }
    return state
  }

  // One channel per parent. Check the prospective second failure before launch,
  // but only commit the first failure (or a recovery) when delivery is confirmed.
  reserve(
    scope: string,
    kind: 'wake',
    batch: Batch = 'neutral',
  ): Reservation | { refused: Refusal } {
    const state = this.get(scope)
    const before = state.advances.size
    const entry = { at: Date.now() }
    const recent = [...state.advances].filter((e) => entry.at - e.at < BURST_WINDOW_MS)
    if (batch === 'failed' && state.failures + 1 >= MAX_CONSECUTIVE_FAILED_BATCHES)
      state.stopped ??= 'circuit'
    if (before >= MAX_AUTO_ADVANCES) state.stopped ??= 'budget'
    if (recent.length >= MAX_ADVANCES_PER_WINDOW) state.stopped ??= 'burst'
    const log = (outcome: string) =>
      console.info('[SessionDelegation]', {
        parent: scope,
        kind,
        before,
        after: state.advances.size,
        outcome,
      })
    if (state.stopped) {
      log(state.stopped)
      return { refused: state.stopped }
    }
    state.advances.add(entry)
    let settled = false
    return {
      confirm: () => {
        if (settled) return
        settled = true
        if (this.scopes.get(scope) === state) this.finished(scope, batch)
        log('confirmed')
      },
      release: () => {
        if (settled) return
        settled = true
        state.advances.delete(entry)
        log('released')
      },
    }
  }

  finished(scope: string, batch: Batch) {
    const state = this.get(scope)
    if (batch === 'ok') state.failures = 0
    if (batch === 'failed' && ++state.failures >= MAX_CONSECUTIVE_FAILED_BATCHES)
      state.stopped ??= 'circuit'
  }

  reset(scope: string) {
    this.scopes.delete(scope)
  }
}
