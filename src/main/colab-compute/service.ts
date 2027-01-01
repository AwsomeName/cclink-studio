import { createHash, randomBytes } from 'node:crypto'
import { ComputeQueue, saveComputeState } from '../cloud-compute/state'
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  colabEndpoint,
  colabState,
  highMemory,
  isGpu,
  type ColabInstance,
  type ColabJob,
  type ColabSessionAction,
  type ColabSnapshot,
  type ColabState,
} from '../../shared/colab-compute'
import type { ColabRequest, ColabResponse } from '../../shared/ipc/colab-compute'
import {
  authRequired,
  diagnostic,
  parseSessions,
  parseVersion,
  missingSession,
  parseUsage,
  parseWhoami,
} from './colab-cli-parser'
import { ColabError, executable, runCli, type Command } from './cli'
import { downloadFile, localFile } from './files'

type Audit = ColabState['jobs'][number]
// Per-job salt prevents a stable account identifier appearing in the local audit.
const ownerOf = (id: string, mail: string) =>
  createHash('sha256')
    .update(id + '\n' + mail)
    .digest('hex')
function publicAudit({ owner: _owner, ...summary }: Audit) {
  return summary
}
type Options = Pick<ColabJob, 'gpu' | 'highMem'>
export const gpuArgs = ({ gpu, highMem }: Options) => [
  ...(gpu === 'CPU' ? [] : ['--gpu', gpu]),
  ...(highMem && highMemory(gpu) ? ['--high-mem'] : []),
]
export function failure(e: unknown) {
  return {
    code: e instanceof ColabError ? e.code : 'COLAB_FAILED',
    error: diagnostic(e instanceof Error ? e.message : String(e)),
  }
}

export class ColabComputeService {
  private state: Omit<ColabSnapshot, 'jobs'> & ColabState = {
    version: 1,
    policy: { enabled: true, minutes: 10 },
    jobs: [],
    instances: [],
    probe: 'checking',
  }
  private identity?: string
  private timer?: ReturnType<typeof setInterval>
  private queue = new ComputeQueue()
  private writing: Promise<void> = Promise.resolve()
  private lifetime = new AbortController()
  private tasks = new Map<Promise<unknown>, AbortController>()
  private draining = false
  private quitting = false
  private pendingCreate?: { account: string; name: string }
  private get blocked() {
    return this.draining || this.quitting || this.lifetime.signal.aborted
  }
  private busy = new Set<string>()
  private polling = false
  private allocating = 0

  constructor(
    private directory: string,
    private changed: () => void,
    private cli: Command = runCli,
    private now = Date.now,
    private checkPath?: (path: string) => Promise<string>,
  ) {}
  private fileTarget(root: string, path: string, output = false) {
    return localFile(root, path, output, this.checkPath)
  }
  private track<T>(fn: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal) {
    if (this.blocked) return Promise.reject<T>(Error('正在释放实例，请稍后再试'))
    const cancel = new AbortController()
    const task = fn(
      AbortSignal.any([cancel.signal, this.lifetime.signal, ...(signal ? [signal] : [])]),
    )
    this.tasks.set(task, cancel)
    const done = () => this.tasks.delete(task)
    void task.then(done, done)
    return task
  }
  get snapshot(): ColabSnapshot {
    return structuredClone({ ...this.state, jobs: this.state.jobs.map(publicAudit) })
  }
  get needsQuitGuard() {
    return (
      this.allocating > 0 ||
      !!this.state.unverified ||
      this.state.instances.some(isGpu) ||
      this.state.jobs.some((j) => j.status === 'cleanup_failed' || j.status === 'running')
    )
  }
  private get file() {
    return join(this.directory, 'state.json')
  }
  async start(foreground: () => boolean) {
    if (this.timer || this.lifetime.signal.aborted) return
    try {
      const data = colabState.parse(JSON.parse(await readFile(this.file, 'utf8')))
      for (const job of data.jobs)
        if (job.status === 'running') {
          job.status = 'cleanup_failed'
          job.outcome = 'cancelled'
        }
      Object.assign(this.state, data)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
        this.state.warning = 'Colab 本地配置读取失败，已恢复默认策略'
    }
    if (this.lifetime.signal.aborted) return
    this.timer = setInterval(() => {
      if (!this.polling && (foreground() || this.state.instances.length || this.needsQuitGuard))
        void this.tick()
    }, 30_000)
    this.timer.unref()
    void this.refresh()
  }
  async stop() {
    clearInterval(this.timer)
    this.timer = undefined
    this.lifetime.abort()
    await Promise.allSettled([...this.tasks.keys(), this.queue.drain()])
    await this.writing
  }
  private persist() {
    const { version, jobs, policy } = this.state
    const json = JSON.stringify(colabState.parse({ version, jobs, policy }))
    const write = this.writing.then(() => saveComputeState(this.file, json))
    this.writing = write.catch(() => {
      this.state.warning = 'Colab 配置或任务审计未能保存'
      this.changed()
    })
    return write
  }
  private serial<T>(fn: () => Promise<T>) {
    return this.queue.run(fn)
  }
  private async who(signal = this.lifetime.signal) {
    const result = parseWhoami(await this.cli(['whoami'], signal))
    if (!result.authenticated)
      throw new ColabError('AUTH_REQUIRED', '请在本机终端运行 colab whoami 重新登录')
    return result.email
  }
  private async checkAccount(identity?: string, signal?: AbortSignal) {
    if (!identity || (await this.who(signal)) !== identity)
      throw new ColabError('ACCOUNT_CHANGED', 'Colab 账号已变化，请刷新后重试')
  }
  private async probe(signal = this.lifetime.signal) {
    try {
      const version = await this.cli(['--version'], signal).catch((e) => {
        if (
          e instanceof ColabError &&
          e.code === 'CLI_FAILED' &&
          /no such option|unrecognized arguments|unknown option/i.test(e.message)
        )
          return this.cli(['version'], signal)
        throw e
      })
      this.state.cliVersion = parseVersion(version)
      const email = await this.who(signal)
      let observed: ReturnType<typeof parseSessions>
      try {
        observed = parseSessions(await this.cli(['sessions'], signal))
      } catch (error) {
        // Even a malformed first session listing may have a billable assignment.
        if (!signal.aborted) {
          const usage = await this.cli(['usage'], signal)
            .then(parseUsage)
            .catch(() => undefined)
          if (usage?.assignments) this.state.unverified = true
        }
        throw error
      }
      // Keep positive evidence even if the quit deadline expires during usage.
      if (observed.some(isGpu)) this.state.unverified = true
      const usage = parseUsage(await this.cli(['usage'], signal))
      if (observed.length !== usage.assignments) {
        if (usage.assignments > 0) this.state.unverified = true
        throw Error('用量与实例数量尚未一致，请重新检测')
      }
      const same = this.identity === email
      const pending = this.pendingCreate?.account === email ? this.pendingCreate : undefined
      const instances = observed.map((s) => {
        const last = same ? this.state.instances.find((i) => i.endpoint === s.endpoint) : undefined
        return {
          ...s,
          observedAt: last?.observedAt ?? this.now(),
          managed: !!last?.managed || pending?.name === s.name,
          lastActivity: /^BUSY/i.test(s.status ?? '')
            ? this.now()
            : (last?.lastActivity ?? this.now()),
        }
      })
      if (!same) this.state.accountRevision = (this.state.accountRevision ?? 0) + 1
      this.identity = email
      if (pending) this.pendingCreate = undefined
      Object.assign(this.state, {
        account: email[0] + '***@' + email.split('@')[1],
        instances,
        usage,
        probe: 'ready',
        diagnostic: undefined,
        unverified: !!this.pendingCreate,
      })
    } catch (e) {
      // An incomplete probe must never erase a known card or authorize a new target.
      const { code, error } = failure(e)
      this.state.probe =
        code === 'CLI_UNAVAILABLE'
          ? code
          : code === 'AUTH_REQUIRED' || authRequired(error)
            ? 'AUTH_REQUIRED'
            : 'PROBE_FAILED'
      this.state.diagnostic = error
      this.state.usage = undefined
      this.state.account = undefined
    }
    this.changed()
    return this.snapshot
  }
  refresh() {
    return this.serial(() => this.probe())
  }
  private async ready(expected = this.identity, drain = false, signal?: AbortSignal) {
    if (!drain && this.blocked) throw Error('正在释放实例或退出')
    const snapshot = await this.probe(signal)
    if (snapshot.probe !== 'ready')
      throw new ColabError(snapshot.probe, snapshot.diagnostic ?? 'Colab 未就绪')
    if (expected && this.identity !== expected)
      throw new ColabError('ACCOUNT_CHANGED', 'Colab 账号已变化，请刷新后重试')
    if ((!drain && this.blocked) || this.lifetime.signal.aborted) throw Error('Studio 正在退出')
    return this.identity!
  }
  private target(name: string) {
    const found = this.state.instances.filter((s) => s.endpoint === name || s.name === name)
    if (found.length !== 1) throw new ColabError('SESSION_CHANGED', '实例已变化，请刷新后重试')
    return found[0]
  }
  touch(hostId?: string, source?: 'output') {
    const endpoint = colabEndpoint(hostId)
    const session = this.state.instances.find((i) => i.endpoint === endpoint)
    if (session && (source !== 'output' || session.managed)) {
      session.lastActivity = this.now()
      if (!session.managed) {
        session.managed = true
        this.changed()
      }
    }
  }
  async terminal(hostId: string) {
    return this.serial(async () => {
      await this.ready()
      const s = this.target(colabEndpoint(hostId) ?? '')
      if (s.orphan || s.endpoint !== colabEndpoint(hostId))
        throw Error('该实例没有可用的本地 SSH 会话')
      return { command: executable(), args: ['ssh', '-s', s.name], env: {} }
    })
  }
  private async stopNamed(id: string, signal?: AbortSignal) {
    try {
      await this.cli(['stop', '-s', id], signal)
    } catch (e) {
      // run can remove its own session. Both callers also verify server absence.
      if (!missingSession(failure(e).error, id)) throw e
      return false
    }
    return true
  }
  private async stopOne(instance: ColabInstance, signal?: AbortSignal) {
    const account = this.identity
    const id = instance.orphan ? instance.endpoint : instance.name
    await this.stopNamed(id, signal)
    const snapshot = await this.probe(signal)
    if (
      this.identity !== account ||
      snapshot.probe !== 'ready' ||
      snapshot.instances.some((i) => i.endpoint === instance.endpoint)
    )
      throw Error('尚未核实实例释放，请重新检测')
    await this.markReleased(instance.name)
  }
  private async markReleased(id?: string) {
    let changed = false
    for (const job of this.state.jobs) {
      if (
        job.status === 'cleanup_failed' &&
        (!id || id === job.id) &&
        this.identity &&
        job.owner === ownerOf(job.id, this.identity)
      ) {
        job.status = job.outcome ?? 'failed'
        changed = true
      }
    }
    if (changed) {
      await this.persist()
      this.changed()
    }
  }
  async tick() {
    if (this.polling || this.blocked) return
    this.polling = true
    try {
      await this.serial(async () => {
        await this.ready()
        for (const item of [...this.state.instances]) {
          if (this.blocked) return
          const s = this.state.instances.find((i) => i.endpoint === item.endpoint)
          const { enabled, minutes } = this.state.policy
          if (
            !s ||
            !enabled ||
            !isGpu(s) ||
            !s.managed ||
            s.orphan ||
            this.busy.has(s.name) ||
            /^BUSY/i.test(s.status ?? '')
          )
            continue
          if (this.now() - s.lastActivity >= minutes * 60_000) await this.stopOne(s)
        }
      })
    } catch (e) {
      if (!this.blocked && this.state.probe === 'ready') {
        this.state.warning = '空闲释放失败 · ' + failure(e).error
        this.changed()
      }
    } finally {
      this.polling = false
    }
  }
  private async releaseAll(signal: AbortSignal) {
    const account = this.identity
    const before = this.state.instances
    await this.cli(['stop', '--all'], signal)
    // The CLI may only visit locally named sessions. Never target a newly discovered orphan.
    const after = await this.probe(signal)
    if (this.identity !== account || after.probe !== 'ready') throw Error('未能核实全部释放结果')
    for (const s of after.instances) {
      if (s.orphan && before.some((i) => i.endpoint === s.endpoint)) await this.stopOne(s, signal)
    }
    if (this.state.instances.length || this.state.usage?.assignments)
      throw Error('仍有活跃实例，请重新检测并释放')
    await this.markReleased()
  }
  async request(input: ColabRequest): Promise<ColabResponse> {
    try {
      switch (input.action) {
        case 'snapshot':
          break
        case 'refresh':
          await this.refresh()
          break
        case 'policy':
          await this.serial(async () => {
            const old = this.state.policy
            this.state.policy = input.policy
            try {
              await this.persist()
            } catch (e) {
              this.state.policy = old
              throw e
            }
            this.changed()
          })
          break
        case 'retry':
          await this.serial(async () => {
            const audit = this.state.jobs.find(
              (j) => j.id === input.id && j.status === 'cleanup_failed',
            )
            if (!audit) throw Error('未找到待释放任务')
            const identity = await this.ready()
            if (audit.owner !== ownerOf(input.id, identity))
              throw new ColabError('ACCOUNT_CHANGED', '请在终端切回发起任务的账号后再释放')
            await this.cleanup(input.id, identity)
            await this.markReleased(input.id)
            await this.probe()
          })
          break
        case 'stop':
          await this.manage(
            { action: 'stop', name: input.endpoint },
            undefined,
            undefined,
            input.endpoint,
          )
          break
        default:
          await this.manage(input)
      }
      return { ok: true, snapshot: this.snapshot }
    } catch (e) {
      return { ok: false, ...failure(e), snapshot: this.snapshot }
    }
  }
  private async drain(active: AbortSignal, account = this.identity) {
    this.draining = true
    try {
      const expected = await this.serial(() => this.ready(account, true, active))
      active.throwIfAborted()
      // Allow job cleanup to re-enter the queue before the final account-wide stop.
      for (const cancel of this.tasks.values()) cancel.abort()
      await Promise.allSettled(this.tasks.keys())
      return await this.serial(async () => {
        await this.checkAccount(expected, active)
        active.throwIfAborted()
        await this.releaseAll(active)
        return this.snapshot
      })
    } finally {
      this.draining = false
    }
  }
  async manage(input: ColabSessionAction, root?: string, signal?: AbortSignal, endpoint?: string) {
    const active = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal
    active.throwIfAborted()
    if (this.blocked) throw Error('实例正在释放或应用正在退出')
    const account = this.identity
    if (input.action === 'stop_all') return this.drain(active, account)
    if (input.action !== 'create' && input.action !== 'stop') {
      if (!root) throw Error('缺少工作空间')
      return this.track(async (taskSignal) => {
        await this.stepFile(root, input)
        const s = await this.serial(async () => {
          await this.ready(account)
          taskSignal.throwIfAborted()
          const session = this.target(input.name)
          if (endpoint && session.endpoint !== endpoint) throw Error('实例已变化，请重新确认')
          if (session.orphan || this.busy.has(session.name)) throw Error('实例不可用或正在执行任务')
          this.busy.add(session.name)
          return session
        })
        try {
          return { output: await this.execute(root, s.name, input, taskSignal) }
        } finally {
          this.busy.delete(s.name)
          this.touch('colab:' + s.endpoint)
        }
      }, active)
    }
    return this.serial(async () => {
      const owner = await this.ready(account)
      active.throwIfAborted()
      if (input.action === 'create') {
        if (this.pendingCreate) throw Error('请先切回原账号，核实上一次开卡结果')
        if (
          this.state.instances.some((i) => i.name === input.name || i.endpoint === input.name) ||
          this.busy.has(input.name) ||
          this.state.jobs.some((j) => j.id === input.name)
        )
          throw Error('实例名已存在')
        this.allocating++
        this.pendingCreate = { account: owner, name: input.name }
        this.state.unverified = true
        this.changed()
        try {
          await this.cli(['new', '-s', input.name, ...gpuArgs(input)], active)
        } finally {
          this.allocating--
          await this.probe()
        }
        if (this.state.probe !== 'ready')
          throw new ColabError(this.state.probe, '开卡后对账失败，实例可能已开始计费，请重新检测')
        if (this.identity !== owner)
          throw new ColabError('ACCOUNT_CHANGED', '开卡时账号已变化，请切回原账号核实')
        if (!this.state.instances.some((i) => i.name === input.name)) {
          this.pendingCreate = { account: owner, name: input.name }
          this.state.unverified = true
          this.changed()
        }
        const created = this.target(input.name)
        this.touch('colab:' + created.endpoint)
        return created
      }
      const s = this.target(input.name)
      if (endpoint && s.endpoint !== endpoint) throw Error('实例已变化，请重新确认')
      await this.stopOne(s)
      return this.snapshot
    })
  }
  private async scriptFile(root: string, script: string) {
    const path = await this.fileTarget(root, script)
    // exec -f notebook.ipynb silently writes a second, uncontrolled _output.ipynb file.
    if (path.endsWith('.ipynb'))
      throw new ColabError('INVALID_PATH', '请提供 Python 脚本，不能直接运行 notebook')
    return path
  }
  private stepFile(
    root: string,
    step: Extract<ColabSessionAction, { action: 'exec' | 'upload' | 'download' }>,
  ) {
    return step.action === 'exec'
      ? this.scriptFile(root, step.script)
      : this.fileTarget(root, step.local, step.action === 'download')
  }
  private async execute(
    root: string,
    id: string,
    step: Extract<ColabSessionAction, { action: 'exec' | 'upload' | 'download' }>,
    signal: AbortSignal,
  ) {
    const file = await this.stepFile(root, step)
    const run = async (...args: string[]) => {
      signal.throwIfAborted()
      return diagnostic(await this.cli([step.action, '-s', id, ...args], signal))
    }
    if (step.action === 'exec') return run('--timeout', '0', '-f', file)
    if (step.action === 'upload') return run(file, step.remote)
    return downloadFile(
      file,
      (temp) => run(step.remote, temp),
      () => this.stepFile(root, step),
      signal,
    )
  }
  private async checkCleanupOwner(identity: string) {
    const who = parseWhoami(await this.cli(['whoami']))
    if (!who.authenticated || who.email !== identity) throw Error('账号已变更，未能释放原账号实例')
  }
  private async cleanup(id: string, identity: string, priorOrphans: string[] = []) {
    // Cleanup is independent of the cancelled run, including on service shutdown.
    await this.checkCleanupOwner(identity)
    const stopped = await this.stopNamed(id)
    const endpoint = this.state.instances.find((s) => s.name === id)?.endpoint
    const sessions = parseSessions(await this.cli(['sessions']))
    if (sessions.some((s) => s.name === id || s.endpoint === endpoint)) throw Error('实例仍在运行')
    if (
      !stopped &&
      !endpoint &&
      sessions.some((s) => s.orphan && !priorOrphans.includes(s.endpoint))
    )
      throw Error('出现无法确认归属的孤儿实例，请核实后按 endpoint 释放')
    const usage = parseUsage(await this.cli(['usage']))
    if (usage.assignments !== sessions.length) throw Error('尚未核实任务释放，用量与实例数量不一致')
    await this.checkCleanupOwner(identity)
  }
  runJob(input: ColabJob, root: string, agent: string, signal?: AbortSignal) {
    return this.track((active) => this.job(input, root, agent, active), signal)
  }
  private async job(input: ColabJob, root: string, agent: string, signal: AbortSignal) {
    const expected = this.identity
    signal.throwIfAborted()
    const id = 'studio-' + randomBytes(12).toString('hex')
    const { uploads = [], downloads = [] } = input
    await this.scriptFile(root, input.script)
    for (const f of uploads) await this.fileTarget(root, f.local)
    for (const f of downloads) await this.fileTarget(root, f.local, true)
    const audit: Audit = {
      id,
      owner: '',
      gpu: input.gpu,
      agent,
      script: basename(input.script.replaceAll('\\', '/')),
      startedAt: this.now(),
      status: 'running',
    }
    const { identity, priorOrphans } = await this.serial(async () => {
      const account = await this.ready(expected)
      signal.throwIfAborted()
      if (this.state.jobs.length >= 100) {
        const last = this.state.jobs
          .map((j) => j.status !== 'running' && j.status !== 'cleanup_failed')
          .lastIndexOf(true)
        if (last < 0) throw Error('请先处理未释放的实例')
        this.state.jobs.splice(last, 1)
      }
      audit.owner = ownerOf(id, account)
      this.state.jobs.unshift(audit)
      try {
        await this.persist()
      } catch (e) {
        this.state.jobs = this.state.jobs.filter((j) => j !== audit)
        throw e
      }
      this.busy.add(id)
      this.allocating++
      this.changed()
      return {
        identity: account,
        priorOrphans: this.state.instances.filter((s) => s.orphan).map((s) => s.endpoint),
      }
    })
    let output = ''
    let error: string | undefined
    try {
      signal.throwIfAborted()
      const args = ['-s', id, ...gpuArgs(input)]
      if (!uploads.length && !downloads.length) {
        output = diagnostic(
          await this.cli(
            [
              'run',
              ...args,
              '--timeout',
              '0',
              '--',
              await this.scriptFile(root, input.script),
              ...(input.args ?? []),
            ],
            signal,
          ),
        )
      } else {
        await this.cli(['new', ...args], signal)
        const snapshot = await this.refresh()
        if (snapshot.probe !== 'ready' || !snapshot.instances.some((s) => s.name === id))
          throw Error('未核实短任务实例，已停止传输')
        await this.checkAccount(identity)
        for (const f of uploads)
          await this.execute(root, id, { action: 'upload', name: id, ...f }, signal)
        output = await this.execute(
          root,
          id,
          { action: 'exec', name: id, script: input.script },
          signal,
        )
        for (const f of downloads)
          await this.execute(root, id, { action: 'download', name: id, ...f }, signal)
      }
      signal.throwIfAborted()
      audit.outcome = 'succeeded'
    } catch (e) {
      audit.outcome = signal.aborted ? 'cancelled' : 'failed'
      error = failure(e).error
    } finally {
      // A slow stop or a later cleanup retry must not inflate the execution time.
      audit.endedAt = this.now()
      await this.serial(async () => {
        try {
          await this.cleanup(id, identity, priorOrphans)
          audit.status = audit.outcome ?? 'failed'
        } catch (e) {
          audit.status = 'cleanup_failed'
          error = [error, failure(e).error].filter(Boolean).join(' · ')
        } finally {
          this.allocating--
          this.busy.delete(id)
          await this.persist().catch(() => {})
          this.changed()
          if (!this.lifetime.signal.aborted) await this.probe()
        }
      })
    }
    return { ok: audit.status === 'succeeded', job: publicAudit(audit), output, error }
  }
  setQuitting(value: boolean) {
    this.quitting = value
  }
  async inspectForQuit(signal: AbortSignal) {
    // Include external sessions even when Studio has no local allocation.
    await this.serial(async () => {
      if (!this.needsQuitGuard && !signal.aborted)
        await this.probe(AbortSignal.any([signal, this.lifetime.signal]))
    })
  }
  get quitImpact() {
    if (!this.needsQuitGuard) return
    const expected = this.identity
    const release = async (signal: AbortSignal) => {
      if (this.draining) throw Error('正在释放实例，请完成后再退出')
      if (expected !== this.identity) throw Error('Colab 账号已变化，请重试')
      await this.drain(AbortSignal.any([signal, this.lifetime.signal]), expected)
      if (this.needsQuitGuard) throw Error('仍有未核实的 Colab 任务或实例')
    }
    return { release, unverified: this.state.probe !== 'ready' || this.state.unverified }
  }
}
