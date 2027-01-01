import { isCodexHostTurnRunning, managesCodexHostApproval } from '../../shared/codexhost-session'
import type {
  CodexHostSessionSummary,
  CodexHostSessionView,
  CodexHostRequestId,
} from '../../shared/codexhost-session'
import { workspaceRefKey, type RemoteWorkspaceRef } from '../../shared/workspace-ref'
import type { StudioNotifications } from '../scheduled-task/studio-notifications'

type Waiting = {
  sessionId: string
  workspaceKey?: string
  turnId: string
  status: 'waiting_approval' | 'waiting_question'
  requests: CodexHostRequestId[]
}
interface Baseline {
  workspaceKey: string
  scope: string
  epoch: string
  turnId?: string
  running: boolean
  live?: string
  priorResult?: string
  initialWait?: Pick<Waiting, 'status' | 'requests'>
}

function remember(keys: Set<string>, key: string) {
  if (keys.has(key)) return false
  keys.add(key)
  if (keys.size > 512) keys.delete(keys.values().next().value!)
  return true
}

const scopeOf = (machine: string, path: string) => JSON.stringify([machine, path])

/** Receives only scoped Studio ids. All facts come from committed Host snapshots. */
export class CodexHostSessionNotifications {
  private open = new Map<string, string>()
  private baselines = new Map<string, Baseline>()
  private outcomes = new Set<string>()
  private requests = new Set<string>()
  private waits = new Set<string>()

  constructor(private options: { send: StudioNotifications['send']; fullAccess: () => boolean }) {}

  setOpen(refs: RemoteWorkspaceRef[]) {
    this.open.clear()
    for (const ref of refs) {
      if (ref.transport === 'codexhost')
        this.open.set(scopeOf(ref.endpointId, ref.path), workspaceRefKey(ref)!)
    }
    for (const [id, baseline] of this.baselines)
      if (this.open.get(baseline.scope) !== baseline.workspaceKey) this.baselines.delete(id)
  }

  isOpen(row: CodexHostSessionSummary) {
    return this.open.has(scopeOf(row.machineId, row.workspacePath))
  }

  liveTurn(sessionId: string, epoch: string, turnId: string) {
    const baseline = this.baselines.get(sessionId)
    if (baseline?.epoch === epoch && turnId && turnId !== baseline.turnId) baseline.live = turnId
  }

  observe(view: CodexHostSessionView, epoch: string, automatic: boolean) {
    const { session, activeTurnId } = view
    const { id } = session
    const scope = scopeOf(session.machineId, session.workspacePath)
    const workspaceKey = this.open.get(scope)
    if (
      !workspaceKey ||
      view.removed ||
      session.archivedAt ||
      session.annotation === 'studio:daily-report'
    ) {
      this.baselines.delete(id)
      return
    }
    if (!epoch) return
    const previous = this.baselines.get(id)
    const initial = !previous || previous.epoch !== epoch || previous.workspaceKey !== workspaceKey
    const last = view.turns.at(-1)
    const turnId = activeTurnId ?? last?.id ?? view.interactions[0]?.turnId
    const interactions = view.interactions.filter((item) => !item.turnId || item.turnId === turnId)
    const state = last?.id === turnId ? last?.state : undefined
    const running = !!activeTurnId || !!interactions.length || isCodexHostTurnRunning(state)
    const next: Baseline = { scope, workspaceKey, epoch, turnId, running }
    if (running) {
      const prior = last?.id === turnId ? view.turns.at(-2) : last
      next.priorResult =
        prior && !isCodexHostTurnRunning(prior.state)
          ? prior.id
          : !initial
            ? previous.running
              ? previous.priorResult
              : previous.turnId
            : undefined
    }
    if (!initial && previous.live && previous.live !== turnId && previous.turnId === turnId)
      next.live = previous.live
    this.baselines.set(id, next)
    if (!turnId) return
    if (running) {
      const managed = managesCodexHostApproval(view)
      if (!automatic && this.options.fullAccess()) return
      const question =
        interactions.some((item) => item.questions !== undefined) || state === 'waiting-question'
      if (!question && (managed || (!interactions.length && state !== 'waiting-approval'))) return
      const requests = interactions
        .filter((item) => !managed || item.questions !== undefined)
        .map((item) => item.requestId)
      const status = question ? 'waiting_question' : 'waiting_approval'
      // Historical waits are silent, but must not consume wake's first live notification.
      if (initial) {
        next.initialWait = { status, requests }
        return
      }
      const prior = previous.turnId === turnId && previous.initialWait
      if (prior && prior.status === status) {
        if (!prior.requests.length && requests.length) prior.requests.push(requests[0]!)
        next.initialWait = prior
        if (requests.every((request) => prior.requests.includes(request))) return
      }
      this.waiting({ sessionId: id, workspaceKey, turnId, status, requests })
      return
    }
    if (initial || (state !== 'completed' && state !== 'failed')) return
    // A replaced id is authoritative only if the former active turn disappeared.
    if (previous.running && previous.turnId !== turnId && previous.priorResult === turnId) {
      this.baselines.set(id, previous)
      return
    }
    const replaced =
      previous.running &&
      previous.turnId !== turnId &&
      !view.turns.some((t) => t.id === previous.turnId)
    if (!(previous.running && (previous.turnId === turnId || replaced)) && previous.live !== turnId)
      return
    const key = (turn: string) => JSON.stringify([workspaceKey, id, epoch, turn, state])
    const fresh = remember(this.outcomes, key(turnId))
    const oldFresh = !replaced || !previous.turnId || remember(this.outcomes, key(previous.turnId))
    if (!fresh || !oldFresh) return
    const success = state === 'completed'
    if (success && (session.delegation || session.studioDelegated || session.branch)) return
    this.options.send(
      success ? 'notifySuccess' : 'notifyFailure',
      success ? '远程 Agent 已回复' : '远程会话运行失败',
      success ? '点击查看本轮结果' : '点击查看失败原因',
      { kind: 'codexhost', id, workspaceKey },
    )
  }

  /** The wake path can arrive before the projection, including for a closed project. */
  waiting(input: Waiting) {
    const { sessionId: id, turnId, status, requests } = input
    const group = JSON.stringify([id, turnId, status])
    const first = remember(this.waits, group)
    const anonymous = group + '?'
    let changed = false
    if (!requests.length) {
      if (!first) return
      remember(this.requests, anonymous)
      changed = true
    } else {
      for (const request of requests) {
        const key = JSON.stringify([id, turnId, request])
        if (remember(this.requests, key) && !this.requests.delete(anonymous)) changed = true
      }
    }
    if (!changed) return
    const workspaceKey = input.workspaceKey ?? this.baselines.get(id)?.workspaceKey
    this.options.send(
      'notifyApproval',
      status === 'waiting_question' ? '远程会话等待回答' : '远程会话等待审批',
      '点击打开远程会话并处理。',
      { kind: 'codexhost', id, ...(workspaceKey && { workspaceKey }) },
    )
  }
}
