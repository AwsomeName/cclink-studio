import { createOwnerWork } from '@shared/owner/research-work-core'
import type { OwnerWorkPort } from '@shared/owner/research-work-port'
import { useAgentStore } from '../../stores/agent-store'
import { createConversationRunController as controller } from '../agent-conversations/conversation-run-controller'
import { prepareSession, session } from './owner-agent'
import { acceptDirectory, keepUnacknowledged, loadDirectories, useOwners } from './owner-store'
import { useOwnerMemory, useOwnerProfiles } from './owner-profiles-store'

/**
 * The Owner research loop running against the renderer's own environment: its affair store,
 * conversation store and preload API. Production runs the same core in the main process
 * (OwnerRuntime, ADR 0039); this binding keeps the loop's behaviour tests on the renderer-shaped
 * environment they were written for.
 */
const port: OwnerWorkPort = {
  affair: (id) => useOwners.getState().items.find((a) => a.id === id),
  accept: (a) => acceptDirectory(a),
  unacknowledged: (candidate, cause) => void keepUnacknowledged(candidate, cause),
  saveLocal: (a) => useOwners.getState().save(a),
  reload: () => loadDirectories(),
  ownerActive: (ownerId) =>
    useOwnerProfiles.getState().items.find((p) => p.id === ownerId)?.status !== 'disabled',
  memoryChanged: (ownerId) => void useOwnerMemory.getState().load(ownerId),
  get ownerDirectories() {
    return window.cclinkStudio.ownerDirectories
  },
  get ownerSources() {
    return window.cclinkStudio.ownerSources
  },
  get ownerResearch() {
    return window.cclinkStudio.ownerResearch
  },
  get ownerWeb() {
    return window.cclinkStudio.ownerWeb
  },
  get ownerPreferences() {
    return window.cclinkStudio.ownerPreferences
  },
  get ownerMemory() {
    return window.cclinkStudio.ownerMemory
  },
  agent: {
    conversation: (a, mode) => session(a, mode),
    prepare: (a, mode) => prepareSession(a, mode),
    busy: (id) => {
      const c = useAgentStore.getState().conversations[id]
      return !!(c?.loading || c?.activeRunId)
    },
    send: async (id, text) => {
      const res = await controller({ conversationId: id }).send(text, 'text-only-now')
      if (res.status === 'accepted' && res.runId) return { status: 'accepted', runId: res.runId }
      if (res.status === 'failed') return { status: 'failed', error: res.error }
      return { status: 'ignored', reason: 'reason' in res ? String(res.reason) : res.status }
    },
    getStatus: async (id) => ({ busy: !!(await window.cclinkStudio.agent.getStatus(id)).busy }),
    getRunStatus: (id, runId) => window.cclinkStudio.agent.getRunStatus(id, runId),
    replies: (id) => {
      const c = useAgentStore.getState().conversations[id]
      if (c?.loading) return null
      return [...(c?.messages ?? [])]
        .reverse()
        .filter((m) => m.role === 'assistant')
        .map((m) => m.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(''))
    },
  },
}

const work = createOwnerWork(port)
export const {
  interrupted,
  converse,
  confirmResearch,
  research,
  grantSkip,
  declineSkip,
  proposeSources,
  withdrawProposal,
  confirmAmendment,
  deliverPartial,
  continueSameSources,
  activeWork,
  subscribeWork,
  holding,
  cancelPendingWork,
  withdrawStep,
  dispatchNow,
  activeQuestion,
  questionQueued,
} = work
export {
  OWNER_HOLD_MS,
  pendingDirectives,
  lastDispatch,
  unfinishedWorker,
} from '@shared/owner/research-work-core'
