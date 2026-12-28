import type { BotCommand } from '../../shared/ipc/bot-supervisor'
import { handoffBinding } from '../../shared/agent-handoff'
import { randomUUID } from 'node:crypto'
import type {
  BotScope,
  BotSlots,
  BotProjectSnapshot,
  BotStep,
  BotSupervisionDocument,
  BotSupervisorDiagnosticsSnapshot,
  BotIssue,
} from '../../shared/bot-supervisor/bot-supervisor-types'
import type { BotDecision } from '../../shared/bot-supervisor/bot-supervisor-decision'
import { BotFileError } from '../../shared/bot-supervisor/bot-supervision-file'
import type { BotSessionTakeoverGuard } from '../agent/agent-bridge'
import type { BotAffairBridge } from './bot-affair-bridge'
import { BotProjectStateStore } from './bot-project-store'
import {
  botTurn,
  safeSummary,
  type BotDecisionRunner,
  type Evidence,
  type SupervisorAgent,
  type Wake,
} from './bot-decision-runner'
import {
  hashText,
  ReviewedBaselineConflict,
  type BotTree,
  type BotWorktreeManager,
} from './bot-worktree-manager'

type Trace = BotSupervisorDiagnosticsSnapshot['recentDecisions'][number]
interface Project {
  id: string
  root: string
  store: BotProjectStateStore
  recent: Trace[]
  issues: BotIssue[]
  active: Map<string, Lease>
  writer?: Lease
}
interface Lease {
  stage?: BotProjectSnapshot['stages'][string]
  project: Project
  file: string
  task: BotSupervisionDocument
  controller: AbortController
  worker?: { id: string; runId: string; generation: number; stepId: string }
}
interface Options {
  scope: BotScope
  userData: string
  trees: BotWorktreeManager
  decisions: Pick<BotDecisionRunner, 'decide'>
  affairs: Pick<BotAffairBridge, 'dispatch'>
  changed: (projectId: string, taskId?: string) => void
}
function record(p: Project, trace: Trace) {
  p.recent.unshift(trace)
  p.recent.length = Math.min(20, p.recent.length)
}
function issue(p: Project, error: unknown) {
  p.issues.unshift(
    error instanceof BotFileError
      ? { code: error.code, message: error.message, line: error.line, file: error.file }
      : { code: 'INVALID_STATE', message: '本次督导已停止，请核对账本、隔离目录与运行环境' },
  )
  p.issues.length = Math.min(p.issues.length, 20)
}
const pending = (task: BotSupervisionDocument) => task.steps.find((s) => !s.done)
function canResetBaseline(task: BotSupervisionDocument, conflictStep?: string) {
  const current = pending(task)
  return (
    task.status === 'blocked' &&
    current?.mode === 'worktree' &&
    !current.target &&
    current.id === conflictStep
  )
}
function treeOf(s: { worktreePath?: string; base?: string; baseHead?: string }): BotTree {
  if (!s.worktreePath || !s.base) throw Error('缺少隔离目录登记')
  return { path: s.worktreePath, base: s.base, baseHead: s.baseHead }
}

export class BotSupervisorRuntime implements BotSessionTakeoverGuard {
  private projects = new Map<string, Project>()
  private agent?: SupervisorAgent
  private stopped = false
  // One ephemeral receipt per paused worker. Never replay a conversation or persist its messages.
  private handbacks = new Map<
    string,
    { generation: number; runId: string; off: () => void; result?: Evidence }
  >()
  private jobs = new Set<Promise<void>>()
  constructor(private options: Options) {}
  attach(agent?: SupervisorAgent) {
    for (const receipt of this.handbacks.values()) receipt.off()
    this.handbacks.clear()
    this.agent?.setBotSessionTakeoverGuard(undefined)
    this.agent = agent
    agent?.setBotSessionTakeoverGuard(this)
  }
  open(id: string, root: string) {
    if (this.stopped || this.options.scope !== 'project') throw Error('仅支持本地项目督导')
    const known = this.projects.get(id)
    if (known) {
      if (known.root !== root) throw Error('项目身份冲突')
      known.store.getState()
      return known
    }
    const store = new BotProjectStateStore(this.options.userData, id, root)
    const p: Project = { id, root, store, active: new Map(), issues: [], recent: [] }
    const state = store.getState()
    if (root !== state.rootPath) throw Error('请使用项目真实路径')
    if (state.enabled) {
      for (const item of store.listTasks()) {
        if (item.readOnly) continue
        const task = item.document
        try {
          if (task.status === 'running') {
            store.fence(task.id, true)
            store.update(
              item.file,
              task,
              { status: 'blocked' },
              'interrupted 上次运行中断，请确认后交回',
            )
            record(p, { taskId: task.id, trigger: 'resume', durationMs: 0, reason: 'interrupted' })
          }
          if (['done', 'dropped'].includes(task.status))
            this.track(this.cleanup(p, task.id).catch((e) => issue(p, e)))
        } catch (error) {
          issue(p, error)
        }
      }
    }
    this.projects.set(id, p)
    return p
  }
  private track(job: Promise<void>) {
    this.jobs.add(job)
    const forget = () => this.jobs.delete(job)
    void job.then(forget, forget)
  }
  private owner(id: string) {
    for (const p of this.projects.values()) {
      try {
        const session = p.store.getManagedSession(id)
        if (session) return { p, session }
      } catch (error) {
        issue(p, error)
      }
    }
  }
  getManagedSession(id: string) {
    return this.owner(id)?.session
  }
  isBotManagedSession(id: string) {
    return !!this.getManagedSession(id)
  }
  assertDispatchable(id: string) {
    const owner = this.owner(id)
    if (!owner) throw Error('未登记的托管会话')
    const lease = owner.p.active.get(owner.session.taskId)
    if (!lease || lease.worker?.id !== id) throw Error('派发租约已过期')
    this.check(lease)
    owner.p.store.assertDispatchable(id)
  }
  onRunStatus(run: { status: string; conversationId: string; runId: string }) {
    // AgentBridge cancellation owns its terminal status and can suppress complete/error.
    const id = run.conversationId
    if (!id.startsWith('bot-worker-')) return
    if (run.status === 'running' && this.agent) {
      const session = this.getManagedSession(id)
      if (!session?.enabled || !session.pausedAt) return
      this.handbacks.get(id)?.off()
      const off = this.agent.onRuntimeEvent((event) => {
        if (
          event.conversationId !== id ||
          event.runId !== run.runId ||
          !['complete', 'error'].includes(event.type)
        )
          return
        off()
        const receipt = this.handbacks.get(id)
        if (receipt?.runId !== run.runId) return
        const data = event.data as { result?: unknown; is_error?: boolean } | null
        receipt.result = {
          ok: event.type === 'complete' && !data?.is_error,
          summary: typeof data?.result === 'string' ? safeSummary(data.result) : '',
        }
      })
      this.handbacks.set(id, { generation: session.generation, runId: run.runId, off })
      return
    }
    const receipt = this.handbacks.get(id)
    if (receipt?.runId === run.runId && run.status !== 'cancelling') {
      receipt.off()
      if (!receipt.result) this.handbacks.delete(id)
    }
    if (run.status !== 'cancelled') return
    for (const p of this.projects.values())
      for (const lease of p.active.values()) {
        if (lease.worker?.id === run.conversationId && lease.worker.runId === run.runId) {
          this.pauseOnUserTakeover(run.conversationId)
          return
        }
      }
  }
  pauseOnUserTakeover(id: string) {
    const owner = this.owner(id)
    if (!owner) throw Error('未登记的托管会话')
    const { p, session } = owner
    const lease = p.active.get(session.taskId)
    if (lease?.worker && lease.worker.id !== id) this.cancelWorker(lease)
    p.store.pauseOnUserTakeover(id)
    if (lease) this.release(lease)
    this.options.changed(p.id, session.taskId)
  }
  private cancelWorker(lease: Lease) {
    const w = lease.worker
    if (!w) return
    const supervisorRef = { scope: 'project' as const, taskId: lease.task.id, stepId: w.stepId }
    void this.agent
      ?.abortBotRun(w.id, w.runId, { supervisorRef, generation: w.generation })
      .catch(() => {})
  }
  private release(lease: Lease) {
    const p = lease.project
    if (p.active.get(lease.task.id) === lease) p.active.delete(lease.task.id)
    if (p.writer === lease) delete p.writer
    lease.controller.abort()
  }
  private check(lease: Lease) {
    lease.controller.signal.throwIfAborted()
    const { project: p, task, file, worker } = lease
    p.store.current(file, task)
    if (worker) {
      const session = p.store.getManagedSession(worker.id)
      if (!session || session.pausedAt || session.generation !== worker.generation)
        throw Error('代次失效')
    }
  }
  private save(
    lease: Lease,
    patch: Parameters<BotProjectStateStore['update']>[2],
    message: string,
  ) {
    this.check(lease)
    const { project: p, task, file } = lease
    lease.task = p.store.update(file, task, patch, message)
    this.options.changed(p.id, task.id)
  }
  setEnabled(p: Project, enabled: boolean) {
    if (!enabled)
      for (const lease of p.active.values()) {
        this.cancelWorker(lease)
        try {
          this.save(lease, { status: 'blocked' }, '本人已停用项目 Bot')
        } catch (e) {
          issue(p, e)
        }
        this.release(lease)
      }
    p.store.setEnabled(enabled)
    this.options.changed(p.id)
    return enabled
  }
  setSlots(p: Project, slots: BotSlots) {
    p.store.setSlots(slots)
    this.options.changed(p.id)
  }
  create(p: Project, goal: string, commands: string[]) {
    const id = p.store.createTask(goal, commands)
    this.options.changed(p.id, id)
    return id
  }
  confirm(p: Project, id: string, hash: string) {
    const { file } = p.store.findTask(id, hash)
    p.store.confirmTask(file, hash)
    this.options.changed(p.id, id)
  }
  saveSource(p: Project, id: string, hash: string, source: string) {
    if (p.active.has(id)) throw Error('请先暂停督导')
    p.store.saveSource(id, hash, source)
    this.options.changed(p.id, id)
  }
  snapshot(p: Project): BotProjectSnapshot {
    const { enabled, slots, baselines } = p.store.getState()
    const tasks = p.store
      .listTasks()
      .map((t) =>
        !t.readOnly && canResetBaseline(t.document, baselines?.[t.document.id]?.conflictStep)
          ? { ...t, canResetBaseline: true }
          : t,
      )
    const pendingCount = tasks.filter((t) =>
      ['blocked', 'waiting_review'].includes((t.readOnly ? t.preview : t.document)?.status ?? ''),
    ).length
    const diagnostics: BotSupervisorDiagnosticsSnapshot = {
      scope: this.options.scope,
      enabledProjectKeys: enabled ? [hashText(p.id)] : [],
      activeTaskIds: [...p.active.keys()],
      recentDecisions: p.recent,
      issues: [
        ...(enabled ? p.store.memoryIssues() : []),
        ...p.issues,
        ...tasks.flatMap((t) => (t.readOnly ? [t.error] : [])),
      ],
    }
    const sessions = enabled
      ? p.store.managed().map(([id, s]) => ({
          id,
          taskId: s.taskId,
          stepId: s.stepId,
          managedBy: s.managedBy,
          paused: !!s.pausedAt,
          treeMissing: p.store.treeMissing(s),
        }))
      : []
    const stages = Object.fromEntries(
      [...p.active].map(([id, lease]) => [id, lease.stage ?? 'deciding']),
    )
    return { projectId: p.id, slots, pendingCount, enabled, tasks, diagnostics, sessions, stages }
  }
  resumeSupervision(p: Project, id: string, hash: string) {
    this.command(p, id, hash, 'resume')
  }
  command(
    p: Project,
    id: string,
    hash: string,
    action: BotCommand['action'],
    instruction?: string,
  ) {
    const { file, task } = p.store.findTask(id, hash)
    p.store.current(file, task)
    const live = p.active.get(id)
    if (action === 'pause' || action === 'drop') {
      if (
        action === 'drop' &&
        p.store.managed(id).some(([key]) => key !== live?.worker?.id && this.agent?.isBusy(key))
      )
        throw Error('本人会话尚未结束，无法清理隔离目录')
      if (live) this.cancelWorker(live)
      p.store.fence(id, true)
      if (live) this.release(live)
      p.store.update(
        file,
        task,
        { status: action === 'pause' ? 'paused_by_user' : 'dropped' },
        action === 'pause' ? '本人已暂停' : '本人已放弃',
      )
      if (action === 'drop') this.track(this.cleanup(p, id).catch((e) => issue(p, e)))
      this.options.changed(p.id, id)
      return
    }
    if (live || this.stopped || !this.agent) throw Error('督导运行中或 Agent 未就绪')
    if (
      action === 'start'
        ? task.status !== 'draft'
        : !['blocked', 'paused_by_user', 'running', 'waiting_review'].includes(task.status)
    )
      throw Error('当前状态不可派发')
    if (p.store.managed(id).some(([key]) => this.agent!.isBusy(key)))
      throw Error('请等待本人会话结束后交回')
    const current = pending(task)
    if (action === 'reset_baseline') {
      if (!canResetBaseline(task, p.store.getState().baselines?.[id]?.conflictStep))
        throw Error('仅可重设当前冲突步骤的基线')
      const reset = p.store.update(
        file,
        task,
        {},
        '本人确认以当前 HEAD 重设基线，不再叠加前序未提交改动，主工作区保持原样',
      )
      p.store.setBaseline(id)
      this.resumeSupervision(p, id, hashText(reset.source))
      return
    }
    if (action === 'rebuild') {
      const row = p.store.managed(id).find(([key]) => key === current?.target)?.[1]
      if (
        !current ||
        !row ||
        row.file !== file ||
        row.stepId !== current.id ||
        current.mode !== 'worktree' ||
        !p.store.treeMissing(current.target)
      )
        throw Error('仅可重建已丢失的隔离目录')
      this.track(this.options.trees.forgetMissing(p.root, treeOf(row)).catch((e) => issue(p, e)))
      const reset = p.store.bindTarget(file, task, current.id, '')
      p.store.retireTree(current.target)
      this.resumeSupervision(p, id, hashText(reset.source))
      return
    }
    if (current?.mode === 'worktree' && current.target && p.store.treeMissing(current.target))
      throw new BotFileError('INVALID_STATE', '隔离目录已丢失，请确认重建')
    const receipt = current && this.handbacks.get(current.target)
    const handback =
      receipt &&
      current &&
      receipt.generation === p.store.getManagedSession(current.target)?.generation
        ? receipt.result
        : undefined
    for (const [key] of p.store.managed(id)) {
      this.handbacks.get(key)?.off()
      this.handbacks.delete(key)
    }
    p.store.fence(id, false)
    const steps = task.steps.map((s) => (s.done ? s : { ...s, attempts: 0 }))
    const lease: Lease = {
      project: p,
      file,
      task: p.store.update(
        file,
        task,
        { status: 'running', steps },
        '本人确认 ' + action + (instruction ? ' ' + safeSummary(instruction) : ''),
      ),
      controller: new AbortController(),
    }
    p.active.set(id, lease)
    this.options.changed(p.id, id)
    this.launch(lease, action, instruction, handback)
  }
  private launch(lease: Lease, trigger: Wake, instruction?: string, handback?: Evidence) {
    const p = lease.project
    this.track(
      this.supervise(lease, trigger, instruction, handback)
        .catch((error) => {
          if (lease.controller.signal.aborted) return
          issue(p, error)
          const trace = p.recent[0]
          if (trace && error instanceof Error && error.message === 'invalid_decision')
            trace.reason = 'invalid_decision'
          try {
            this.save(
              lease,
              { status: 'blocked' },
              error instanceof Error && error.message === 'invalid_decision'
                ? 'invalid_decision 决策格式无效'
                : error instanceof BotFileError
                  ? error.message
                  : '执行中断，请核对步骤与运行条件后交回',
            )
          } catch (e) {
            issue(p, e)
          }
        })
        .finally(() => {
          this.release(lease)
          this.options.changed(p.id, lease.task.id)
        }),
    )
  }
  private async supervise(lease: Lease, trigger: Wake, instruction?: string, handback?: Evidence) {
    const {
      project: p,
      controller: { signal },
    } = lease
    let evidence: Evidence | undefined
    const resumed = pending(lease.task)
    if (resumed?.mode === 'period') throw Error('历史周期交办只读，请使用定时任务')
    if (trigger !== 'start' && resumed && (resumed.mode === 'worktree' || handback)) {
      const session = p.store.getManagedSession(resumed.target)
      if (session && session.taskId === lease.task.id && session.stepId === resumed.id) {
        evidence = await this.verify(
          lease,
          session.mode === 'worktree' ? treeOf(session) : undefined,
          handback ?? { ok: true, summary: '交回后重新核验现有差异' },
        )
      }
    }
    let decision: BotDecision | undefined
    while (true) {
      this.check(lease)
      if (!decision) {
        lease.stage = 'deciding'
        this.options.changed(p.id, lease.task.id)
        const trace: Trace = {
          taskId: lease.task.id,
          trigger,
          durationMs: 0,
          exitCode: evidence?.gates?.at(-1)?.exitCode,
          worktree: evidence?.revision ? 'ready' : undefined,
        }
        const start = Date.now()
        try {
          decision = await this.options.decisions.decide(
            { store: p.store, source: lease.task.source, trigger, evidence, instruction },
            signal,
          )
          trace.action = decision.action
        } finally {
          trace.durationMs = Date.now() - start
          record(p, trace)
        }
        this.check(lease)
      }
      if (decision.action === 'escalate_to_user') {
        this.save(
          lease,
          { status: 'blocked' },
          decision.reason + ' ' + decision.options.join(' / '),
        )
        return
      }
      if ('plan' in decision && decision.plan) {
        if (lease.task.steps.length) throw Error('不能覆盖已有步骤')
        const steps = decision.plan.map((s) => ({ ...s, target: '', done: false, attempts: 0 }))
        const confirm = steps.some((s) => !['research', 'readonly'].includes(s.mode))
        this.save(
          lease,
          { steps, status: confirm ? 'blocked' : 'running' },
          confirm ? '请核对并确认写入范围后交回' : '已拆分步骤',
        )
        if (confirm) return
      }
      const step = pending(lease.task)
      if (!step || step.id !== decision.stepId) throw Error('决策与步骤不匹配')
      if (decision.action === 'advance_or_complete') {
        if (!evidence?.ok) throw Error('没有通过门禁的终态证据')
        if (step.mode === 'worktree') {
          if (!evidence.revision) throw Error('未核验差异')
          this.save(lease, { status: 'waiting_review' }, decision.summary)
          p.store.review(
            step.target,
            evidence.revision,
            lease.task,
            evidence.gates?.map((g) => g.exitCode) ?? [],
          )
          return
        }
        const steps = lease.task.steps.map((s) => (s.id === step.id ? { ...s, done: true } : s))
        const next = steps.find((s) => !s.done)
        this.save(lease, { steps, status: next ? 'running' : 'done' }, decision.summary)
        if (!next) {
          if (p.store.getState().baselines?.[lease.task.id]) p.store.setBaseline(lease.task.id)
          p.store.recap(lease.task, 'done')
          return
        }
        if (next.mode === 'period') throw Error('历史周期交办只读，请使用定时任务')
        // The next instruction is already in the approved ledger; no extra model wake.
        decision =
          next.kind === 'session'
            ? {
                action: 'dispatch_session',
                stepId: next.id,
                mode: next.mode as 'readonly' | 'worktree' | 'inplace-locked',
                instruction: next.description,
              }
            : {
                action: 'dispatch_affair',
                stepId: next.id,
                mode: next.mode as 'research' | 'code',
                instruction: next.description,
              }
        evidence = undefined
        continue
      }
      if (
        decision.action !== 'steer_retry' &&
        (decision.action !== 'dispatch_' + step.kind || decision.mode !== step.mode)
      )
        throw Error('拒绝变更步骤权限')
      if (step.attempts >= 2) {
        this.breakCircuit(lease)
        return
      }
      const attempts = step.attempts + 1
      this.save(
        lease,
        { steps: lease.task.steps.map((s) => (s.id === step.id ? { ...s, attempts } : s)) },
        '[' + step.id + '] ' + decision.action,
      )
      evidence = await this.execute(lease, step, decision.instruction)
      this.check(lease)
      const exit = evidence.gates?.at(-1)?.exitCode
      this.save(
        lease,
        {},
        '[' +
          step.id +
          '] ' +
          (evidence.ok ? '已返回' : '失败或无进展') +
          (exit === undefined ? '' : ' exit=' + evidence.gates!.map((g) => g.exitCode).join(',')) +
          ' ' +
          evidence.summary.slice(0, 400),
      )
      if (evidence.gates?.some((g) => g.missingDependencies)) {
        this.save(lease, { status: 'blocked' }, '缺少本地依赖，请本人准备 node_modules 后交回')
        return
      }
      if (!evidence.ok && attempts >= 2) {
        this.breakCircuit(lease, exit)
        return
      }
      if (p.writer === lease) delete p.writer
      decision = undefined
      instruction = undefined
      trigger = 'terminal'
    }
  }
  private breakCircuit(lease: Lease, exitCode?: number) {
    this.save(lease, { status: 'blocked' }, 'circuit_broken 连续两次未取得进展，请本人决定')
    record(lease.project, {
      taskId: lease.task.id,
      trigger: 'terminal',
      durationMs: 0,
      reason: 'circuit_broken',
      exitCode,
    })
    lease.project.store.recap(lease.task, 'circuit_broken')
  }
  private async execute(lease: Lease, step: BotStep, instruction: string): Promise<Evidence> {
    const {
      project: p,
      file,
      controller: { signal },
    } = lease
    const { trees, affairs } = this.options
    const bind = (target: string) => {
      this.check(lease)
      if (step.target !== target) lease.task = p.store.bindTarget(file, lease.task, step.id, target)
      this.options.changed(p.id, lease.task.id)
    }
    let result: Evidence, tree: BotTree | undefined, before: string | undefined
    if (step.kind === 'affair') {
      lease.stage = 'monitoring'
      this.options.changed(p.id, lease.task.id)
      result = await affairs.dispatch(p.root, step, instruction, bind, signal)
    } else {
      if (step.mode === 'inplace-locked') {
        if (p.writer && p.writer !== lease) throw Error('原地写锁已占用')
        p.writer = lease
        before = await trees.fingerprint(p.root)
        this.check(lease)
      }
      let id = step.target
      let session = p.store.getManagedSession(id)
      if (
        session &&
        (session.taskId !== lease.task.id ||
          session.stepId !== step.id ||
          session.mode !== step.mode ||
          session.file !== file)
      )
        throw Error('会话归属冲突')
      if (!session) {
        if (id.startsWith('bot-worker-')) throw Error('托管会话已失效')
        if (step.mode === 'worktree') {
          const baseline = p.store.getState().baselines?.[lease.task.id]
          try {
            tree = await trees.create(p.root, signal, baseline)
          } catch (error) {
            this.check(lease)
            const conflict = baseline && error instanceof ReviewedBaselineConflict
            record(p, {
              taskId: lease.task.id,
              trigger: 'start',
              durationMs: 0,
              worktree: conflict ? 'conflict' : 'missing',
            })
            if (baseline && error instanceof ReviewedBaselineConflict) {
              p.store.setBaseline(lease.task.id, { ...baseline, conflictStep: step.id })
              throw new BotFileError('INVALID_STATE', error.message)
            }
            throw new BotFileError(
              'INVALID_STATE',
              '无法创建隔离目录，请检查 Git 初始提交、依赖目录，或本人确认改用原地写锁',
            )
          }
        }
        try {
          this.check(lease)
          id = p.store.createManagedSession(file, step.id, tree?.path, tree?.base, tree?.baseHead)
          session = p.store.getManagedSession(id)!
          bind(id)
        } catch (e) {
          if (tree) {
            await trees.remove(p.root, tree)
            if (session) p.store.retireTree(id)
          }
          throw e
        }
      }
      if (step.mode === 'worktree') {
        tree = treeOf(session)
        before = (await trees.diff(p.root, tree)).revision
        this.check(lease)
      }
      const runId = 'run-' + randomUUID()
      lease.worker = { id, runId, generation: session.generation, stepId: step.id }
      try {
        lease.stage = 'monitoring'
        this.options.changed(p.id, lease.task.id)
        result = await botTurn(
          this.agent!,
          {
            origin: 'bot-supervisor',
            conversationId: id,
            title: step.description,
            text:
              (step.mode === 'readonly'
                ? '当前步骤只读，只调查并报告，不修改文件。'
                : step.mode === 'worktree'
                  ? '仅在当前隔离目录修改，不合入主项目，不安装依赖。'
                  : '仅在当前项目内按确认范围修改。') +
              '\n' +
              instruction,
            supervisorRef: { scope: 'project', taskId: lease.task.id, stepId: step.id },
            generation: session.generation,
            context: {
              runId,
              runtimeBinding: handoffBinding(session.slot ?? 'codex'),
              workspaceRef: { kind: 'local', path: p.root },
            },
          },
          signal,
        )
      } catch {
        result = { ok: false, summary: '工作会话运行失败' }
      }
      this.check(lease)
    }
    return this.verify(lease, tree, result, before)
  }
  private async verify(
    lease: Lease,
    tree: BotTree | undefined,
    result: Evidence,
    before?: string,
  ): Promise<Evidence> {
    this.check(lease)
    const {
      project: p,
      controller: { signal },
    } = lease
    const { trees } = this.options
    const mode = pending(lease.task)?.mode
    if (mode === 'research' || mode === 'readonly')
      return { ok: result.ok && !!result.summary.trim(), summary: safeSummary(result.summary) }
    lease.stage = 'verifying'
    this.options.changed(p.id, lease.task.id)
    const initial = tree ? await trees.diff(p.root, tree) : undefined
    this.check(lease)
    const gates = await trees.verify(p.root, tree, lease.task.verify_commands, signal)
    this.check(lease)
    const diff = tree && gates.length ? await trees.diff(p.root, tree) : initial
    const after = diff?.revision ?? (before ? await trees.fingerprint(p.root) : undefined)
    this.check(lease)
    const changed = before === undefined ? undefined : before !== after
    const ok =
      result.ok &&
      gates.every((g) => g.exitCode === 0) &&
      (changed ?? !!result.summary.trim()) &&
      (!diff || !!diff.files.length)
    if (initial?.revision !== diff?.revision)
      throw new BotFileError('STALE_REVISION', '门禁期间差异已变化，请重新核验')
    return {
      ok,
      summary: safeSummary(result.summary),
      gates,
      changed,
      revision: diff?.revision,
      diff: diff && {
        files: diff.files.length,
        added: diff.files.reduce((n, f) => n + f.added, 0),
        removed: diff.files.reduce((n, f) => n + f.removed, 0),
      },
    }
  }
  private review(p: Project, id: string, hash: string) {
    const { file, task } = p.store.findTask(id, hash)
    p.store.current(file, task)
    const step = pending(task)
    const session = step && p.store.getManagedSession(step.target)
    if (
      task.status !== 'waiting_review' ||
      step?.mode !== 'worktree' ||
      session?.taskId !== id ||
      session.stepId !== step.id ||
      !session.reviewedRevision ||
      session.reviewedLedger !== hash ||
      session.pausedAt
    )
      throw Error('没有通过门禁的待审阅差异')
    return {
      file,
      task,
      step,
      tree: treeOf(session),
      revision: session.reviewedRevision,
      exitCodes: session.reviewedExitCodes,
    }
  }
  async diff(p: Project, id: string, hash: string) {
    const review = this.review(p, id, hash)
    const diff = await this.options.trees.diff(p.root, review.tree)
    if (diff.revision !== review.revision) throw Error('门禁后差异已变化，请重新核验')
    return { ...diff, taskId: id, stepId: review.step.id, exitCodes: review.exitCodes }
  }
  merge(p: Project, id: string, hash: string, revision: string) {
    const job = this.apply(p, id, hash, revision)
    this.track(job)
    return job
  }
  private async apply(p: Project, id: string, hash: string, revision: string) {
    const { file, task, tree, step, revision: approved } = this.review(p, id, hash)
    if (revision !== approved || p.active.has(id) || p.writer)
      throw Error('审阅版本已过期或有写入任务进行中')
    const lease: Lease = { project: p, file, task, controller: new AbortController() }
    p.writer = lease
    p.active.set(id, lease)
    try {
      lease.stage = 'merging'
      this.options.changed(p.id, id)
      const baseline = await this.options.trees.merge(p.root, tree, revision, () => {
        this.check(lease)
        this.review(p, id, hash)
      })
      const steps = task.steps.map((s) => (s.id === step.id ? { ...s, done: true } : s))
      const more = steps.some((s) => !s.done)
      p.store.setBaseline(id, more ? baseline : undefined)
      this.save(lease, { steps, status: more ? 'running' : 'done' }, '本人已确认合入')
      try {
        await this.options.trees.remove(p.root, tree)
        p.store.retireTree(step.target)
        if (!more) p.store.recap(lease.task, 'done')
      } catch (error) {
        issue(p, error)
      }
      if (more) {
        this.check(lease)
        delete p.writer
        this.launch(lease, 'instruction', '已确认合入，请继续下一步')
        return
      }
    } catch (error) {
      record(p, { taskId: id, trigger: 'instruction', durationMs: 0, worktree: 'conflict' })
      this.release(lease)
      throw error
    }
    this.release(lease)
  }
  private async cleanup(p: Project, id: string) {
    if (p.store.getState().baselines?.[id]) p.store.setBaseline(id)
    for (const [key, s] of p.store.managed(id)) {
      if (!s.base) continue
      if (p.store.treeMissing(s)) await this.options.trees.forgetMissing(p.root, treeOf(s))
      else await this.options.trees.remove(p.root, treeOf(s))
      p.store.retireTree(key)
    }
  }
  async stop() {
    this.stopped = true
    for (const p of this.projects.values())
      for (const lease of p.active.values()) {
        this.cancelWorker(lease)
        this.release(lease)
      }
    this.attach()
    await Promise.allSettled(this.jobs)
    this.projects.clear()
  }
}
