import { affairIdFromClock, affairClockId } from '../../shared/scheduled-task/project-affair-clock'
import type {
  ScheduledTaskRun,
  ScheduledTaskDefinition,
} from '../../shared/scheduled-task/scheduled-task-types'
import { ScheduledTaskSkippedError } from '../scheduled-task/scheduled-task-agent-runner'
import {
  configurePeriod,
  periodDetails,
  projectClock,
  registration,
  startRound,
  triggerLabel,
  type PeriodScheduler,
} from './project-period'
import {
  mergedBytes,
  checkBase,
  codePrompt,
  codeReview,
  codeReply,
  testEdits,
  applyCode,
  passed,
  modified,
} from './project-code'
import { randomUUID } from 'node:crypto'
import type {
  ProjectAdvance,
  ProjectExecution,
  ProjectAffairSnapshot,
} from '../../shared/work-task/project-affair'
import type { ProjectAffairFiles } from './project-affair-files'
import {
  digest,
  progress,
  ProjectJournal,
  type Checkpoint,
  type Loaded,
} from './project-affair-journal'
import {
  readCandidate,
  readVerdict,
  reportText,
  required,
  reviewPrompt,
  verifyQuotes,
  workPrompt,
  type GenerateAffair,
} from './project-research'

type Job = { pause: boolean; controller: AbortController; finished: Promise<void> }
const message = (e: unknown) => (e instanceof Error ? e.message : '交办推进失败')
function block(input: Loaded) {
  if (!input.sources.length)
    return '请把可交给模型的 .md 或 .txt 原文放入本交办的「证据」目录，再刷新。'
  if (input.steps.length + input.criteria.length > 31)
    return '执行计划和验收清单合计最多 31 项，请拆分交办'
}
function current(input: Loaded) {
  return input.state?.scope === input.scope ? input.state : undefined
}
function fail(state: Checkpoint, reason: string, passed: number[] = []) {
  const prior = state.passed
  const improved = passed.length > prior.length && prior.every((index) => passed.includes(index))
  if (improved) state.passed = passed
  state.stalls = improved ? 0 : state.stalls + 1
  state.phase = state.stalls >= 2 ? 'decision' : 'execute'
  state.awaitingReview = false
  state.feedback = reason
  state.message = (state.stalls >= 2 ? '连续两次无新增核验成果，已停止。' : '') + reason
  state.previous = state.candidate ?? state.previous
  state.candidate = undefined
  state.reviews = 0
}
function decide(state: Checkpoint, reason: string) {
  state.phase = 'decision'
  state.message = reason
  state.feedback = reason
}
/** One dispatcher for both modes. Only the host publishes files. Neither text
 * call receives tools, prior chat, writable paths, or the other run's session. */
export class ProjectAffairHarness {
  private jobs = new Map<string, Job>()
  private errors = new Map<string, string>()
  private journal: ProjectJournal
  private stopped = false
  constructor(
    private files: ProjectAffairFiles,
    receiptDir: string,
    private generate: GenerateAffair,
    private notify: (root: string) => void,
    private scheduler?: PeriodScheduler,
  ) {
    this.journal = new ProjectJournal(files, receiptDir)
  }
  private key(root: string, id: string) {
    return JSON.stringify([root, id])
  }
  private async load(root: string, path: string) {
    return this.journal.load(root, await this.files.read(root, path))
  }
  async list(root: string) {
    return this.files.list(root, async (task) => {
      const key = this.key(root, task.id)
      if (this.jobs.has(key)) return '执行中'
      if (this.errors.has(key)) return '待你决定'
      return this.journal.activity(root, task)
    })
  }
  async read(root: string, path: string): Promise<ProjectAffairSnapshot> {
    const view = await this.files.write<ProjectAffairSnapshot>(root, async () => {
      const task = await this.files.read(root, path)
      const key = this.key(root, task.id)
      const job = this.jobs.get(key)
      try {
        const input = await this.journal.load(root, task)
        const state =
          input.added || (input.schedule && input.state?.round?.issue)
            ? input.state
            : current(input)
        const error = state?.phase === 'done' ? undefined : this.errors.get(key)
        const interrupted = state && ['execute', 'review'].includes(state.phase) && !job
        const status: ProjectExecution['status'] = job
          ? job.pause
            ? 'stopping'
            : 'running'
          : error || input.added
            ? 'decision'
            : state?.phase === 'approval'
              ? 'approval'
              : state?.phase === 'applying'
                ? 'decision'
                : !state
                  ? 'ready'
                  : state.phase === 'done'
                    ? 'done'
                    : state.phase === 'decision'
                      ? 'decision'
                      : 'paused'
        const execution: ProjectExecution = {
          revision: input.revision,
          period: periodDetails(input),
          code: input.code
            ? {
                ...input.code,
                reviewed: !!state?.reviewed,
                merging: state?.phase === 'applying',
                diff: state?.change?.diff,
                gates: state?.change?.gates,
              }
            : undefined,
          status,
          steps: input.steps,
          step: state?.step ?? 0,
          stalls: state?.stalls ?? 0,
          attempt: state?.attempt ?? 0,
          reviewing: (!!state?.candidate || !!state?.awaitingReview) && state.phase !== 'done',
          sources: input.sources.map((s) => s.name),
          output: state?.output?.key,
          report: input.report,
          message:
            (input.added
              ? '新增只读资料「' + input.added.join('、') + '」，确认后从当前步骤继续。'
              : error) ??
            (interrupted
              ? state.candidate || state.awaitingReview
                ? '上轮中断，继续时先验收已有成果。'
                : '上轮中断，继续时从未完成步骤开始。'
              : (state?.message ??
                (input.state
                  ? '方案或资料已变化，请确认新版本并从第一步重新核验。'
                  : '请核对方案、资料与执行范围。'))),
          blocked: block(input),
        }
        // Disk progress is a projection, never evidence of completion.
        const summary =
          state && !interrupted && !input.added && !error
            ? progress(state, input.steps.length)
            : '# 进度\n\n' + (execution.blocked ?? execution.message)
        return { ...task, progress: summary, execution }
      } catch (e) {
        return {
          ...task,
          progress: '待你决定 · ' + message(e),
          execution: {
            revision: '0'.repeat(64),
            status: job ? 'running' : 'decision',
            message: message(e),
            blocked: message(e),
            step: 0,
            attempt: 0,
            stalls: 0,
            reviewing: false,
            steps: [],
            sources: [],
          },
        }
      }
    })
    return this.scheduler ? projectClock(this.scheduler, root, view) : view
  }
  async dispatch(run: ScheduledTaskRun, definition: ScheduledTaskDefinition, signal: AbortSignal) {
    const root = run.workspaceRef.path
    const id = affairIdFromClock(run.taskId)
    if (!id || definition.id !== run.taskId || definition.source !== 'local')
      throw Error('周期交办登记无效')
    const row = (await this.files.list(root)).find((r) => r.id === id)
    if (!row || row.error) throw Error('交办已移动或编号冲突，请重新定位')
    signal.throwIfAborted()
    const path = row.path
    await this.command(
      root,
      { id, path, action: 'auto', revision: '' },
      { run, definition, signal },
    )
    await this.settled(root, id)
    signal.throwIfAborted()
    const input = await this.load(root, path)
    const state = current(input)
    if (!state || state.round?.key !== digest(run.occurrenceKey))
      throw Error('执行期间资料或方案发生变化，请核对交办')
    if (!state.output || !input.report) throw Error('交办等待处理：' + state.message.slice(0, 160))
    return {
      artifact: {
        relativePath: input.task.relativePath.slice(0, -'事务.md'.length) + state.output.key,
        bytes: Buffer.byteLength(input.report),
        sha256: state.output.hash,
      },
    }
  }
  async command(
    root: string,
    request: ProjectAdvance,
    origin?: { run: ScheduledTaskRun; definition: ScheduledTaskDefinition; signal: AbortSignal },
  ) {
    const { path, id, action } = request
    const key = this.key(root, id)
    if (this.stopped) throw Error('工作服务已停止')
    if (action === 'disable') {
      if (!this.scheduler) throw Error('定时服务未就绪')
      const live = await this.files.read(root, path)
      if (live.id !== id) throw Error('交办已变化')
      const result = await this.scheduler.setEnabled({
        workspacePath: root,
        taskId: affairClockId(id),
        enabled: false,
      })
      if (!result.success) throw Error(result.error?.message ?? '暂停失败')
      return
    }
    if (action === 'pause') {
      const job = this.jobs.get(key)
      if (!job) throw Error('当前没有运行中的交办')
      job.pause = true
      this.notify(root)
      return
    }
    await this.files.write(root, async () => {
      if (this.jobs.has(key)) throw Error('交办正在运行')
      const input = await this.load(root, path)
      if (input.task.id !== id || (!origin && input.revision !== request.revision))
        throw Error('交办已变化，请刷新后重新确认')
      const blocked = block(input)
      if (blocked && action !== 'resolve') throw Error(blocked)
      const prior = input.state
      const prev = origin ? undefined : current(input)
      if (action === 'resolve') {
        if (!input.schedule || !prior?.round?.issue || !prior.output || prior.phase !== 'decision')
          throw Error('当前没有待处理的已验收异常')
        const resolved = {
          ...prior,
          phase: 'done' as const,
          message: '本人已处理异常：' + prior.round.issue,
          round: { ...prior.round, issue: undefined },
        }
        if (!input.report) throw Error('请先恢复本轮报告')
        await this.journal.commit(root, input, resolved)
        this.errors.delete(key)
        return
      }
      if (action === 'trial' || action === 'enable') {
        if (!this.scheduler) throw Error('定时服务未就绪')
        if (prior?.round && prior.phase !== 'done') throw Error('请先处理上一轮交办')
        await configurePeriod(this.scheduler, root, input, action)
        return
      }
      if (origin) {
        const { run, definition, signal } = origin
        signal.throwIfAborted()
        if (
          !input.schedule ||
          input.code ||
          registration(
            root,
            input.task,
            input.schedule,
            input.sources.map((s) => s.name),
          ).digest !== definition.executionDigest
        )
          throw Error('交办方案、时间或资料范围已变化，请重新确认')
        if (
          prior?.round &&
          (prior.phase !== 'done' ||
            prior.round.key === digest(run.occurrenceKey) ||
            (run.scheduledFor !== null && run.scheduledFor <= prior.round.lastDue))
        )
          throw new ScheduledTaskSkippedError('本轮已领取或上一轮仍待处理，未重复执行')
      } else if (input.schedule && (!prior?.round || prior.phase === 'done' || prior.round.issue)) {
        throw Error('请从周期交办卡试跑或处理本轮异常')
      }
      if (action === 'reconcile') {
        if (!input.code || !prev?.change || prev.phase !== 'applying' || !prev.reviewed)
          throw Error('没有中断的合入操作')
        const applied = await mergedBytes(root, input.code, input.sources, prev.change)
        prev.phase = applied ? 'done' : 'approval'
        prev.reviewed = applied
        prev.message = applied
          ? '已核对原目录与审阅版本完全一致。'
          : '原目录仍为基线，未再次合入。请重新审阅。'
        await this.journal.commit(root, input, prev)
        return
      }
      if (['reviewed', 'reject', 'merge'].includes(action)) {
        if (!input.code || !prev?.change || prev.phase !== 'approval' || !passed(prev.change))
          throw Error('没有本版已通过验收的差异')
        if (action === 'reviewed') {
          prev.reviewed = true
          prev.message = '已审阅全部代码差异和门禁结果，等待本人确认。'
        } else {
          if (!prev.reviewed) throw Error('请先审阅本版差异')
          if (action === 'reject') {
            prev.reviewed = false
            prev.phase = 'pause'
            prev.output = undefined
            prev.message = '已退回修改，未写入原目录。'
            prev.feedback = request.reason || '用户退回本版，请重新检查方案并修订。'
          } else {
            await checkBase(root, input.code, input.sources)
            prev.phase = 'applying'
            prev.message = '已确认合入，如遇中断请核对原目录，不自动重放。'
            const revision = await this.journal.commit(root, input, prev)
            const pinned = await this.load(root, path)
            if (pinned.revision !== revision || this.stopped) throw Error('确认版本变化，停止合入')
            await applyCode(root, input.code, input.sources, prev.change, async () => {
              const live = await this.files.read(root, path)
              if (
                this.stopped ||
                live.id !== pinned.task.id ||
                live.hash !== pinned.task.hash ||
                live.title !== pinned.task.title ||
                live.goal !== pinned.task.goal ||
                live.history !== pinned.task.history
              )
                throw Error('确认版本已变化，停止合入')
              await this.files.authorizeCode(
                root,
                input.sources.map((s) => s.name),
              )
            })
            prev.phase = 'done'
            prev.message = '已核对合入结果，原目录保留未暂存的代码改动。'
            await this.journal.commit(root, pinned, prev)
            return
          }
        }
        await this.journal.commit(root, input, prev)
        return
      }
      if (prev?.phase === 'approval' || prev?.phase === 'applying')
        throw Error('请先处理当前合入审批')
      if (input.code) await checkBase(root, input.code, input.sources)
      if (prev?.phase === 'done') throw Error('当前版本已通过验收')
      const state: Checkpoint = prev ??
        (!origin && input.added ? input.state : undefined) ?? {
          sourceNames: [],
          scope: input.scope,
          snapshot: '',
          step: 0,
          attempt: 0,
          stalls: 0,
          passed: [],
          feedback: '',
          reviews: 0,
          phase: 'execute',
          message: '',
        }
      if (origin) state.round = startRound(origin.run, prior)
      else if (input.schedule && prior?.round) state.round = prior.round
      if (!prev) {
        state.scope = input.scope
        state.sourceNames = input.sources.map((s) => s.name)
        state.snapshot = '轮次/' + randomUUID() + '.md'
      }
      if (state.phase === 'decision') {
        state.stalls = 0
        state.reviews = 0
      }
      state.phase = state.candidate || state.awaitingReview ? 'review' : 'execute'
      state.message =
        (origin
          ? triggerLabel[origin.run.trigger]
          : action === 'single'
            ? '已确认手动单步'
            : '已确认自动推进') +
        ' · ' +
        input.steps[state.step]
      if (this.stopped) throw Error('工作服务已停止')
      const revision = await this.journal.commit(
        root,
        input,
        state,
        prev ? undefined : { key: state.snapshot, text: this.journal.snapshot(input) },
      )
      if (this.stopped) return
      this.errors.delete(key)
      const job: Job = {
        pause: false,
        controller: new AbortController(),
        finished: Promise.resolve(),
      }
      const abort = () => job.controller.abort()
      if (origin?.signal.aborted) abort()
      origin?.signal.addEventListener('abort', abort, { once: true })
      this.jobs.set(key, job)
      job.finished = this.run(root, path, revision, action === 'single', job)
        .catch((e) => {
          if (!this.stopped) this.errors.set(key, message(e))
        })
        .finally(() => {
          origin?.signal.removeEventListener('abort', abort)
          this.jobs.delete(key)
          this.notify(root)
        })
    })
    this.notify(root)
  }
  async stop() {
    this.stopped = true
    const jobs = [...this.jobs.values()]
    for (const job of jobs) job.controller.abort()
    await Promise.allSettled(jobs.map((job) => job.finished))
  }
  async settled(root: string, id: string) {
    await this.jobs.get(this.key(root, id))?.finished
  }
  private async run(root: string, path: string, revision: string, single: boolean, job: Job) {
    const signal = job.controller.signal
    let attempted = false
    while (!signal.aborted) {
      const input = await this.files.write(root, () => this.load(root, path))
      const state = current(input)
      if (!state || revision !== input.revision)
        throw Error('确认版本已变化，停止派发，请核对方案及资料')
      const commit = async (extra?: { key: string; text: string }) => {
        revision = await this.files.write(root, () =>
          this.journal.commit(root, input, state, extra),
        )
        this.notify(root)
      }
      if (
        state.phase === 'approval' ||
        state.phase === 'applying' ||
        state.phase === 'done' ||
        state.phase === 'decision' ||
        state.phase === 'pause'
      )
        return
      if (job.pause || (single && attempted && !state.candidate && !state.awaitingReview)) {
        state.phase = 'pause'
        state.message = (job.pause ? '已暂停，未派发下一步。' : '手动单步结束。') + state.message
        await commit()
        return
      }
      if (!state.candidate && !state.awaitingReview) {
        state.attempt++
        state.message = '正在执行 · ' + input.steps[state.step]
        await commit()
        const fresh = await this.files.write(root, () => this.load(root, path))
        if (fresh.revision !== revision) throw Error('执行前资料变化，请重新确认')
        if (job.pause || signal.aborted) continue
        attempted = true
        const next = current(fresh)!
        let raw: string | undefined
        try {
          raw = await this.generate(
            'execute',
            fresh.code
              ? codePrompt(fresh, next.feedback, next.change)
              : workPrompt(fresh, next.step, next.previous, next.feedback),
            signal,
          )
        } catch {
          // Do not write raw provider errors or credentials into project Markdown.
        }
        if (signal.aborted) return
        let extra: { key: string; text: string } | undefined
        try {
          if (!raw) throw Error()
          if (fresh.code) {
            const result = codeReply(raw)
            if ('decision' in result) decide(next, '需要人工处理：' + result.decision)
            else if (result.edits.some((e) => !fresh.sources.some((s) => s.name === e.path)))
              decide(next, '修改范围变化，已停止，请核对方案中的文件列表。')
            else {
              if (job.pause) {
                next.phase = 'pause'
                next.message = '已暂停，尚未派发代码门禁。'
              } else {
                try {
                  modified(fresh.sources, result.edits)
                  const latest = await this.files.write(root, () => this.load(root, path))
                  if (latest.revision !== revision) throw Error('授权版本已变化，未运行门禁')
                  if (signal.aborted) return
                  if (job.pause) throw Error('暂停期间不再派发门禁')
                  next.change = await testEdits(
                    root,
                    fresh.code,
                    fresh.sources,
                    result.edits,
                    signal,
                  )
                  if (signal.aborted) return
                  const gates = next.change.gates
                    .map((g) => g.name + ' exit ' + g.exitCode + ' ' + g.detail)
                    .join('\n')
                  if (!passed(next.change))
                    fail(next, '门禁失败，请修复源文件并重新验证。\n' + gates)
                  else {
                    next.awaitingReview = true
                    next.phase = 'review'
                    next.message = '隔离门禁通过，等待独立验收。\n' + gates
                  }
                } catch (e) {
                  if (signal.aborted) return
                  if (message(e).startsWith('替换原文') || message(e) === '没有产生代码差异')
                    fail(next, message(e))
                  else decide(next, '隔离或门禁无法完成：' + message(e))
                }
              }
            }
          } else {
            const result = readCandidate(raw)
            if ('decision' in result) decide(next, '需要人工处理：' + result.decision)
            else {
              next.candidate = result
              const verified = verifyQuotes(result, fresh.sources)
              if (verified.error) fail(next, verified.error)
              else {
                next.phase = 'review'
                next.message = '引文逐字核对通过，等待独立验收'
                extra = {
                  key: '中间结果/' + randomUUID() + '.md',
                  text: reportText(fresh.task.title, result, fresh.sources),
                }
                next.message += ' · ' + extra.key
              }
            }
          }
        } catch {
          fail(
            next,
            raw
              ? fresh.code
                ? '请按约定返回 JSON edits 数组。'
                : '执行结果格式不符，请按约定返回带逐段引文的 JSON。'
              : '执行请求失败，请检查算力位和连接。',
          )
        }
        revision = await this.files.write(root, () => this.journal.commit(root, fresh, next, extra))
        this.notify(root)
        continue
      }
      attempted = true
      const draft = state.candidate
      const checks = input.code
        ? [...input.criteria, '符合验收约定，未绕过门禁、削弱测试或引入额外副作用']
        : required(input, state.step)
      let prompt: string
      if (input.code) {
        if (!state.change || !passed(state.change)) throw Error('本版门禁未通过')
        prompt = codeReview(input, state.change, checks)
      } else {
        if (!draft) throw Error('缺少待验成果')
        const gate = verifyQuotes(draft, input.sources)
        if (gate.error) {
          fail(state, gate.error)
          await commit()
          continue
        }
        prompt = reviewPrompt(input, state.step, draft)
      }
      if (job.pause || signal.aborted) continue
      let verdict
      try {
        verdict = readVerdict(await this.generate('evaluate', prompt, signal), checks.length)
      } catch {
        if (signal.aborted) return
        state.reviews++
        state.message = '独立验收未返回完整结果（' + state.reviews + '/2），保留待验成果。'
        if (state.reviews >= 2) decide(state, state.message)
        await commit()
        continue
      }
      if (signal.aborted) return
      if ('decision' in verdict) {
        decide(state, '验收需要人工处理：' + verdict.decision)
        await commit()
        return
      }
      const missing = verdict.checks.filter((c) => !c.pass)
      if (missing.length) {
        fail(
          state,
          missing.map((c) => '未通过「' + checks[c.index] + '」：' + c.reason).join('\n'),
          verdict.checks.filter((c) => c.pass).map((c) => c.index),
        )
        await commit()
        continue
      }
      state.stalls = 0
      state.message =
        '独立验收通过。' +
        verdict.checks.map((c) => '「' + checks[c.index] + '」' + c.reason).join('\n')
      if (input.code) {
        state.awaitingReview = false
        state.reviewed = false
        state.phase = 'approval'
        state.message += '\n请核对完整差异后决定是否合入。'
        if (!state.change) throw Error('缺少待审阅差异')
        const key = '产出/' + randomUUID() + '.md'
        const text =
          [
            '# 隔离代码验收记录',
            'Git 基线 ' + input.code.base,
            ...state.change.gates.map((g) => g.name + ' exit ' + g.exitCode),
            state.message,
            '~~~diff\n' + state.change.diff + '~~~',
          ].join('\n\n') + '\n'
        state.output = { key, hash: digest(text) }
        await commit({ key, text })
        return
      }
      if (!draft) throw Error('缺少已验成果')
      if (state.step === input.steps.length - 1) {
        const text = reportText(input.task.title, draft, input.sources)
        const key = state.round
          ? '轮次/R' + state.round.number + '/报告.md'
          : '产出/' + randomUUID() + '.md'
        state.output = { key, hash: digest(text) }
        state.phase = 'done'
        if (state.round && verdict.issue) {
          state.round.issue = verdict.issue
          state.phase = 'decision'
          state.message = '报告已验收，发现异常：' + verdict.issue
        }
        await commit({ key, text })
        return
      }
      state.step++
      state.attempt = 0
      state.passed = []
      state.reviews = 0
      state.feedback = ''
      state.previous = draft
      state.candidate = undefined
      state.phase = single || job.pause ? 'pause' : 'execute'
      state.message += ' 下一步：' + input.steps[state.step]
      await commit()
    }
  }
}
