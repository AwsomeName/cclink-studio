import type { HandoffKind } from '../../shared/agent-handoff'
import type { AgentCommandResult, InterruptedDelegation } from '../../shared/agent-protocol'
import type { AgentRunConfigurationReceipt } from '../../shared/agent-conversation'
import type { AgentSendMessagePayload } from '../../shared/ipc/agent'
import type { AgentRuntimeStateStore } from '../agent/agent-runtime-state-store'
import type { SessionOpenCoordinator } from '../agent/session-open-coordinator'
import type { AgentRuntimeEvent } from '../agent-core/runtime/agent-runtime'
import { ClaudeRuntimeUnavailableError } from '../agent-core/backends/claude-runtime-unavailable-error'
import { localOwnership } from './local'
import { DelegationRefusal } from './delegation'
import type { WatchRecord } from './records'

// External turn IDs are opaque data. Keep ordinary IDs readable without
// allowing control characters or free-form instructions into the wake prompt.
export function displayTurn(turn: string) {
  return /^[\w.:-]+$/.test(turn) ? turn : 'base64url:' + Buffer.from(turn).toString('base64url')
}

type Resume = NonNullable<AgentSendMessagePayload['delegationResume']>
type Result = 'restart' | 'resumed' | 'resume-unknown'
type Submission = (message: string, attempt: ResumeAttempt) => Promise<AgentRunConfigurationReceipt>
export interface ResumeScope {
  id: string
  path: string
  check: () => void
}

// Inspect raw backend events before Studio projects or normalizes them. Several
// backends emit an error and then resolve sendMessage, including on startup.
function evidence(kind: HandoffKind, { type, data }: AgentRuntimeEvent): Result | undefined {
  const body = data as {
    type?: string
    code?: string
    subtype?: string
    is_error?: boolean
    error?: unknown
    protocol?: string
    event?: { type?: string }
  } | null
  const claude = kind === 'claude-code' || kind === 'claude-local'
  if (type === 'error') {
    // Studio Key rejects a missing key before launch. Own-login can emit
    // AUTH_REQUIRED during a query, but SDK resolution precedes prompt input.
    if (kind === 'claude-code' && body?.code === 'AUTH_REQUIRED') return 'restart'
    if (
      kind === 'claude-local' &&
      (body?.code === 'CLAUDE_SDK_MISSING' || body?.code === 'CLAUDE_SDK_INTEGRITY_FAILED')
    )
      return 'restart'
    if (
      claude &&
      (body?.code === 'native_scheduling_state_detected' ||
        body?.code === 'native_scheduling_state_unverifiable')
    )
      return 'restart'
    return 'resume-unknown'
  }
  if (type === 'complete') return body?.is_error === false ? 'resumed' : 'resume-unknown'
  if (claude) {
    if (
      type === 'stream' &&
      ((body?.type === 'assistant' && !body.error && !body.is_error) ||
        (body?.type === 'stream_event' && body.event?.type === 'content_block_delta'))
    )
      return 'resumed'
    return
  }
  // Codex emits this only after turn/start returned the matching turn ID.
  if (kind === 'codex' && type === 'system' && body?.subtype === 'supplement_ready')
    return 'resumed'
  if (
    type === 'stream' &&
    body?.protocol === 'studio-agent-event-v1' &&
    ['text-delta', 'thought-delta', 'tool'].includes(body.event?.type ?? '')
  )
    return 'resumed'
}

export class ResumeAttempt {
  private backend?: HandoffKind
  private receipt?: AgentRunConfigurationReceipt
  private settled = false
  private resolve!: (value: { outcome: Result; result: AgentCommandResult }) => void
  readonly result = new Promise<{ outcome: Result; result: AgentCommandResult }>((resolve) => {
    this.resolve = resolve
  })
  readonly turns: Map<string, string>
  constructor(
    readonly parent: string,
    readonly runId: string,
    rows: WatchRecord[],
    readonly check: () => void,
  ) {
    this.turns = new Map(rows.map((row) => [row.child, row.turn]))
  }

  dispatch(kind: HandoffKind, receipt: AgentRunConfigurationReceipt) {
    this.check()
    if (this.settled || receipt.conversationId !== this.parent || receipt.runId !== this.runId)
      throw Error('续接运行已失效')
    this.backend = kind
    this.receipt = receipt
  }

  event(event: AgentRuntimeEvent) {
    if (!this.backend || event.conversationId !== this.parent || event.runId !== this.runId) return
    const outcome = evidence(this.backend, event)
    if (outcome) this.finish(outcome)
  }

  returned() {
    if (this.backend) this.finish('resumed')
    else this.failed()
  }

  failed(error?: unknown) {
    const notSubmitted =
      !this.backend ||
      (this.backend === 'claude-code' && error instanceof ClaudeRuntimeUnavailableError)
    this.finish(notSubmitted ? 'restart' : 'resume-unknown', error)
  }

  private finish(outcome: Result, error?: unknown) {
    if (this.settled) return
    this.settled = true
    const result: AgentCommandResult =
      outcome === 'resumed'
        ? { success: true, configurationReceipt: this.receipt }
        : outcome === 'resume-unknown'
          ? {
              success: false,
              reason: 'unknown',
              error: '续接是否送达不明，请打开会话核对，勿重复发送',
            }
          : failure(error)
    this.resolve({ outcome, result })
  }
}

function failure(error: unknown): AgentCommandResult {
  return {
    success: false,
    error: error instanceof Error ? error.message : '续接未提交',
    ...(error instanceof DelegationRefusal && error.reason === 'busy'
      ? { reason: 'busy' as const }
      : {}),
  }
}

// The coordinator owns this instance for its lifetime. No startup scan issues
// tools or contacts a host. Remote task grants exist only in the live service.
export class RestartResume {
  private suspended = false
  private readonly active = new Map<string, ResumeAttempt>()
  private readonly settling = new Set<Promise<AgentCommandResult>>()
  private readonly operations = new Map<
    string,
    { key: string; result: Promise<AgentCommandResult> }
  >()

  constructor(
    private readonly open: SessionOpenCoordinator,
    private readonly state: () => AgentRuntimeStateStore | null,
    private readonly enabled: () => boolean,
  ) {}

  private owned(id: string, path: string) {
    const state = this.state()
    return state ? localOwnership(state, id, path) : false
  }

  private async parent(scope: ResumeScope) {
    const { id, path } = scope
    const indexed =
      this.owned(id, path) === undefined && (await this.open.indexed(path, [id])).has(id)
    const verify = () => {
      scope.check()
      if (this.suspended || !(this.owned(id, path) ?? indexed))
        throw new DelegationRefusal('workspace', '当前项目或会话已变化')
    }
    verify()
    if (!(await this.open.inspect(id, path)))
      throw new DelegationRefusal('unavailable', '会话已关闭或归档')
    verify()
    return verify
  }

  private async items(rows: WatchRecord[], path: string): Promise<InterruptedDelegation[]> {
    // The broker has no read-only grant scoped to a remote turn.
    const views = await Promise.all(
      rows.map((row) =>
        row.outcome === 'restart' &&
        row.origin === 'local' &&
        this.enabled() &&
        row.child !== row.parent &&
        this.owned(row.child, path)
          ? this.open.inspect(row.child, path, row.parent).catch(() => null)
          : null,
      ),
    )
    // Recheck all heads together after the slowest renderer response.
    return rows.map((row, i) => {
      const { id, child, origin, at = 0 } = row
      const base = { id, child, origin, at }
      const review = (reason: InterruptedDelegation['reason']): InterruptedDelegation => ({
        ...base,
        action: 'review',
        reason,
      })
      if (row.outcome === 'resume-unknown') return review('unknown')
      if (origin === 'codexhost' || !this.enabled()) return review('authorization')
      const latest = this.state()?.latestRunId(child)
      const view = views[i]
      if (!latest || !view?.lastRunId || !this.owned(child, path)) return review('missing')
      if (latest !== row.turn || view.lastRunId !== row.turn) return review('advanced')
      return { ...base, action: 'ready' }
    })
  }

  async query(scope: ResumeScope) {
    const verify = await this.parent(scope)
    const rows = await this.open.records.interrupted(scope.id)
    const items = await this.items(rows, scope.path)
    verify()
    return { items }
  }

  async dismiss(scope: ResumeScope, ids: string[]) {
    const verify = await this.parent(scope)
    if (!(await this.open.records.dismiss(scope.id, ids, verify)))
      throw new DelegationRefusal('stale', '委派记录已变化，请重新核对')
  }

  send(scope: ResumeScope, runId: string, request: Resume, submit: Submission) {
    const key = JSON.stringify([scope.path, scope.id, [...request.ids].sort()])
    const previous = this.operations.get(request.operationId)
    if (previous)
      return previous.key === key
        ? previous.result
        : Promise.resolve(failure(Error('续接操作与原请求不符')))
    const result = this.start(scope, runId, request.ids, submit).catch(failure)
    this.operations.set(request.operationId, { key, result })
    return result
  }

  private async start(scope: ResumeScope, runId: string, ids: string[], submit: Submission) {
    const { id, path } = scope
    const signal = this.open.localSignal
    const verify = await this.parent(scope)
    const records = this.open.records
    const selected = new Set(ids)
    const rows = (await records.interrupted(id)).filter((row) => selected.has(row.id))
    if (
      !rows.length ||
      rows.length !== ids.length ||
      (await this.items(rows, path)).some((item) => item.action !== 'ready')
    )
      throw new DelegationRefusal('stale', '请打开会话核对，无法续接所选轮次')
    const check = () => {
      verify()
      if (signal.aborted || !this.enabled()) throw Error('会话委派已停用')
      if (
        rows.some(
          (row) =>
            !this.owned(row.child, path) || this.state()?.latestRunId(row.child) !== row.turn,
        )
      )
        throw new DelegationRefusal('stale', '子会话已进入下一轮，请打开会话核对')
    }
    const idle = () => {
      check()
      if (this.active.has(id) || this.state()?.hasActiveRuns(id))
        throw new DelegationRefusal('busy', '会话正忙')
      if (this.state()?.getRun(id, runId)) throw Error('续接轮次已存在')
    }
    // A claim already writing to disk can outlive the queue snapshot taken
    // by shutdown. Include its follow-up settlement, never a pending inspect.
    idle()
    const pending = this.claimAndSubmit(id, ids, runId, idle, check, submit)
    this.settling.add(pending)
    try {
      return await pending
    } finally {
      this.settling.delete(pending)
    }
  }

  private async claimAndSubmit(
    id: string,
    ids: string[],
    runId: string,
    idle: () => void,
    check: () => void,
    submit: Submission,
  ) {
    const records = this.open.records
    const claimed = await records.claimResume(id, ids, runId, idle)
    const attempt = new ResumeAttempt(id, runId, claimed, check)
    try {
      idle()
      this.active.set(id, attempt)
      const message = [
        '请先逐项读取以下指定轮次的回复，核对后汇总，不要重新执行任务。轮次已变化时请用户打开会话核对。',
        ...claimed.map(
          (row) => 'studio_delegate_read ' + row.child + ' · 轮次 ' + displayTurn(row.turn),
        ),
      ].join('\n')
      void submit(message, attempt).then(
        () => attempt.returned(),
        (error) => attempt.failed(error),
      )
    } catch (error) {
      attempt.failed(error)
    }
    const { result, outcome } = await attempt.result
    if (!result.success && this.active.get(id) === attempt) this.end(id, runId)
    try {
      await records.settleResume(id, ids, runId, outcome)
    } catch {
      console.warn('[SessionDelegation]', { parent: id, runId, outcome: 'resume-write-failed' })
      if (outcome === 'restart')
        return { success: false, reason: 'unknown' as const, error: '续接记录保存失败，请核对会话' }
    }
    return result
  }

  expected(parent: string, runId: string, child: string) {
    const attempt = this.active.get(parent)
    return attempt?.runId === runId ? attempt.turns.get(child) : undefined
  }

  submitted(parent: string, runId: string, child: string, turn: string) {
    const attempt = this.active.get(parent)
    if (attempt?.runId === runId && attempt.turns.has(child)) attempt.turns.set(child, turn)
  }

  end(parent: string, runId: string) {
    const attempt = this.active.get(parent)
    if (attempt?.runId === runId) {
      attempt.failed()
      this.active.delete(parent)
    }
  }

  suspend() {
    this.suspended = true
    for (const [id, attempt] of this.active) this.end(id, attempt.runId)
  }

  async drain() {
    await Promise.allSettled(this.settling)
  }
}
