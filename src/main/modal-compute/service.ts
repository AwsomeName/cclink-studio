import { createHash, randomBytes } from 'node:crypto'
import { directoryId, overlapsOutput } from '../cloud-compute/files'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  estimateModalGpu,
  exceedsModalGuardrail,
  defaultModalGuardrail,
  modalConfig,
  modalId,
  modalPath,
  modalRequest,
  modalRun,
  type ModalJob,
  type ModalRequest,
  type ModalResponse,
  type ModalRun,
  type ModalSnapshot,
} from '../../shared/modal-compute'
import { ComputeQueue, saveComputeState } from '../cloud-compute/state'
import {
  cliBridge,
  ModalCliMissing,
  modalInterpreter,
  redact,
  Unsubmitted,
  type ModalBridge,
} from './bridge'
import { receiveResults, withInputs, type FileGuard } from './files'

const diskConfig = modalConfig.extend({
  defaultProfile: modalConfig.shape.defaultProfile.refine(
    (p) => !p || (redact(p) === p && !/[\x00-\x1f]/.test(p)),
  ),
  cliPath: modalConfig.shape.cliPath.refine(
    (p) =>
      !p ||
      (p.startsWith('/') && p.endsWith('/modal') && !/[\x00-\x1f]/.test(p) && redact(p) === p),
  ),
  spendLimitBinding: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  needsReview: z.boolean().optional(),
})
type DiskConfig = z.infer<typeof diskConfig>
function spendLimitBinding(profile?: string, owner?: string) {
  if (profile && owner)
    return createHash('sha256')
      .update(JSON.stringify([profile, owner]))
      .digest('hex')
}
const name = z.string().min(1).max(128)
const identity = z.object({
  account: name,
  environment: name,
  owner: name,
  shared: z.boolean().optional(),
})
const profiles = z.object({
  profiles: z.array(name),
  profile: name.nullish(),
  version: name.optional(),
})
const status = z.enum(['running', 'succeeded', 'failed', 'stopped', 'interrupted', 'unknown'])
const remote = z.object({
  sandboxId: z.string().max(128).nullish(),
  status,
  released: z.boolean(),
  logs: z.string(),
  reason: z.string().nullish(),
  cacheReady: z.boolean(),
})
const record = modalRun.extend({
  id: modalId,
  startedAt: z.number(),
  endedAt: z.number().optional(),
  status: z.union([status, z.literal('submitting')]),
  released: z.boolean(),
  fetched: z.boolean(),
  logs: z.string(),
  files: z.array(modalPath),
  cacheReady: z.boolean(),
  error: z.string().optional(),
  cleaned: z.boolean().optional(),
  unsubmitted: z.boolean().optional(),
})
const stored = z.object({
  autoFetch: z.boolean().optional(),
  root: z.string().min(1),
  directoryId: z.string(),
  owner: name,
  sandboxId: name.optional(),
  job: record,
})
type Row = z.infer<typeof stored>
type Identity = z.infer<typeof identity> & { revision: string }

// A parent output would capture a child's files. Reserve both until download
// succeeds, even when the job is currently waiting for its submission receipt.
function outputPath(directory: string, output: string) {
  // directoryId stores the canonical root followed by device and inode.
  return join(directory.replace(/:\d+:\d+$/, ''), output)
}
const failure = (err: unknown) =>
  err instanceof z.ZodError
    ? 'Modal 参数或云端响应格式错误'
    : redact(err instanceof Error ? err.message : 'Modal 操作失败').slice(0, 500)

/** The journal holds local bindings only. Never infer release from client exit or a lost response. */
export class ModalComputeService {
  private rows: Row[] = []
  private readonly queue = new ComputeQueue()
  private readonly lifetime = new AbortController()
  private timer?: ReturnType<typeof setInterval>
  private polling = false
  private quitting = false
  private names: string[] = []
  private current?: string
  private cliInstalled?: boolean
  private cliVersion?: string
  private cliDefault?: string
  private sequence = 0
  private config: DiskConfig = { guardrail: defaultModalGuardrail }
  private get configFile() {
    return join(this.directory, 'config.json')
  }
  private async configure(patch: Partial<DiskConfig>) {
    const next = diskConfig.parse({ ...this.config, ...patch })
    await saveComputeState(this.configFile, JSON.stringify(next))
    this.config = next
    this.changed()
  }
  private accounts = new Map<string, Identity>()
  private diagnostics = new Map<string, string>()
  private get file() {
    return join(this.directory, 'jobs.json')
  }
  constructor(
    private directory: string,
    private changed: () => void,
    private bridge: ModalBridge = cliBridge,
    private open: (root: string) => boolean = () => true,
    private check?: FileGuard,
    private assertOrigin?: (path: string) => Promise<void>,
  ) {}
  async start() {
    try {
      this.config = diskConfig.parse(JSON.parse(await readFile(this.configFile, 'utf8')))
    } catch (e) {
      // A damaged preference file must never disable billing recovery, or
      // silently replace stricter user limits for the next charged run.
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
        this.config = { guardrail: defaultModalGuardrail, needsReview: true }
    }
    const data = await readFile(this.file, 'utf8').catch((e) => {
      if (e.code !== 'ENOENT') throw e
      return '[]'
    })
    this.rows = z.array(stored).parse(JSON.parse(data))
    this.timer = setInterval(() => void this.tick(), 15000)
    this.timer.unref()
    void this.tick()
    // Restore the badge for outstanding work without waiting for a project
    // or performing a second remote status lookup at startup.
    if (
      this.rows.some(({ job }) => !job.released || (job.status === 'succeeded' && !job.fetched))
    ) {
      void this.queue.run(async () => {
        const signal = this.lifetime.signal
        let profile = this.config.defaultProfile
        try {
          await this.listProfiles(signal)
          profile ??= this.cliDefault
          this.current = await this.probe(profile, signal)
        } catch (e) {
          this.diagnostics.set(profile ?? '', failure(e))
        }
        if (!signal.aborted) this.changed()
      })
    }
  }
  async stop() {
    clearInterval(this.timer)
    this.lifetime.abort()
    await this.queue.drain()
  }
  setQuitting(value: boolean) {
    this.quitting = value
  }
  get unreleasedIds() {
    return this.rows.filter(({ job }) => !job.released).map(({ job }) => job.id)
  }
  async stopForQuit(ids: string[], signal: AbortSignal) {
    for (const id of ids) {
      signal.throwIfAborted()
      const row = this.rows.find(({ job }) => job.id === id)
      if (!row || row.job.released) continue
      // Use the host stop path, including profile, owner and sandbox verification.
      await this.request({ action: 'stop', profile: row.job.profile, id }, undefined, signal)
    }
  }
  profileSnapshot(profile?: string) {
    return this.view(profile ?? this.config.defaultProfile ?? this.cliDefault, '')
  }
  // A first Agent call may precede the hosts page. Resolve only the CLI's local
  // default here. The authorized operation verifies the remote identity again.
  async resolveProfile(signal?: AbortSignal) {
    return this.queue.run(async () => {
      if (this.config.defaultProfile) return this.config.defaultProfile
      try {
        await this.listProfiles(
          signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal,
        )
      } catch (e) {
        throw Error(failure(e))
      }
      if (!this.cliDefault) throw Error('请在主机页指定默认计费工作区')
      return this.cliDefault
    })
  }
  // Before the broker shows a mutation, bind both the original local directory
  // and a verified account, including the first call after a service restart.
  async prepareMutation(profile: string, root: string, abort?: AbortSignal) {
    const signal = abort ? AbortSignal.any([abort, this.lifetime.signal]) : this.lifetime.signal
    return this.queue.run(async () => {
      try {
        signal.throwIfAborted()
        this.requireOpen(root)
        await this.assertOrigin?.(root)
        const directory = await directoryId(root)
        if (!this.profileSnapshot(profile).ready) {
          await this.listProfiles(signal)
          await this.probe(profile, signal)
          this.changed()
        }
        return { snapshot: this.profileSnapshot(profile), directory }
      } catch (e) {
        throw Error(failure(e))
      }
    })
  }
  private scopedRows(profile?: string, root?: string, directory?: string) {
    const owner = profile ? this.accounts.get(profile)?.owner : undefined
    return this.rows.filter(
      (r) =>
        (root === undefined || (r.root === root && r.directoryId === directory)) &&
        r.job.profile === profile &&
        r.owner === owner,
    )
  }
  private get configWarning() {
    return this.config.needsReview
      ? 'Modal 本机配置损坏或不可读，请核对工作区并重新保存护栏后再提交任务'
      : undefined
  }
  private guardrail(profile?: string) {
    const binding = spendLimitBinding(
      profile,
      profile ? this.accounts.get(profile)?.owner : undefined,
    )
    return {
      ...this.config.guardrail,
      spendLimitConfirmed:
        !!binding &&
        binding === this.config.spendLimitBinding &&
        this.config.guardrail.spendLimitConfirmed,
    }
  }
  private view(profile?: string, root?: string, directory?: string): ModalSnapshot {
    const account = profile ? this.accounts.get(profile) : undefined
    const diagnostic = this.diagnostics.get(profile ?? '')
    return structuredClone({
      sequence: ++this.sequence,
      configWarning: this.configWarning,
      config: {
        guardrail: this.guardrail(profile),
        defaultProfile: this.config.defaultProfile,
        ...(root === undefined ? { cliPath: this.config.cliPath } : {}),
      },
      cliInstalled: this.cliInstalled,
      cliVersion: this.cliVersion,
      cliDefault: this.cliDefault,
      shared: account?.shared,
      profiles: this.names,
      profile,
      ready:
        !!account && this.cliInstalled === true && this.names.includes(profile!) && !diagnostic,
      diagnostic,
      account: account?.account,
      accountRevision: account?.revision,
      environment: account?.environment,
      jobs: this.scopedRows(profile, root, directory).map(({ job, root: path }) => {
        const { workspaceId: _workspace, ...record } = job
        return root === undefined ? { ...record, workspaceId: path } : record
      }),
    })
  }
  private async save() {
    await saveComputeState(this.file, JSON.stringify(this.rows))
    this.changed()
  }
  private async listProfiles(signal: AbortSignal) {
    try {
      const list = profiles.parse(
        await this.bridge({ action: 'profiles' }, signal, this.config.cliPath),
      )
      this.names = list.profiles
      this.cliInstalled = true
      this.cliDefault = list.profile ?? undefined
      this.cliVersion = list.version
    } catch (e) {
      this.cliInstalled = !(e instanceof ModalCliMissing)
      this.names = []
      this.cliDefault = this.cliVersion = undefined
      throw e
    }
  }
  private async probe(key: string | undefined, signal: AbortSignal) {
    if (!key && this.names.length) throw Error('请在主机页指定默认计费工作区')
    if (!key || !this.names.includes(key))
      throw Error('未找到该 Modal 配置。请在终端运行 modal token new 或在主机页指定默认工作区')
    const target = identity.parse(
      await this.bridge({ action: 'probe', profile: key }, signal, this.config.cliPath),
    )
    const previous = this.accounts.get(key)
    this.accounts.set(key, {
      ...target,
      revision:
        previous?.owner === target.owner &&
        previous.account === target.account &&
        previous.environment === target.environment
          ? previous.revision
          : randomBytes(12).toString('hex'),
    })
    this.diagnostics.delete(key)
    return key
  }
  private call(
    row: Row,
    action: string,
    signal: AbortSignal,
    options: Record<string, unknown> = {},
  ) {
    return this.bridge(
      {
        action,
        id: row.job.id,
        profile: row.job.profile,
        owner: row.owner,
        sandboxId: row.sandboxId,
        ...options,
      },
      signal,
      this.config.cliPath,
    )
  }
  private requireOpen(root?: string): asserts root is string {
    if (!root || !this.open(root)) throw Error('请先打开原本地项目，取回结果不会重跑 GPU')
  }
  private async sameRoot(row: Row) {
    this.requireOpen(row.root)
    await this.assertOrigin?.(row.root)
    if ((await directoryId(row.root)) !== row.directoryId)
      throw Error('原项目目录已变化，操作已取消')
    this.requireOpen(row.root)
  }
  private async submit(
    input: ModalRun,
    root: string,
    directory: string,
    owner: string,
    signal: AbortSignal,
  ) {
    if (
      this.rows.some(
        (r) =>
          (!r.job.released || (r.job.status === 'succeeded' && !r.job.fetched)) &&
          overlapsOutput(
            outputPath(r.directoryId, r.job.output),
            outputPath(directory, input.output),
          ),
      )
    ) {
      throw Error('结果目录与已有任务重叠，请先核对原任务状态或取回结果')
    }
    const cost = estimateModalGpu(input.gpu, input.minutes)
    if (cost > (input.budgetUsd ?? this.config.guardrail.defaultBudgetUsd))
      throw Error('GPU 估算超过本次预算或默认护栏，请缩短运行时间或明确指定更高预算')
    if (
      input.cache &&
      !this.rows.some(
        (r) =>
          r.owner === owner &&
          r.root === root &&
          r.directoryId === directory &&
          r.job.profile === input.profile &&
          r.job.id === input.cache &&
          r.job.cacheReady &&
          r.job.released &&
          !r.job.cleaned,
      )
    )
      throw Error('原工作区没有可用的缓存')
    const job: ModalJob = {
      ...input,
      id: 'studio-' + randomBytes(12).toString('hex'),
      status: 'submitting',
      startedAt: Date.now(),
      logs: '',
      released: false,
      fetched: false,
      files: [],
      cacheReady: false,
    }
    const row: Row = { owner, root, job, autoFetch: true, directoryId: directory }
    await withInputs(root, input, this.check, async (stage) => {
      await this.sameRoot(row)
      signal.throwIfAborted()
      // No await between admission and the local record seen by the quit guard.
      if (this.quitting) throw Error('Studio 正在退出，未提交任务')
      this.rows.unshift(row)
      try {
        await this.save()
      } catch (e) {
        this.rows.shift()
        throw e
      }
      try {
        try {
          await this.sameRoot(row)
          signal.throwIfAborted()
        } catch (e) {
          throw new Unsubmitted(failure(e))
        }
        const result = await this.call(row, 'run', signal, {
          stage,
          script: job.script,
          gpu: job.gpu,
          minutes: job.minutes,
          keepCache: !!job.keepCache,
          cache: job.cache,
        })
        row.sandboxId = z.object({ sandboxId: name }).parse(result).sandboxId
        job.status = 'running'
      } catch (e) {
        if (e instanceof Unsubmitted) {
          job.status = 'failed'
          job.released = true
          job.unsubmitted = true
          job.cleaned = !e.volumeUnverified
          job.endedAt = Date.now()
          job.error =
            failure(e) +
            (e.volumeUnverified ? ' · 请在 Modal 控制台核对可能残留的卷 cclink-' + job.id : '')
          throw Error(job.error)
        }
        job.status = 'unknown'
        job.error = failure(e) + ' · 提交待核实，请勿重复启动'
        throw Error(job.error)
      } finally {
        await this.save()
      }
    })
  }
  private async clean(row: Row, signal: AbortSignal) {
    const job = row.job
    if (
      job.unsubmitted ||
      job.cleaned ||
      !job.released ||
      (job.status === 'succeeded' && !job.fetched) ||
      this.rows.some((r) => !r.job.released && r.job.cache === job.id)
    )
      throw Error('任务未释放、结果未取回、缓存被引用或已清理')
    await this.call(row, 'clean', signal)
    job.cacheReady = false
    job.cleaned = true
    job.error = undefined
  }
  private async fetch(row: Row, signal: AbortSignal) {
    const job = row.job
    if (job.status !== 'succeeded' || !job.released || job.fetched || job.cleaned)
      throw Error('没有可取回的结果')
    await this.sameRoot(row)
    job.files = await receiveResults(
      row.root,
      job.output,
      this.check,
      async (stage) => {
        const result = await this.call(row, 'fetch', signal, { stage })
        await this.sameRoot(row)
        signal.throwIfAborted()
        return z.object({ files: z.array(modalPath) }).parse(result).files
      },
      async () => {
        await this.sameRoot(row)
        signal.throwIfAborted()
      },
    )
    row.autoFetch = false
    job.fetched = true
    job.error = undefined
    // Persist proof of receipt before ever releasing remote storage.
    await this.save()
    if (!job.keepCache) {
      try {
        await this.clean(row, signal)
      } catch (e) {
        job.error = '结果已取回，存储清理待核实 · ' + failure(e)
      }
    }
  }
  private async readRemote(row: Row, action: 'status' | 'stop', signal: AbortSignal) {
    const state = remote.parse(await this.call(row, action, signal))
    if (row.sandboxId && row.sandboxId !== state.sandboxId) throw Error('云端任务编号发生变化')
    return state
  }
  private async reconcile(row: Row, signal: AbortSignal, stop = false) {
    const { job } = row
    if (job.released) throw Error('GPU 已释放')
    try {
      const state = await this.readRemote(row, stop ? 'stop' : 'status', signal)
      row.sandboxId = state.sandboxId || undefined
      job.status = state.status
      job.released = state.released && state.status !== 'running'
      job.cacheReady = job.released && state.cacheReady
      job.logs = redact(state.logs).slice(-16384)
      job.error = state.reason ? redact(state.reason).slice(0, 500) : undefined
      if (job.released) job.endedAt = Date.now()
    } catch (e) {
      job.status = 'unknown'
      job.error = 'GPU 释放待核实，可能仍在计费 · ' + failure(e)
      throw Error(job.error)
    }
  }
  async tick() {
    if (this.polling || this.lifetime.signal.aborted) return
    this.polling = true
    try {
      for (const row of [...this.rows]) {
        if (this.lifetime.signal.aborted) break
        if (
          row.job.released &&
          (!row.autoFetch || row.job.status !== 'succeeded' || !this.open(row.root))
        )
          continue
        await this.queue
          .run(async () => {
            const { job } = row
            if (!job.released) {
              try {
                await this.reconcile(row, this.lifetime.signal)
              } finally {
                await this.save()
              }
            }
            if (
              row.autoFetch &&
              job.released &&
              job.status === 'succeeded' &&
              !job.fetched &&
              this.open(row.root)
            ) {
              row.autoFetch = false
              try {
                await this.fetch(row, this.lifetime.signal)
              } catch (e) {
                job.error = '取回失败，请重试 · ' + failure(e)
              } finally {
                await this.save()
              }
            }
          })
          .catch(() => {})
      }
    } finally {
      this.polling = false
    }
  }
  // root is supplied only by a trusted project caller (MCP). Host IPC always
  // receives the global projection, including after a project-bound upload.
  async request(
    raw: ModalRequest,
    root?: string,
    abort?: AbortSignal,
    approval?: { directory: string; implicit: boolean },
  ): Promise<ModalResponse> {
    const input = modalRequest.parse(raw)
    let profile = 'profile' in input ? input.profile : undefined
    if (input.action === 'snapshot')
      profile ??= this.current ?? this.config.defaultProfile ?? this.cliDefault
    if (input.action === 'setCli') profile = this.current
    if (input.action !== 'refresh') profile ??= this.config.defaultProfile
    const prior = profile ? this.accounts.get(profile) : undefined
    const local = root ?? (input.action === 'run' ? input.workspaceId : undefined)
    let directory: string | undefined
    const view = () => this.view(profile, root, directory)
    if (input.action === 'run' && this.quitting)
      return { ok: false, error: 'Studio 正在退出，未提交任务', snapshot: view() }
    if (local !== undefined) {
      try {
        this.requireOpen(local)
        await this.assertOrigin?.(local)
        directory = await directoryId(local)
        this.requireOpen(local)
        if (approval && approval.directory !== directory) {
          throw Error('确认期间原项目目录已变化，请重新核对')
        }
      } catch (e) {
        directory = undefined
        return { ok: false, error: failure(e), snapshot: view() }
      }
    }
    if (input.action === 'snapshot') return { ok: true, snapshot: view() }
    const signal = abort ? AbortSignal.any([abort, this.lifetime.signal]) : this.lifetime.signal
    return this.queue.run(async () => {
      let probing = false
      try {
        signal.throwIfAborted()
        if (input.action === 'setCli') {
          let cliPath: string | undefined
          if (input.cliPath) {
            const { executable } = await modalInterpreter(input.cliPath)
            cliPath = diskConfig.shape.cliPath.parse(executable)
            profiles.parse(await this.bridge({ action: 'profiles' }, signal, cliPath))
          }
          await this.configure({ cliPath })
          this.accounts.clear()
          this.diagnostics.clear()
        }
        if (input.action === 'setGuardrail') {
          if (
            !prior ||
            prior.revision !== input.accountRevision ||
            prior.revision !== this.accounts.get(profile!)?.revision
          )
            throw Error('Modal 账号已变化，请重新检测')
          probing = true
          await this.listProfiles(signal)
          await this.probe(input.profile, signal)
          probing = false
          if (this.accounts.get(input.profile)?.revision !== input.accountRevision)
            throw Error('Modal 账号已变化，请重新检测')
          await this.configure({
            guardrail: input.guardrail,
            needsReview: undefined,
            spendLimitBinding: input.guardrail.spendLimitConfirmed
              ? spendLimitBinding(input.profile, prior.owner)
              : undefined,
          })
          return { ok: true, snapshot: view() }
        }
        probing = true
        await this.listProfiles(signal)
        const defaultProfile = this.config.defaultProfile ?? this.cliDefault
        if (approval?.implicit && profile !== defaultProfile) {
          probing = false
          throw Error('默认计费工作区已变化，请重新核对目标')
        }
        profile ??= defaultProfile
        profile = await this.probe(profile, signal)
        probing = false
        if (root === undefined) this.current = profile
        const { owner, revision } = this.accounts.get(profile)!
        if (root !== undefined && (input.action === 'refresh' || prior?.revision !== revision))
          this.changed()
        if (local !== undefined) {
          const originalDirectory = directory
          directory = undefined
          this.requireOpen(local)
          await this.assertOrigin?.(local)
          if ((await directoryId(local)) !== originalDirectory)
            throw Error('原项目目录已变化，请重新打开项目')
          this.requireOpen(local)
          directory = originalDirectory
        }
        const scoped = this.scopedRows(profile, root, directory)
        if (
          input.action !== 'refresh' &&
          input.action !== 'setCli' &&
          ((prior && prior.revision !== revision) ||
            (input.accountRevision && input.accountRevision !== revision))
        )
          throw Error('Modal 账号已变化，请重新核对')
        if (input.action === 'setDefault') {
          await this.configure({ defaultProfile: profile })
        }
        if (
          input.action === 'refresh' ||
          input.action === 'setCli' ||
          input.action === 'setDefault'
        ) {
          for (const row of scoped) {
            const job = row.job
            // A final volume commit may arrive after the terminal status. Only
            // refresh cache availability; never undo a verified release.
            if (
              job.unsubmitted ||
              (job.released && (!job.keepCache || job.cleaned || job.cacheReady))
            )
              continue
            try {
              if (job.released) {
                const result = await this.readRemote(row, 'status', signal)
                if (!result.released || !result.cacheReady) continue
                job.cacheReady = true
              } else {
                await this.reconcile(row, signal)
              }
            } catch {
              signal.throwIfAborted()
              if (job.released) continue
              // A lookup error is already recorded on this job by reconcile.
            }
            await this.save()
          }
        } else if (input.action === 'run') {
          this.requireOpen(local)
          if (this.configWarning) throw Error(this.configWarning)
          const { accountRevision: _revision, expectedGuardrail, sourceId, ...run } = input
          if (
            !expectedGuardrail &&
            exceedsModalGuardrail(
              run.minutes,
              run.budgetUsd ?? this.config.guardrail.defaultBudgetUsd,
              this.config.guardrail,
            )
          )
            throw Error('超出默认护栏，请重新核对并确认')
          if (
            expectedGuardrail &&
            JSON.stringify(expectedGuardrail) !== JSON.stringify(this.guardrail(profile))
          )
            throw Error('默认护栏已变化，请重新核对并确认')
          if (
            sourceId &&
            !scoped.some(
              (r) =>
                r.job.id === sourceId &&
                r.job.released &&
                r.root === local &&
                r.directoryId === directory,
            )
          )
            throw Error('原项目目录已变化，不能重跑')
          await this.submit(run, local, directory!, owner, signal)
        } else {
          const row = scoped.find((r) => r.job.id === input.id)
          if (!row) throw Error('当前项目和 Modal 工作区没有该任务')
          try {
            if (input.action === 'stop') await this.reconcile(row, signal, true)
            else if (input.action === 'fetch') await this.fetch(row, signal)
            else await this.clean(row, signal)
          } finally {
            await this.save()
          }
        }
        return { ok: true, snapshot: view() }
      } catch (e) {
        const error = failure(e)
        if (probing) {
          this.diagnostics.set(profile ?? '', error)
          if (root === undefined) this.current = profile
          else this.changed()
        }
        return { ok: false, error, snapshot: view() }
      }
    })
  }
}
