import type { OwnerWorkSnapshot } from '@shared/owner/research-work-core'
import type { Affair } from './affair'
import { displayedPlanVersion } from '@shared/owner/affair'

// The renderer's side of the Owner research loop. Since ADR 0039 the loop runs in the main
// process (OwnerRuntime); this module sends it commands and mirrors what it is doing, keeping the
// names the Owner views already use. Affair records arrive through owner-directory:changed.

export {
  OWNER_HOLD_MS,
  pendingDirectives,
  lastDispatch,
  unfinishedWorker,
} from '@shared/owner/research-work-core'

let state: OwnerWorkSnapshot = { busy: [], queued: [], holds: [], answering: {} }
let busy: ReadonlySet<string> = new Set()
let working: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()
let attached = false

function apply(next: OwnerWorkSnapshot) {
  state = next
  busy = new Set(next.busy)
  // Answering a question counts as working: an unanswered question only waits on the user once
  // nobody is answering it.
  working = new Set([...next.busy, ...Object.keys(next.answering)])
  listeners.forEach((f) => f())
}
/** Follows the runtime once there is someone to show it to. */
function attach() {
  if (attached || typeof window === 'undefined' || !window.cclinkStudio?.ownerRuntime) return
  attached = true
  const initialState = state
  window.cclinkStudio.ownerRuntime.onState(apply)
  void window.cclinkStudio.ownerRuntime
    .snapshot()
    .then((snapshot) => {
      if (state === initialState) apply(snapshot)
    })
    .catch(() => {})
}

/** Affairs the runtime is advancing or the Bot is answering about: what lists and counts read. */
export const activeWork = () => {
  attach()
  return working
}
export const subscribeWork = (listener: () => void) => {
  attach()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export const interrupted = (id: string) => !busy.has(id) && !state.queued.includes(id)
/** Waiting for a free slot: at most OWNER_MAX_ACTIVE affairs advance at once. */
export const queuedWork = (id: string) => state.queued.includes(id)
export const holding = (decisionId?: string) => !!decisionId && state.holds.includes(decisionId)
export const activeQuestion = (id: string) => state.answering[id]?.questionId
export const questionQueued = (id: string) => !!state.answering[id]?.queued

/** IPC rejections carry Electron's wrapper; show the runtime's own message. */
const plain = async <T>(job: Promise<T>): Promise<T> => {
  try {
    return await job
  } catch (e) {
    const message = (e instanceof Error ? e.message : String(e)).replace(
      /^Error invoking remote method '[^']+':\s*(Error:\s*)?/i,
      '',
    )
    throw new Error(message)
  }
}
// preload's objects are frozen, so each call is wrapped here rather than proxied.
const api = () => window.cclinkStudio.ownerRuntime
export const converse = (id: string, text: string, retryId?: string) =>
  plain(api().converse(id, text, retryId ?? null))
export const confirmResearch = (a: Affair) =>
  plain(api().confirmResearch(a.id, a.directory && displayedPlanVersion(a.directory)))
export const research = (id: string, reassign = false, partial = false) =>
  plain(api().research(id, reassign, partial))
export const grantSkip = (id: string, skipId: string) => plain(api().grantSkip(id, skipId))
export const declineSkip = (id: string, skipId: string) => plain(api().declineSkip(id, skipId))
export const proposeSources = (id: string) => plain(api().proposeSources(id))
export const withdrawProposal = (a: Affair) =>
  plain(api().withdrawProposal(a.id, a.directory && displayedPlanVersion(a.directory)))
export const confirmAmendment = (a: Affair) =>
  plain(api().confirmAmendment(a.id, a.directory && displayedPlanVersion(a.directory)))
export const deliverPartial = (id: string) => plain(api().deliverPartial(id))
export const continueSameSources = (id: string) => plain(api().continueSameSources(id))
export const withdrawStep = (decisionId: string) =>
  void plain(api().withdrawStep(decisionId)).catch(() => {})
export const dispatchNow = (decisionId: string) =>
  void plain(api().dispatchNow(decisionId)).catch(() => {})

export const workSnapshot = () => state
