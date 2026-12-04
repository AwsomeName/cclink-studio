import type { OwnerWorkSnapshot } from '@shared/owner/research-work-core'
import type { Affair } from './affair'

// The renderer's side of the Owner research loop. Since ADR 0039 the loop runs in the main
// process (OwnerRuntime); this module sends it commands and mirrors what it is doing, keeping the
// names the Owner views already use. Affair records arrive through owner-directory:changed.

export {
  OWNER_HOLD_MS,
  pendingDirectives,
  lastDispatch,
  unfinishedWorker,
} from '@shared/owner/research-work-core'

let state: OwnerWorkSnapshot = { busy: [], holds: [], answering: {} }
let busy: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()
let attached = false

function apply(next: OwnerWorkSnapshot) {
  state = next
  busy = new Set(next.busy)
  listeners.forEach((f) => f())
}
/** Follows the runtime once there is someone to show it to. */
function attach() {
  if (attached || typeof window === 'undefined' || !window.cclinkStudio?.ownerRuntime) return
  attached = true
  window.cclinkStudio.ownerRuntime.onState(apply)
  void window.cclinkStudio.ownerRuntime
    .snapshot()
    .then(apply)
    .catch(() => {})
}

export const activeWork = () => {
  attach()
  return busy
}
export const subscribeWork = (listener: () => void) => {
  attach()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export const interrupted = (id: string) => !busy.has(id)
export const holding = (decisionId?: string) => !!decisionId && state.holds.includes(decisionId)
export const activeQuestion = (id: string) => state.answering[id]?.questionId
export const questionQueued = (id: string) => !!state.answering[id]?.queued

const api = () => window.cclinkStudio.ownerRuntime
export const converse = (id: string, text: string, retryId?: string) =>
  api().converse(id, text, retryId ?? null)
export const confirmResearch = (a: Affair) => api().confirmResearch(a.id)
export const research = (id: string, reassign = false, partial = false) =>
  api().research(id, reassign, partial)
export const grantSkip = (id: string, skipId: string) => api().grantSkip(id, skipId)
export const declineSkip = (id: string, skipId: string) => api().declineSkip(id, skipId)
export const proposeSources = (id: string) => api().proposeSources(id)
export const withdrawProposal = (id: string) => api().withdrawProposal(id)
export const confirmAmendment = (id: string) => api().confirmAmendment(id)
export const deliverPartial = (id: string) => api().deliverPartial(id)
export const continueSameSources = (id: string) => api().continueSameSources(id)
export const withdrawStep = (decisionId: string) => void api().withdrawStep(decisionId)
export const dispatchNow = (decisionId: string) => void api().dispatchNow(decisionId)
