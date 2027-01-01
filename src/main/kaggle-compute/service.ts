import { createHash, randomBytes } from 'node:crypto'
import { readFile, realpath, lstat, readdir, rm } from 'node:fs/promises'
import { join, relative, dirname, basename } from 'node:path'
import { z } from 'zod'
import {
  kaggleJob,
  kaggleOwner,
  kagglePath,
  kaggleRequest,
  kaggleLog,
  kaggleQuota,
  sensitive,
  cloudStatus,
  terminal,
  type KaggleRequest,
  type KaggleSnapshot,
  type KaggleResponse,
  type KaggleLog,
  type KaggleRun,
} from '../../shared/kaggle-compute'
import { ComputeQueue, saveComputeState } from '../cloud-compute/state'
import {
  computeFiles,
  resolveComputeFile,
  directoryId,
  directoryIdSync,
  overlapsOutput,
  type FileGuard,
} from '../cloud-compute/files'
import { CliMissing, redact, type KaggleBridge, type Operation } from './bridge'

const hash = z.string().regex(/^[0-9a-f]{64}$/)
const number = z.number().int().positive()
const proof = z.strictObject({
  sourceHash: hash,
  bundleHash: z.union([hash, z.literal('')]),
  inputsHash: hash,
})
const record = z.strictObject({
  job: kaggleJob,
  account: hash,
  root: z.string().min(1),
  directory: z.string(),
  project: z.string().optional(),
  projectDirectory: z.string().optional(),
  stageName: z
    .string()
    .regex(/^\.studio-kaggle-[a-zA-Z0-9]{6}$/)
    .optional(),
  proof: proof.optional(),
  kernelId: number.optional(),
  datasetId: number.optional(),
  datasetSent: z.literal(true).optional(),
  log: kaggleLog.optional(),
  manifest: hash.optional(),
  tree: hash.optional(),
  stageId: z.string().optional(),
})
type Row = z.infer<typeof record>
type Job = Row['job']
const journal = z.strictObject({ version: z.literal(1), rows: z.array(record) })
const probe = z.strictObject({
  owner: kaggleOwner.optional(),
  auth: z.enum(['ACCESS_TOKEN', 'LEGACY_API_KEY', 'OAUTH']).optional(),
  version: z.string().max(64),
  sdk: z.string().max(64),
})
const statusResult = z.union([
  z.strictObject({ missing: z.literal(true) }),
  z.strictObject({ kernelId: number, status: z.string(), reason: z.string() }),
])
const artifacts = z.strictObject({
  outputs: z.number().int().min(0).max(1000),
  checkpoint: z.boolean(),
  manifest: hash,
  tree: hash,
})
const localFile = resolveComputeFile.bind(null, () =>
  Error('请使用项目内普通文件和未占用的输出目录'),
)
const files = computeFiles({
  prefix: 'studio-kaggle-',
  parse: (p) => kagglePath.parse(p),
  sensitive,
  localFile,
})
const temporary = (r: Row) =>
  r.datasetSent && r.job.uploads?.length ? r.job.id.replace('studio-kg-', 'studio-in-') : undefined
const recoverDataset = (row: Row): Partial<Job> =>
  row.datasetSent
    ? { phase: 'DATASET_UNKNOWN' }
    : { phase: 'LOCAL_FAILED', error: '缺少临时集创建记录，请在 Kaggle 核对' }
const active = (r: Row) => !['LOCAL_FAILED', 'TERMINAL'].includes(r.job.phase)
const reserves = (r: Row) => active(r) && r.job.phase !== 'DATASET_UNKNOWN'
const key = (owner: string) => createHash('sha256').update(owner.toLowerCase()).digest('hex')
const inode = (dir: string) => dir.split(':').slice(-2).join(':')
const mask = (name: string) => name.slice(0, 1) + '***'
const detail = (e: unknown, owner?: string) =>
  e instanceof z.ZodError
    ? 'Kaggle 参数或回包无效'
    : redact(e instanceof Error ? e.message : 'Kaggle 操作失败', owner).slice(0, 500)
const delay = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const cancel = () => {
      clearTimeout(timer)
      reject(Error('已中断'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, ms)
    signal.addEventListener('abort', cancel, { once: true })
  })
export type Binding = {
  root?: string
  project?: string
  projectDirectory?: string
  generation?: number
  account?: string
  agent?: boolean
  targetId?: string
  canWrite?: () => boolean
  disabled?: AbortSignal
  inputsHash?: string
  directory?: string
  signal?: AbortSignal
}
type Options = {
  bridge: KaggleBridge
  open: (root: string) => boolean
  check: FileGuard
  origin: (root: string) => Promise<void>
  openUrl: (url: string) => Promise<void>
  changed: () => void
  wait?: typeof delay
}

export class KaggleComputeService {
  private rows: Row[] = []
  private readonly queue = new ComputeQueue()
  private lifetime = new AbortController()
  private pending = new Set<Promise<unknown>>()
  private busy = new Set<string>()
  private owner?: string
  private account?: string
  private state: Omit<KaggleSnapshot, 'jobs'> = { health: 'idle', revision: 0 }
  private frozen = false
  private quitting = false
  private generation = 0
  private detection = 0
  private probing = false
  private verifying = 0
  private retryUntil = 0
  private timer?: ReturnType<typeof setTimeout>
  private interval = 15000
  private streams = new Map<string, AbortController>()
  private logs = new Map<string, KaggleLog>()
  private streamErrors = new Map<string, string>()
  private get file() {
    return join(this.directory, 'jobs.json')
  }
  constructor(
    private directory: string,
    private options: Options,
  ) {}
  private emit() {
    this.state.revision++
    if (!this.lifetime.signal.aborted) this.options.changed()
  }
  private track<T>(p: Promise<T>) {
    this.pending.add(p)
    const done = () => this.pending.delete(p)
    void p.then(done, done)
    return p
  }
  async start() {
    try {
      const data = await readFile(this.file, 'utf8').catch((e) => {
        if (e.code !== 'ENOENT') throw e
      })
      if (data === undefined) return
      const { rows } = journal.parse(JSON.parse(data))
      if (new Set(rows.map((r) => r.job.id)).size !== rows.length) throw Error()
      for (const row of rows) {
        const j = row.job
        if (row.log) row.log = this.cleanLog(row.log)
        if (j.error) j.error = redact(j.error)
        if (j.phase === 'PUSHING') j.phase = 'SUBMIT_UNKNOWN'
        if (j.phase === 'PACKAGING') {
          j.phase = 'LOCAL_FAILED'
          j.error = '打包中断，未提交'
        }
        if (!row.datasetSent) delete row.datasetId
        if (['UPLOADING', 'DATASET_WAIT', 'DATASET_UNKNOWN'].includes(j.phase)) {
          Object.assign(j, recoverDataset(row))
        }
        if (j.pull === 'downloading' && !row.stageName) j.pull = 'failed'
        if (j.cleanup === 'deleting') j.cleanup = 'partial'
      }
      this.rows = rows
      if (rows.some((r) => active(r) || r.job.pull === 'publishing' || r.stageName))
        this.schedule(0)
    } catch {
      this.freeze('任务记录损坏，已保留原文件并暂停写入')
    }
  }
  private freeze(message: string) {
    this.frozen = true
    this.stopStreams()
    clearTimeout(this.timer)
    this.state.health = 'failed'
    this.state.diagnostic = message
    this.emit()
  }
  async stop() {
    clearTimeout(this.timer)
    this.lifetime.abort()
    this.stopStreams()
    await Promise.allSettled([...this.pending])
    await this.queue.drain()
  }
  setQuitting(value: boolean) {
    this.quitting = value
  }
  get outstandingKernels() {
    // Include other accounts without exposing their names, paths or logs.
    return this.rows.filter(
      ({ job }) =>
        ['PUSHING', 'SUBMIT_UNKNOWN', 'TRACKING'].includes(job.phase) &&
        !job.kernelDeleted &&
        !terminal(job.status),
    ).length
  }
  private schedule(ms = this.interval) {
    clearTimeout(this.timer)
    if (this.lifetime.signal.aborted || this.frozen) return
    this.timer = setTimeout(
      () => void this.refresh(false).catch(() => {}),
      Math.min(2147483647, Math.max(ms, this.retryUntil - Date.now())),
    )
    this.timer.unref()
  }
  private async save(
    row: Row,
    job: Partial<Job>,
    fields: Partial<Omit<Row, 'job'>> = {},
    expected?: Job,
    generation = this.generation,
  ) {
    return this.queue.run(async () => {
      if (this.frozen) throw Error('任务记录不可写')
      if (
        expected &&
        (row.job !== expected ||
          this.busy.has(expected.id) ||
          row.account !== this.account ||
          generation !== this.generation)
      )
        throw Error('历史核查结果已过期')
      const next = record.parse({
        ...row,
        ...fields,
        job: { ...row.job, ...job, jobRevision: row.job.jobRevision + 1 },
      })
      const updated = this.rows.map((r) => (r === row ? next : r))
      try {
        await saveComputeState(this.file, JSON.stringify({ version: 1, rows: updated }))
      } catch {
        this.freeze('任务记录保存失败，请检查磁盘并重启核对原任务')
        throw Error('任务记录保存失败')
      }
      Object.assign(row, next)
      this.emit()
    })
  }
  private sameProject(r: Row, root: string, cache = new Map<string, string>()) {
    if (r.root !== root) return false
    if (r.project && r.projectDirectory) {
      try {
        if (directoryIdSync(r.project) !== r.projectDirectory) return false
      } catch {
        return false
      }
    }
    if (!cache.has(root)) {
      try {
        cache.set(root, directoryIdSync(root))
      } catch {
        cache.set(root, '')
      }
    }
    return !!r.directory && cache.get(root) === r.directory
  }
  private scope(root?: string, project = root, cache = new Map<string, string>()) {
    return this.rows.filter(
      (r) =>
        r.account === this.account &&
        (root === undefined ||
          ((r.project ?? r.root) === project && this.sameProject(r, root, cache))),
    )
  }
  private find(id: string, root?: string, project = root) {
    const row = this.scope(root, project).find((r) => r.job.id === id)
    if (!row) throw Error('当前账号或项目没有此任务')
    return row
  }
  private lock(r: Row) {
    const j = r.job
    if (j.cleanup === 'cleaned') return '资源已清理'
    if (this.busy.has(j.id)) return '操作进行中'
    if (j.phase === 'DATASET_UNKNOWN') return '临时集归属待核实，未推送任务'
    if (active(r)) return '请等待平台终态'
    if (!r.kernelId && !r.datasetId) return '没有已核实的自有资源'
    if (!j.kernelDeleted && j.status === 'COMPLETE' && j.outputs !== 0 && j.pull !== 'fetched')
      return '请先取回结果'
    if (
      this.scope().some(
        (child) =>
          reserves(child) &&
          (child.job.resumeFrom === j.id ||
            (temporary(r) &&
              child.job.dataset?.toLowerCase() ===
                (this.owner + '/' + temporary(r)).toLowerCase())),
      )
    )
      return '有未结束的任务引用该资源'
    return undefined
  }
  private readable(generation = this.generation) {
    return !this.probing && !this.verifying && generation === this.generation
  }
  snapshot(root?: string, project = root): KaggleSnapshot {
    if (!this.readable())
      return {
        revision: this.state.revision,
        health: this.frozen ? 'failed' : 'idle',
        diagnostic: this.frozen ? this.state.diagnostic : undefined,
        jobs: [],
      }
    const cache = new Map<string, string>()
    return {
      ...this.state,
      accountKey: this.account,
      jobs: this.scope(root, project, cache).map((r) => ({
        ...r.job,
        workspaceId: r.root,
        projectId: r.project ?? r.root,
        projectKey: createHash('sha256')
          .update(JSON.stringify([r.root, r.directory]))
          .digest('hex'),
        open: this.options.open(r.project ?? r.root) && this.sameProject(r, r.root, cache),
        temporary: temporary(r),
        lock: this.lock(r),
        dataset: r.job.dataset?.replace(/^[^/]+/, (s) => mask(s)),
      })),
    }
  }
  private async project(root: string, expected?: string, project = root) {
    if (!this.options.open(project)) throw Error('请打开原本地项目，固定空间不可用')
    await this.options.origin(project)
    const id = await directoryId(root)
    if ((expected && id !== expected) || (await this.options.check(root)) !== root)
      throw Error('项目目录已变化')
    return id
  }
  private checkAccount(r?: Row) {
    if (this.frozen || !this.account || !this.owner || (r && r.account !== this.account))
      throw Error('账号已变化或不可用，请重新检测')
    return this.owner
  }
  private params(r: Row) {
    const {
      id,
      script,
      uploads,
      output,
      gpu,
      minutes,
      dataset,
      resumeFrom,
      enableInternet,
      status,
    } = r.job
    return {
      id,
      script,
      uploads,
      output,
      gpu,
      minutes,
      dataset,
      resumeFrom,
      enableInternet,
      status,
      owner: this.checkAccount(r),
      ...r.proof,
      kernelId: r.kernelId,
      datasetId: r.datasetId,
      datasetSent: r.datasetSent,
      manifest: r.manifest,
      tree: r.tree,
    }
  }
  private switchAccount(owner?: string) {
    if (owner !== this.owner) {
      this.generation++
      this.history.clear()
      this.historyTask = undefined
      this.retryUntil = 0
      this.stopStreams()
    }
    this.owner = owner
    this.account = owner ? key(owner) : undefined
  }
  private invalidate() {
    if (this.frozen) return
    this.switchAccount()
    this.probing = false
    this.detection++
    this.state = {
      revision: this.state.revision,
      health: 'auth',
      diagnostic: '账号已变化，请重新检测',
    }
    this.emit()
  }
  private readonly invoke: KaggleBridge = async (...args) => {
    const generation = this.generation
    try {
      const result = await this.options.bridge(...args)
      if (generation !== this.generation || this.frozen) throw Error('请求已过期')
      return result
    } catch (e) {
      if (generation === this.generation && !this.frozen && e instanceof Error) {
        if (e.message.includes('账号已变化')) this.invalidate()
        const retry = this.retryAfter(e)
        if (retry) {
          this.retryUntil = Math.max(this.retryUntil, Date.now() + retry)
          this.schedule()
        }
      }
      throw e
    }
  }
  private retryAfter(error: unknown) {
    if (!(error instanceof Error)) return 0
    const seconds =
      'retryAfter' in error
        ? Number(error.retryAfter)
        : Number(/^429 (\d+)$/.exec(error.message)?.[1])
    return Number.isFinite(seconds) ? Math.max(seconds, 1) * 1000 : 0
  }
  private async call(
    r: Row,
    op: Operation,
    extra: Record<string, unknown> = {},
    signal = this.lifetime.signal,
    log?: (data: KaggleLog) => void,
  ) {
    signal.throwIfAborted()
    const payload = { ...this.params(r), ...extra }
    const value = await this.invoke(op, payload, signal, log)
    this.checkAccount(r)
    return value
  }
  private async verifyOwner(account: string, signal: AbortSignal) {
    this.verifying++
    try {
      const latest = probe.parse(await this.invoke('probe', {}, signal))
      if (!latest.owner || key(latest.owner) !== account || account !== this.account) {
        this.invalidate()
        throw Error('账号已变化，请重新核对')
      }
    } finally {
      this.verifying--
    }
  }
  private gate(
    r: Row,
    signal: AbortSignal,
    binding: Binding,
    cleanup = false,
    expected = r.job.jobRevision,
  ) {
    signal.throwIfAborted()
    this.checkAccount(r)
    if (
      binding.generation !== this.generation ||
      (binding.account && binding.account !== r.account)
    )
      throw Error('账号授权已失效')
    if (binding.disabled?.aborted || (binding.canWrite && !binding.canWrite()))
      throw Error('工具已禁用，后续写入已停止')
    if (r.job.jobRevision !== expected || !this.busy.has(r.job.id)) throw Error('任务已变化')
    if (!cleanup && !this.options.open(r.project ?? r.root)) throw Error('请打开原本地项目')
    if ((!cleanup || binding.root) && !this.sameProject(r, binding.root ?? r.root))
      throw Error('项目目录已变化')
  }
  private async write(
    r: Row,
    op: 'createDataset' | 'push' | 'deleteKernel' | 'deleteDataset' | 'publish',
    extra: Record<string, unknown>,
    signal: AbortSignal,
    binding: Binding,
  ) {
    let revision = r.job.jobRevision
    const authorize = () => {
      try {
        // A create may have been packaging or waiting for its journal write at quit.
        if (op === 'push' && this.quitting) throw Error('Studio 正在退出，未推送任务')
        this.gate(r, signal, binding, op === 'deleteKernel' || op === 'deleteDataset', revision)
      } catch (e) {
        throw Object.assign(e as Error, { unsubmitted: true })
      }
    }
    let payload
    try {
      authorize()
      payload = { ...this.params(r), ...extra }
      if (op === 'deleteDataset') delete payload.dataset
    } catch (e) {
      throw Object.assign(e instanceof Error ? e : Error('写入已停止'), { unsubmitted: true })
    }
    const childSignal = binding.disabled ? AbortSignal.any([signal, binding.disabled]) : signal
    const dispatched = async () => {
      await this.save(r, {}, { datasetSent: true })
      revision = r.job.jobRevision
    }
    return this.invoke(
      op,
      payload,
      childSignal,
      undefined,
      authorize,
      op === 'createDataset' ? dispatched : undefined,
    )
  }
  private stopStreams() {
    for (const c of this.streams.values()) c.abort()
    this.streams.clear()
    this.logs.clear()
    this.streamErrors.clear()
  }
  private async detect(ticket: number) {
    if (this.frozen) throw Error(this.state.diagnostic)
    const signal = this.lifetime.signal
    this.probing = true
    let result: z.infer<typeof probe> | undefined, failure: unknown
    try {
      result = probe.parse(await this.invoke('probe', {}, signal))
    } catch (e) {
      failure = e
    }
    if (ticket !== this.detection) return
    this.probing = false
    if (this.frozen) return
    this.switchAccount(result?.owner)
    this.state = {
      revision: this.state.revision,
      checkedAt: Date.now(),
      health: failure
        ? failure instanceof CliMissing
          ? 'missing'
          : 'failed'
        : this.owner
          ? 'ready'
          : 'auth',
      version: result?.version,
      sdk: result?.sdk,
      auth: result?.auth,
      maskedUser: this.owner ? mask(this.owner) : undefined,
      diagnostic: failure ? detail(failure) : undefined,
    }
    this.emit()
    if (!this.owner) return
    if (this.retryUntil > Date.now()) {
      this.state.diagnostic = '平台限流，稍后重试'
      return
    }
    try {
      const quota = kaggleQuota.parse(await this.invoke('quota', { owner: this.owner }, signal))
      if (this.frozen || ticket !== this.detection) return
      this.state.quota = quota
    } catch (e) {
      if (this.frozen || ticket !== this.detection) return
      this.state.diagnostic = '配额暂不可用 · ' + detail(e, this.owner)
    }
    this.emit()
  }
  private history = new Map<string, Promise<void>>()
  private async refreshTarget(id: string, root?: string, project = root) {
    const r = this.find(id, root, project)
    const pending = this.history.get(id)
    if (pending) return pending
    if (this.retryUntil > Date.now()) return
    if (
      active(r) ||
      r.stageName ||
      r.job.pull === 'publishing' ||
      this.busy.has(id) ||
      r.job.cleanup === 'cleaned'
    )
      return
    // Background reads do not lock the job. Discard stale results inside the save queue.
    const generation = this.generation
    let expected = r.job
    const persist = async (job: Partial<Job>, fields?: Partial<Omit<Row, 'job'>>) => {
      await this.save(r, job, fields, expected, generation)
      expected = r.job
    }
    const task = (async () => {
      try {
        try {
          await this.reconcile(r, persist)
        } finally {
          if (
            generation === this.generation &&
            this.retryUntil <= Date.now() &&
            expected === r.job &&
            !this.busy.has(id) &&
            temporary(r) &&
            r.datasetId &&
            !expected.datasetDeleted &&
            (await this.dataset(r)).state === 'deleted'
          ) {
            const cleaned = !r.kernelId || expected.kernelDeleted
            await persist({
              datasetDeleted: true,
              ...(cleaned ? { cleanup: 'cleaned', error: undefined } : {}),
            })
          }
        }
      } catch (e) {
        const error = detail(e, this.owner)
        if (
          !this.frozen &&
          generation === this.generation &&
          r.account === this.account &&
          expected === r.job &&
          !this.busy.has(id) &&
          expected.error !== error
        )
          await persist({ error })
      } finally {
        if (generation === this.generation) this.history.delete(id)
      }
    })()
    this.history.set(id, task)
    return task
  }
  private historyTask?: Promise<void>
  private checkHistory(rows: Row[]) {
    if (this.historyTask || !rows.length) return
    const generation = this.generation
    const worker = async () => {
      for (let r = rows.shift(); r; r = rows.shift()) {
        if (
          generation !== this.generation ||
          this.lifetime.signal.aborted ||
          this.frozen ||
          this.account !== r.account
        )
          return
        await this.refreshTarget(r.job.id)
      }
    }
    this.historyTask = this.track(
      Promise.allSettled([worker(), worker()]).then(() => {
        if (generation === this.generation) this.historyTask = undefined
      }),
    )
  }
  private async refreshForAgent(root?: string, id?: string, project = root) {
    const target = id ? this.scope(root, project).find((r) => r.job.id === id) : undefined
    const wasActive = target && active(target)
    await this.refresh(false)
    if (id && !wasActive) await this.refreshTarget(id, root, project)
  }
  private refresh(manual = true) {
    clearTimeout(this.timer)
    const ticket = ++this.detection
    return this.track(
      (async () => {
        let failed = false
        try {
          await this.detect(ticket)
          if (ticket !== this.detection || this.frozen) return
          failed = !this.account
          const history: Row[] = []
          for (const r of this.scope()) {
            if (ticket !== this.detection || this.frozen || this.retryUntil > Date.now()) break
            if (!active(r) && r.job.pull !== 'publishing' && !r.stageName) {
              if (manual && r.job.cleanup !== 'cleaned') history.push(r)
              continue
            }
            if (this.busy.has(r.job.id) || (r.job.cleanup === 'cleaned' && !r.stageName)) continue
            this.busy.add(r.job.id)
            try {
              await this.reconcile(r)
            } catch (e) {
              failed = true
              const error = detail(e, this.owner)
              if (ticket !== this.detection || r.account !== this.account) break
              if (!this.frozen && r.job.error !== error) await this.save(r, { error })
            } finally {
              this.busy.delete(r.job.id)
            }
          }
          if (ticket === this.detection) this.checkHistory(history)
        } finally {
          if (ticket === this.detection && !this.frozen) {
            this.interval = failed ? Math.min(120000, this.interval * 2) : 15000
            if (
              this.retryUntil > Date.now() ||
              (this.account ? this.scope() : this.rows).some(
                (r) => active(r) || r.job.pull === 'publishing' || r.stageName,
              )
            )
              this.schedule()
            this.emit()
          }
        }
      })(),
    )
  }
  private async reconcile(
    r: Row,
    persist = (job: Partial<Job>, fields?: Partial<Omit<Row, 'job'>>) => this.save(r, job, fields),
  ) {
    const j = r.job
    if ((j.pull === 'publishing' || r.stageName) && this.options.open(r.project ?? r.root)) {
      await this.recoverPull(r)
      return
    }
    if (j.phase === 'DATASET_UNKNOWN' && !r.datasetSent) return persist(recoverDataset(r))
    if (
      r.datasetSent &&
      (j.phase === 'DATASET_UNKNOWN' ||
        (j.phase === 'LOCAL_FAILED' && r.proof?.bundleHash && !r.datasetId && !j.datasetDeleted))
    ) {
      const d = await this.dataset(r)
      if (d.datasetId)
        await persist(
          { phase: 'LOCAL_FAILED', error: '已核实临时集，未推送，请清理' },
          { datasetId: d.datasetId },
        )
      else if (d.state === 'deleted' && r.datasetId)
        await persist({
          phase: 'LOCAL_FAILED',
          datasetDeleted: true,
          cleanup: 'cleaned',
          error: '临时集已删除，未推送',
        })
      return
    }
    if (!['TRACKING', 'SUBMIT_UNKNOWN', 'TERMINAL'].includes(j.phase) || j.kernelDeleted) return
    const result = statusResult.parse(await this.call(r, 'status'))
    if ('missing' in result) {
      if (!terminal(j.status)) throw Error('原任务暂时不可见，等待核实')
      await persist({
        kernelDeleted: true,
        checkpoint: false,
        cleanup: r.datasetId && !j.datasetDeleted ? 'partial' : 'cleaned',
        error: '平台已找不到原任务',
      })
      return
    }
    const status = cloudStatus.safeParse(result.status)
    if (!status.success) throw Error('平台状态待核实')
    const s = status.data
    if (
      (terminal(j.status) && s !== j.status) ||
      (j.status === 'CANCEL_REQUESTED' && !terminal(s) && s !== j.status) ||
      (j.status === 'RUNNING' && s === 'QUEUED')
    )
      throw Error('平台状态变化待核实')
    const done = terminal(s)
    const reason = result.reason ? redact(result.reason, this.owner).slice(0, 500) : undefined
    if (j.status !== s || j.error !== reason || !r.kernelId)
      await persist(
        {
          phase: done ? 'TERMINAL' : 'TRACKING',
          status: s,
          checkedAt: Date.now(),
          endedAt: done ? (j.endedAt ?? Date.now()) : undefined,
          error: reason,
        },
        { kernelId: result.kernelId },
      )
    if (!done) return
    this.stopStream(j.id)
    let logError: unknown
    if (!r.log) {
      try {
        await persist({}, { log: this.cleanLog(await this.call(r, 'logs')) })
      } catch (e) {
        logError = e
      }
    }
    if (s === 'COMPLETE' && !r.manifest) {
      const { outputs, checkpoint, manifest, tree } = artifacts.parse(await this.call(r, 'output'))
      await persist({ outputs, checkpoint }, { manifest, tree })
    }
    if (logError) throw logError
  }
  private dataset(r: Row) {
    return this.call(r, 'datasetStatus').then((value) =>
      z.strictObject({ state: z.string(), datasetId: number.nullable() }).parse(value),
    )
  }
  private async inputs(root: string, job: KaggleRun) {
    const base = await realpath(root)
    const names = [job.script, ...(job.uploads ?? [])]
    const keys = names.map((p) => p.normalize('NFC').toLowerCase())
    if (new Set(keys).size !== keys.length) throw Error('上传文件重名')
    let bytes = 0
    for (const name of names) {
      const path = await localFile(root, name, false, this.options.check)
      const info = await lstat(path)
      bytes += info.size
      if (
        relative(base, path) !== name ||
        info.size > (name === job.script ? 1 : 64) * 1048576 ||
        bytes > 256 * 1048576
      )
        throw Error('上传文件超限或包含链接')
    }
    return base
  }
  private async package(
    root: string,
    job: KaggleRun,
    id: string,
    dir: string,
    stage: string,
    signal: AbortSignal,
    parentHash?: string,
    project = root,
  ) {
    const base = await this.inputs(root, job)
    await this.project(root, dir, project)
    return proof.parse(
      await this.invoke(
        'stage',
        { ...job, id, root: base, rootId: inode(dir), stage, parentHash },
        signal,
      ),
    )
  }
  prepare(root?: string, job?: KaggleRun, signal?: AbortSignal, targetId?: string, project = root) {
    return this.track(
      this.prepareBinding(
        root,
        job,
        signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal,
        targetId,
        project,
      ),
    )
  }
  private async prepareBinding(
    root: string | undefined,
    job: KaggleRun | undefined,
    signal: AbortSignal,
    targetId?: string,
    project = root,
  ) {
    signal.throwIfAborted()
    await this.refreshForAgent(root, targetId, project)
    this.checkAccount()
    const binding: Binding = { account: this.account, root, project, generation: this.generation }
    if (job && root) {
      const dir = await this.project(root, undefined, project)
      if (project && project !== root) binding.projectDirectory = await directoryId(project)
      binding.directory = dir
      binding.inputsHash = await files.withStage(
        async (stage) =>
          (
            await this.package(
              root,
              job,
              'studio-kg-' + randomBytes(12).toString('hex'),
              dir,
              stage,
              signal,
              undefined,
              project,
            )
          ).inputsHash,
      )
    }
    return binding
  }
  private async waitForDataset(row: Row, signal: AbortSignal, binding: Binding) {
    const waiting = binding.disabled ? AbortSignal.any([binding.disabled, signal]) : signal
    const deadline = Date.now() + 255000
    for (let i = 0; i < 20; i++) {
      this.gate(row, signal, binding)
      if (Date.now() >= deadline) break
      let d
      try {
        d = await this.dataset(row)
      } catch (e) {
        const retry = this.retryAfter(e)
        if (!retry || Date.now() + retry >= deadline) throw e
        await (this.options.wait ?? delay)(retry, waiting)
        continue
      }
      if (d.state === 'ready' && d.datasetId) {
        await this.save(row, {}, { datasetId: d.datasetId })
        return
      }
      if (['failed', 'deleted'].includes(d.state)) {
        if (d.datasetId) await this.save(row, { phase: 'LOCAL_FAILED' }, { datasetId: d.datasetId })
        throw Error('临时数据集创建失败')
      }
      await (this.options.wait ?? delay)(Math.min(15000, 1000 * 2 ** i), waiting)
    }
    throw Error('临时数据集就绪超时')
  }
  private async create(
    input: Extract<KaggleRequest, { action: 'create' }>,
    binding: Binding,
    signal: AbortSignal,
  ) {
    const { workspaceId: root, action: _action, accountKey: _accountKey, ...spec } = input
    const owner = this.checkAccount()
    const directory = await this.project(root, binding.directory, binding.project)
    const id = 'studio-kg-' + randomBytes(12).toString('hex')
    const row: Row = {
      root,
      directory,
      account: key(owner),
      project: binding.project,
      projectDirectory: binding.projectDirectory,
      job: {
        ...spec,
        id,
        startedAt: Date.now(),
        jobRevision: 1,
        phase: 'PACKAGING',
        checkpoint: false,
        pull: 'idle',
        cleanup: 'retained',
        kernelDeleted: false,
        datasetDeleted: false,
      },
    }
    const parent = spec.resumeFrom ? this.find(spec.resumeFrom, root, binding.project) : undefined
    if (
      parent &&
      (parent.directory !== directory ||
        !parent.job.checkpoint ||
        parent.job.status !== 'COMPLETE' ||
        !parent.manifest ||
        parent.job.cleanup !== 'retained' ||
        this.busy.has(parent.job.id))
    )
      throw Error('原项目检查点不可用')
    if (
      this.rows.some(
        (r) =>
          r.directory === directory &&
          !['DATASET_UNKNOWN', 'LOCAL_FAILED'].includes(r.job.phase) &&
          r.job.pull !== 'fetched' &&
          !r.job.kernelDeleted &&
          overlapsOutput(spec.output, r.job.output),
      )
    )
      throw Error('输出目录已预留')
    if (
      this.scope().some(
        (r) =>
          temporary(r) &&
          spec.dataset?.toLowerCase() === (owner + '/' + temporary(r)).toLowerCase() &&
          (r.job.cleanup !== 'retained' || this.busy.has(r.job.id)),
      )
    )
      throw Error('引用的数据集不可用')
    this.checkAccount(row)
    this.busy.add(id)
    // Reserve the destination and parent synchronously before awaiting disk I/O.
    this.rows.unshift(row)
    try {
      await this.save(row, {})
      await files.withInputs(
        root,
        spec,
        this.options.check,
        async (stage) => {
          await this.project(root, directory, binding.project)
          if (row.proof?.bundleHash) {
            await this.save(row, { phase: 'UPLOADING' })
            z.literal(true).parse(
              await this.write(row, 'createDataset', { stage }, signal, binding),
            )
            await this.save(row, { phase: 'DATASET_WAIT' }, { datasetSent: true })
            await this.waitForDataset(row, signal, binding)
          }
          signal.throwIfAborted()
          await this.project(root, directory, binding.project)
          if (binding.disabled?.aborted) throw Error('工具已禁用，未推送')
          await this.verifyOwner(row.account, signal)
          const parentParams = parent ? this.params(parent) : undefined
          await this.save(row, { phase: 'PUSHING' })
          const kernelId = number.parse(
            await this.write(row, 'push', { stage, parent: parentParams }, signal, binding),
          )
          await this.save(row, { phase: 'TRACKING' }, { kernelId })
        },
        async (stage) => {
          const evidence = await this.package(
            root,
            spec,
            id,
            directory,
            stage,
            signal,
            parent?.manifest,
            binding.project,
          )
          if (binding.inputsHash && binding.inputsHash !== evidence.inputsHash)
            throw Error('授权后上传文件已变化')
          await this.save(row, {}, { proof: evidence })
        },
        () => this.gate(row, signal, binding),
      )
      return id
    } catch (e) {
      const phase = row.job.phase
      if (phase === 'TRACKING')
        throw Object.assign(Error('已提交，临时目录清理失败，请按原编号核对'), { id })
      if (!this.frozen)
        await this.save(row, {
          phase:
            e instanceof Error &&
            'unsubmitted' in e &&
            e.unsubmitted === true &&
            ['PUSHING', 'UPLOADING'].includes(phase)
              ? 'LOCAL_FAILED'
              : phase === 'PUSHING'
                ? 'SUBMIT_UNKNOWN'
                : ['UPLOADING', 'DATASET_WAIT'].includes(phase) && !row.datasetId
                  ? 'DATASET_UNKNOWN'
                  : 'LOCAL_FAILED',
          error: detail(e, owner),
        })
      throw Object.assign(Error(detail(e, owner)), { id })
    } finally {
      this.busy.delete(id)
      this.emit()
      if (active(row)) this.schedule()
    }
  }
  private async recoverPull(r: Row) {
    await this.project(r.root, r.directory, r.project)
    const root = await realpath(r.root)
    const target = join(root, r.job.output)
    if (r.stageName && r.stageId) {
      const stage = join(dirname(target), r.stageName)
      const info = await lstat(stage).catch((e) => {
        if (e.code !== 'ENOENT') throw e
      })
      if (
        info &&
        info.isDirectory() &&
        (await realpath(stage)) === stage &&
        inode(await directoryId(stage)) === r.stageId
      ) {
        this.checkAccount(r)
        if (!this.options.open(r.project ?? r.root) || !this.sameProject(r, r.root))
          throw Error('原项目已变化')
        await rm(stage, { recursive: true, force: true })
      }
    }
    const cleared = { stageName: undefined, stageId: undefined }
    if (
      r.job.pull !== 'publishing' ||
      !(await lstat(target).catch((e) => {
        if (e.code !== 'ENOENT') throw e
      }))
    ) {
      await this.save(r, { pull: 'failed', error: '未发布结果，可重新取回' }, cleared)
      return
    }
    try {
      z.literal(true).parse(
        await this.call(r, 'publish', { root, rootId: inode(r.directory), stageId: r.stageId }),
      )
      await this.save(r, { pull: 'fetched', error: undefined }, cleared)
    } catch (e) {
      if (e instanceof Error && e.message === '取回目录冲突')
        await this.save(r, { pull: 'failed', error: e.message }, cleared)
      throw e
    }
  }
  private async pull(r: Row, signal: AbortSignal, binding: Binding) {
    if (r.job.pull === 'publishing' || r.stageName) {
      await this.recoverPull(r)
      if (r.job.pull === 'fetched') return
    }
    if (
      !r.manifest ||
      !r.job.outputs ||
      r.job.status !== 'COMPLETE' ||
      r.job.pull === 'fetched' ||
      r.job.kernelDeleted ||
      r.job.cleanup !== 'retained'
    )
      throw Error('暂无可取回的结果')
    await this.project(r.root, r.directory, r.project)
    const authorize = () => this.gate(r, signal, binding)
    authorize()
    let stageId: string
    try {
      await files.receiveResults(
        r.root,
        r.job.output,
        this.options.check,
        async (stage) => {
          stageId = inode(await directoryId(stage))
          authorize()
          await this.save(
            r,
            { pull: 'downloading', error: undefined },
            { stageId, stageName: basename(stage) },
          )
          authorize()
          const result = artifacts.parse(await this.call(r, 'output', { stage, stageId }, signal))
          if (
            result.tree !== r.tree ||
            result.manifest !== r.manifest ||
            result.outputs !== r.job.outputs
          )
            throw Error('输出清单已变化')
          const names = (await readdir(stage, { recursive: true, withFileTypes: true }))
            .filter((e) => !e.isDirectory())
            .map((e) => relative(stage, join(e.parentPath, e.name)))
          if (names.length !== result.outputs) throw Error('输出文件数不符')
          return names
        },
        async (stage) => {
          if (stageId !== inode(await directoryId(stage))) throw Error('暂存目录已变化')
          authorize()
          await this.verifyOwner(r.account, signal)
          await this.save(
            r,
            { pull: 'publishing' },
            { stageId, manifest: r.manifest, tree: r.tree },
          )
          z.literal(true).parse(
            await this.write(
              r,
              'publish',
              { root: await realpath(r.root), rootId: inode(r.directory), stage, stageId },
              signal,
              binding,
            ),
          )
        },
        authorize,
      )
      await this.save(r, { pull: 'fetched' }, { stageName: undefined, stageId: undefined })
    } catch (e) {
      if (!this.frozen) {
        if (r.job.pull === 'publishing') {
          if (!signal.aborted && this.account === r.account) {
            try {
              await this.recoverPull(r)
              if ((r.job as Job).pull === 'fetched') return
            } catch {
              /* Keep the durable publishing receipt for retry. */
            }
          }
        } else
          await this.save(
            r,
            { pull: 'failed', error: detail(e, this.owner) },
            { stageName: undefined, stageId: undefined },
          )
      }
      throw e
    }
  }
  private async cleanup(r: Row, signal: AbortSignal, binding: Binding) {
    await this.save(r, { cleanup: 'deleting', error: undefined })
    try {
      if (!r.job.kernelDeleted && r.kernelId) {
        z.literal(true).parse(await this.write(r, 'deleteKernel', {}, signal, binding))
        await this.save(r, { kernelDeleted: true, checkpoint: false })
      }
      if (!r.job.datasetDeleted && r.datasetId && temporary(r)) {
        z.literal(true).parse(await this.write(r, 'deleteDataset', {}, signal, binding))
        await this.save(r, { datasetDeleted: true })
      }
      await this.save(r, { cleanup: 'cleaned' })
    } catch (e) {
      if (!this.frozen) await this.save(r, { cleanup: 'partial', error: detail(e, this.owner) })
      throw e
    }
  }
  private cleanLog(value: unknown) {
    const log = kaggleLog.parse(value)
    const bytes = Buffer.from(redact(log.text, this.owner))
    return {
      ...log,
      text: bytes.subarray(-65536).toString(),
      truncated: log.truncated || bytes.length > 65536,
    }
  }
  private follow(r: Row) {
    const id = r.job.id
    if (this.streams.has(id)) return
    const c = new AbortController()
    this.streams.set(id, c)
    const accept = (value: unknown) => {
      if (!c.signal.aborted && r.account === this.account) {
        this.logs.set(id, this.cleanLog(value))
        this.streamErrors.delete(id)
        this.emit()
      }
    }
    this.track(
      (async () => {
        while (!c.signal.aborted && active(r)) {
          try {
            accept(await this.call(r, 'logs', { follow: true }, c.signal, accept))
          } catch (e) {
            if (!c.signal.aborted) {
              this.logs.delete(id)
              this.streamErrors.set(id, detail(e, this.owner))
              this.emit()
            }
          }
          await delay(5000, c.signal).catch(() => {})
        }
        if (this.streams.get(id) === c) this.streams.delete(id)
      })(),
    )
  }
  private stopStream(id: string) {
    this.streams.get(id)?.abort()
    this.streams.delete(id)
    this.logs.delete(id)
    this.streamErrors.delete(id)
  }
  stopLogs() {
    this.stopStreams()
  }
  request(input: KaggleRequest, binding: Binding = {}): Promise<KaggleResponse> {
    // Recheck at delivery too: even a cached log can cross a probe or account switch.
    const generation = input?.action === 'refresh' ? undefined : this.generation
    const denied = (): KaggleResponse => ({
      ok: false,
      code: 'KAGGLE_FAILED',
      error: '账号正在核对或已变化，请刷新后核对任务',
      snapshot: this.snapshot(binding.root, binding.project),
    })
    if ((input?.action === 'snapshot' || input?.action === 'logs') && !this.readable())
      return Promise.resolve(denied())
    const result = this.execute(input, binding)
    const ticket = this.detection
    return this.track(
      result.then((reply): KaggleResponse => {
        if (input?.action === 'refresh' && ticket !== this.detection) return denied()
        // A write receipt belongs to this call. Never expose cached lists or logs during a probe.
        if (reply.id && generation === this.generation) {
          const job = this.scope(binding.root, binding.project).find(
            (r) => r.job.id === reply.id,
          )?.job
          if (job) {
            const { phase, status, pull, cleanup, kernelDeleted, datasetDeleted } = job
            return {
              ...reply,
              receipt: { phase, status, pull, cleanup, kernelDeleted, datasetDeleted },
              snapshot: this.snapshot(binding.root, binding.project),
            }
          }
        }
        if (this.readable(generation) && reply.snapshot.accountKey === this.account) return reply
        return denied()
      }),
    )
  }
  private async execute(raw: KaggleRequest, binding: Binding): Promise<KaggleResponse> {
    const { root, account, project } = binding
    let managingId: string | undefined
    const signal = binding.signal
      ? AbortSignal.any([binding.signal, this.lifetime.signal])
      : this.lifetime.signal
    try {
      signal.throwIfAborted()
      const input = kaggleRequest.parse(raw)
      if (input.action === 'create' && this.quitting) throw Error('Studio 正在退出，未提交任务')
      if (input.action === 'refresh') {
        if (binding.agent) await this.refreshForAgent(root, binding.targetId, project)
        else await this.refresh()
      }
      if (input.action === 'snapshot' || input.action === 'refresh')
        return { ok: true, snapshot: this.snapshot(root, project) }
      if (input.action === 'open-url') {
        if (input.page === 'job') {
          await this.verifyOwner(key(this.checkAccount()), signal)
        }
        const suffix =
          input.page === 'settings'
            ? 'settings/api'
            : input.page === 'events'
              ? 'code'
              : 'code/' +
                this.checkAccount() +
                '/' +
                this.find(input.id ?? '', root, project).job.id
        await this.options.openUrl('https://www.kaggle.com/' + suffix)
        return { ok: true, snapshot: this.snapshot(root, project) }
      }
      if (input.action === 'logs') {
        const r = this.find(input.id, root, project)
        if (input.mode === 'stop') {
          this.stopStream(input.id)
        }
        if (input.mode === 'follow' && active(r)) this.follow(r)
        let log =
          r.log ?? (active(r) && this.streams.has(input.id) ? this.logs.get(input.id) : undefined)
        if (input.mode === 'read' && !log && this.streamErrors.has(input.id))
          throw Error(this.streamErrors.get(input.id))
        if (input.mode === 'snapshot' && !log)
          log = this.cleanLog(await this.call(r, 'logs', {}, signal))
        this.find(input.id, root, project)
        return { ok: true, snapshot: this.snapshot(root, project), log }
      }
      if (!('accountKey' in input)) throw Error('不支持的操作')
      const before = input.accountKey
      if (before !== this.account || (account && before !== account))
        throw Error('账号已变化，请重新核对')
      binding = { ...binding, generation: binding.generation ?? this.generation }
      if (binding.generation !== this.generation) throw Error('账号授权已失效')
      await this.verifyOwner(before, signal)
      signal.throwIfAborted()
      if (input.action === 'create') {
        if (root && root !== input.workspaceId) throw Error('项目越界')
        const id = await this.create(input, binding, signal)
        return { ok: true, id, snapshot: this.snapshot(root, project) }
      }
      if (!('id' in input)) throw Error('不支持的操作')
      const r = this.find(input.id, root, project)
      if (r.job.jobRevision !== input.jobRevision || this.busy.has(input.id))
        throw Error('任务已变化，请刷新后再试')
      const lock = this.lock(r)
      if (input.action === 'cleanup' && lock) throw Error(lock)
      managingId = input.id
      this.busy.add(input.id)
      try {
        if (input.action === 'pull') await this.pull(r, signal, binding)
        else await this.cleanup(r, signal, binding)
      } finally {
        this.busy.delete(input.id)
        this.emit()
      }
      return { ok: true, id: input.id, snapshot: this.snapshot(root, project) }
    } catch (e) {
      const id = e instanceof Error && 'id' in e ? String(e.id) : managingId
      return {
        ok: false,
        code:
          id &&
          this.scope(root, project).find((r) => r.job.id === id)?.job.phase === 'SUBMIT_UNKNOWN'
            ? 'SUBMIT_UNKNOWN'
            : 'KAGGLE_FAILED',
        error: detail(e, this.owner),
        id,
        snapshot: this.snapshot(root, project),
      }
    }
  }
}
