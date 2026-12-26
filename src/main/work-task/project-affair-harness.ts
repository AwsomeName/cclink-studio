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
  ) {
    this.journal = new ProjectJournal(files, receiptDir)
  }
  private key(root: string, id: string) {
    return JSON.stringify([root, id])
  }
  private async load(root: string, path: string) {
    return this.journal.load(root, await this.files.read(root, path))
  }
  async read(root: string, path: string): Promise<ProjectAffairSnapshot> {
    return this.files.write(root, async () => {
      const task = await this.files.read(root, path)
      const key = this.key(root, task.id)
      const job = this.jobs.get(key)
      try {
        const input = await this.journal.load(root, task)
        const state = input.added ? input.state : current(input)
        const error = state?.phase === 'done' ? undefined : this.errors.get(key)
        const interrupted = state && ['execute', 'review'].includes(state.phase) && !job
        const status: ProjectExecution['status'] = job
          ? job.pause
            ? 'stopping'
            : 'running'
          : error || input.added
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
          status,
          steps: input.steps,
          step: state?.step ?? 0,
          stalls: state?.stalls ?? 0,
          attempt: state?.attempt ?? 0,
          reviewing: !!state?.candidate && state.phase !== 'done',
          sources: input.sources.map((s) => s.name),
          output: state?.output?.key,
          report: input.report,
          message:
            (input.added
              ? '新增只读资料「' + input.added.join('、') + '」，确认后从当前步骤继续。'
              : error) ??
            (interrupted
              ? state.candidate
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
  }
  async command(root: string, request: ProjectAdvance) {
    const { path, id, action } = request
    const key = this.key(root, id)
    if (this.stopped) throw Error('工作服务已停止')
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
      if (input.task.id !== id || input.revision !== request.revision)
        throw Error('交办已变化，请刷新后重新确认')
      const blocked = block(input)
      if (blocked) throw Error(blocked)
      const prev = current(input)
      if (prev?.phase === 'done') throw Error('当前版本已通过验收')
      const state: Checkpoint = prev ??
        (input.added ? input.state : undefined) ?? {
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
      if (!prev) {
        state.scope = input.scope
        state.sourceNames = input.sources.map((s) => s.name)
        state.snapshot = '轮次/' + randomUUID() + '.md'
      }
      if (state.phase === 'decision') {
        state.stalls = 0
        state.reviews = 0
      }
      state.phase = state.candidate ? 'review' : 'execute'
      state.message =
        (action === 'single' ? '已确认手动单步' : '已确认自动推进') +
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
      this.jobs.set(key, job)
      job.finished = this.run(root, path, revision, action === 'single', job)
        .catch((e) => {
          if (!this.stopped) this.errors.set(key, message(e))
        })
        .finally(() => {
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
      if (state.phase === 'done' || state.phase === 'decision' || state.phase === 'pause') return
      if (job.pause || (single && attempted && !state.candidate)) {
        state.phase = 'pause'
        state.message = (job.pause ? '已暂停，未派发下一步。' : '手动单步结束。') + state.message
        await commit()
        return
      }
      if (!state.candidate) {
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
            workPrompt(fresh, next.step, next.previous, next.feedback),
            signal,
          )
        } catch {
          // Do not write raw provider errors or credentials into project Markdown.
        }
        if (signal.aborted) return
        let extra: { key: string; text: string } | undefined
        try {
          if (!raw) throw Error()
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
        } catch {
          fail(
            next,
            raw
              ? '执行结果格式不符，请按约定返回带逐段引文的 JSON。'
              : '执行请求失败，请检查算力位和连接。',
          )
        }
        revision = await this.files.write(root, () => this.journal.commit(root, fresh, next, extra))
        this.notify(root)
        continue
      }
      attempted = true
      const draft = state.candidate
      const gate = verifyQuotes(draft, input.sources)
      if (gate.error) {
        fail(state, gate.error)
        await commit()
        continue
      }
      if (job.pause || signal.aborted) continue
      const checks = required(input, state.step)
      let verdict
      try {
        verdict = readVerdict(
          await this.generate('evaluate', reviewPrompt(input, state.step, draft), signal),
          checks.length,
        )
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
      if (state.step === input.steps.length - 1) {
        const text = reportText(input.task.title, draft, input.sources)
        const key = '产出/' + randomUUID() + '.md'
        state.output = { key, hash: digest(text) }
        state.phase = 'done'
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
