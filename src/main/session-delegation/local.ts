import type { ToolExecutionContext } from '../agent-core/tools/types'
import { isLocalProjectRun } from '../agent-core/tools/run-access'
import { randomUUID } from 'node:crypto'
import { handoffKindOf, ordinaryAgentChat } from '../../shared/agent-handoff'
import type { AgentOpenSessionHarness } from '../../shared/ipc/agent-session-open'
import type { AgentRuntimeStateStore } from '../agent/agent-runtime-state-store'
import type { AgentBridge } from '../agent/agent-bridge'
import type { SessionOpenCoordinator } from '../agent/session-open-coordinator'
import type { DelegationRecords } from './records'
import {
  DelegationRefusal,
  followSubmitted,
  formatSnapshot,
  sessionIds,
  turnStatus,
  waitForSessions,
  type WaitOptions,
} from './delegation'

export function localCaller(context?: ToolExecutionContext) {
  const ws = context?.trustedWorkspace
  if (
    !context?.agentBackend ||
    !context.agentRunId ||
    !context.conversationId ||
    !ordinaryAgentChat(context.conversationId) ||
    !isLocalProjectRun(context) ||
    ws?.kind !== 'local' ||
    !ws.rootPath ||
    ws.rootPath !== ws.workspaceKey
  )
    return
  return {
    path: ws.rootPath,
    id: context.conversationId,
    runId: context.agentRunId,
    signal: context.abortSignal,
  }
}
export interface LocalCaller {
  id: string
  runId: string
  path: string
  signal?: AbortSignal
}
function meta(sessionId: string, workspacePath: string, harness = '') {
  return { sessionId, workspacePath, machineId: 'local', machineName: '本机', harness }
}
export class LocalDelegation {
  private sending = new Set<string>()
  constructor(
    readonly records: DelegationRecords,
    private readonly state: AgentRuntimeStateStore,
    private readonly open: SessionOpenCoordinator,
    private readonly bridge: () => AgentBridge | null,
  ) {}
  private check(c: LocalCaller) {
    c.signal?.throwIfAborted()
    const run = this.state.getActiveRun(c.id)
    if (
      !ordinaryAgentChat(c.id) ||
      !run ||
      run.runId !== c.runId ||
      run.status !== 'running' ||
      run.workspaceKey !== c.path
    )
      throw new DelegationRefusal('source', '发起会话或本轮项目授权已变化')
  }
  private async target(c: LocalCaller, id: string) {
    this.check(c)
    await this.records.assertTarget(c.id, id)
    const runId = this.state.latestRunId(id)
    const run = runId ? this.state.getRun(id, runId) : null
    const stored = this.state.getSession(id)
    if (
      (!run && !stored) ||
      (run && run.workspaceKey !== c.path) ||
      (stored && stored.workspaceKey !== c.path)
    )
      throw new DelegationRefusal('workspace', '无法核验同一项目的目标会话')
    const view = await this.open.inspect(id, c.path)
    this.check(c)
    if (!view)
      throw new DelegationRefusal('unavailable', '目标已关闭、已归档或不属于本项目普通用户会话')
    if (
      this.state.latestRunId(id) !== runId ||
      (runId && view.lastRunId && view.lastRunId !== runId)
    )
      throw new DelegationRefusal('stale', '目标会话轮次已变化，请核对')
    return { view, run, harness: handoffKindOf(view.runtimeBinding) }
  }
  async read(c: LocalCaller, id: string, expected?: string, consume = true) {
    const { view, run, harness } = await this.target(c, id)
    if (expected && run?.runId !== expected)
      throw new DelegationRefusal('stale', '目标会话已进入下一轮')
    const active = run?.status === 'running' || run?.status === 'cancelling'
    const status =
      active && view.waiting
        ? view.waiting
        : turnStatus(
            run?.status === 'succeeded'
              ? 'completed'
              : run?.status === 'cancelled' || run?.errorCode === 'runtime_owner_lost'
                ? 'interrupted'
                : run?.status === 'cancelling'
                  ? 'stopping'
                  : (run?.status ?? 'unknown'),
            'local',
          )
    if (consume) this.open.wake.read(c.id, id, run?.runId, status)
    else if (run) this.open.wake.status(id, run.runId, status)
    return formatSnapshot(meta(id, c.path, harness), {
      status,
      link: 'local',
      turnCount: view.turnCount,
      ...(active ? { activeTurnId: run.runId } : {}),
      ...(active && view.waiting
        ? { actionHint: '请用户前往子会话处理，发起会话不能代为审批或回答。' }
        : { reply: view.reply }),
      ...(run?.errorMessage ? { error: run.errorMessage } : {}),
    })
  }
  async wait(c: LocalCaller, ids: string[], options: WaitOptions, expected?: string) {
    return waitForSessions(
      sessionIds(ids).map((id) => meta(id, c.path)),
      { ...options, signal: c.signal },
      {
        local: true,
        read: (m) => this.read(c, m.sessionId, expected),
        subscribe: (notify) => this.open.subscribe(notify),
      },
    )
  }
  async interrupt(c: LocalCaller, id: string) {
    const { run } = await this.target(c, id)
    if (run && (run.status === 'running' || run.status === 'cancelling')) {
      const result = await this.bridge()?.abort(id, run.runId)
      // A natural completion can win the race with abort. Only a confirmed
      // snapshot for the requested turn consumes its wake.
      if (
        !result?.accepted &&
        (!result?.run || result.run.status === 'running' || result.run.status === 'cancelling')
      )
        throw Error(result?.error ?? '中断未确认')
    }
    return this.read(c, id, run?.runId)
  }
  async submit(
    c: LocalCaller,
    input: WaitOptions &
      (
        | { task: string; harness?: AgentOpenSessionHarness; reuseSession?: boolean }
        | { sessionId: string; message: string }
      ),
  ) {
    this.check(c)
    const turn = 'run-' + randomUUID()
    const text = 'task' in input ? input.task : input.message
    let id = 'sessionId' in input ? input.sessionId : ''
    let harness = 'task' in input ? (input.harness ?? 'codex') : ''
    if ('task' in input && input.reuseSession) {
      for (const candidate of await this.records.children(c.id)) {
        const target = await this.target(c, candidate).catch(() => null)
        if (
          target &&
          !target.view.busy &&
          !this.state.hasActiveRuns(candidate) &&
          target.harness === (harness === 'antigravity' ? 'agy' : harness)
        ) {
          id = candidate
          break
        }
      }
    }
    if (!id) await this.records.assertNewChild(c.id)
    let rollback: (() => Promise<void>) | undefined
    let reserved = false
    const prepare = async (child: string) => {
      id = child
      this.check(c)
      if (this.sending.has(id) || this.state.hasActiveRuns(id))
        throw new DelegationRefusal('busy', '目标会话正忙，请稍后追问')
      this.sending.add(id)
      reserved = true
      rollback = await this.records.reserve({ parent: c.id, child: id, turn })
      this.check(c)
    }
    try {
      if (id) {
        const target = await this.target(c, id)
        if (target.view.busy) throw new DelegationRefusal('busy', '目标会话正忙，请稍后追问')
        if (!target.harness) throw new DelegationRefusal('unavailable', '目标 AI 已停用')
        harness = target.harness
        await prepare(id)
        const { runtimeBinding, configuration, modelId, skills, continuity } = target.view
        await this.open.startLocalRun(
          id,
          c.path,
          text,
          { runId: turn, runtimeBinding, configuration, modelId, skills, continuity },
          '会话委派',
          // A follow-up must not move the user's existing session under this one in the list.
          undefined,
          undefined,
          c.id,
        )
      } else {
        const created = await this.open.requestOpenSession(
          {
            workspaceKind: 'local',
            workspaceKey: c.path,
            sourceConversationId: c.id,
            prompt: text,
            send: true,
            focus: false,
            harness: 'task' in input ? (input.harness ?? 'codex') : 'codex',
            title: text.split('\n')[0].slice(0, 64),
          },
          { runId: turn, prepare },
        )
        if (!created.ok || !id) throw Error(created.message ?? '委派启动失败')
      }
    } catch (error) {
      await rollback?.()
      throw error
    } finally {
      if (reserved) this.sending.delete(id)
    }
    await this.open.wake.track(c, id, turn, 'local')
    const parallel = this.state
      .activeRuns()
      .filter((r) => r.workspaceKey === c.path)
      .map((r) => r.conversationId)
      .filter((other) => other !== id && ordinaryAgentChat(other))
    const result = await followSubmitted(
      meta(id, c.path, harness),
      input,
      () => this.read(c, id, turn, false),
      () => this.wait(c, [id], input, turn),
      true,
    )
    return {
      ...result,
      ...(parallel.length
        ? {
            parallelSessions: parallel,
            warning: '同项目还有其他会话正在运行，请注意并行修改冲突。',
          }
        : {}),
    }
  }
}
