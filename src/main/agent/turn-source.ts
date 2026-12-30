import { createHash } from 'node:crypto'
import type { HandoffRequest } from '../../shared/agent-handoff'
import type { AgentRuntimeRunRecord } from '../../shared/agent-protocol'
import type { AgentRuntimeStateStore } from './agent-runtime-state-store'
import type { ReviewBasis } from '../agent-core/tools/ai-review'

export type TurnSource =
  | { kind: 'user' }
  | { kind: 'ui-background' }
  | { kind: 'delegation'; from: string }
  | { kind: 'wake' }
  | { kind: 'new-session'; from: string }
  | { kind: 'automation' }

type Turn = Pick<AgentRuntimeRunRecord, 'conversationId' | 'runId' | 'workspaceKey'> & {
  hash: string
  source: TurnSource
  basis: ReviewBasis
}
const digest = (text: string) => createHash('sha256').update(text.trim()).digest('hex')
const key = (id: string, run: string) => JSON.stringify([id, run])

// Only the bridge creates entries. A renderer run id is a hint, never proof of origin.
export class TurnSources {
  private turns = new Map<string, Turn>()
  // An eviction drops the source and review basis. Keep only enough to reject
  // an unmarked retry until this conversation sends again or closes.
  private pending = new Map<
    string,
    {
      runId: string
      hash?: string
      workspaceKey?: string | null
      openCode?: HandoffRequest['openCode']
    }
  >()

  register(
    state: AgentRuntimeStateStore,
    run: AgentRuntimeRunRecord,
    text: string,
    source: TurnSource,
    basis: ReviewBasis,
  ) {
    const { conversationId, runId, workspaceKey } = run
    this.pending.delete(conversationId)
    for (const [k, t] of this.turns) {
      if (!state.getRun(t.conversationId, t.runId)) this.turns.delete(k)
    }
    this.turns.set(key(conversationId, runId), {
      conversationId,
      runId,
      workspaceKey,
      hash: digest(text),
      source,
      basis,
    })
  }

  // Called only after the bridge has verified the quota failure and switched successfully.
  handoff(id: string, runId: string, openCode?: HandoffRequest['openCode']) {
    const turn = this.turns.get(key(id, runId))
    this.pending.set(id, { runId, openCode, hash: turn?.hash, workspaceKey: turn?.workspaceKey })
  }

  resolve(
    id: string,
    workspaceKey: string | null,
    latest: string | undefined,
    text: string,
    resendOf?: string,
  ) {
    const pending = this.pending.get(id)
    if (!pending && resendOf === undefined) return
    const run = pending?.runId
    const original = run && this.turns.get(key(id, run))
    const hash = digest(text)
    if (resendOf === undefined && pending?.workspaceKey === workspaceKey && pending.hash !== hash)
      return
    if (
      !original ||
      latest !== run ||
      (resendOf !== undefined && resendOf !== run) ||
      original.workspaceKey !== workspaceKey ||
      original.hash !== hash
    )
      throw Error('现场已变化，请核对后手动继续')
    return { source: original.source, basis: original.basis, openCode: pending?.openCode }
  }
  forget(id: string) {
    this.pending.delete(id)
    for (const [k, t] of this.turns) if (t.conversationId === id) this.turns.delete(k)
  }
}
