import { randomBytes } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  estimateModalGpu,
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
import { cliBridge, redact, Unsubmitted, type ModalBridge } from './bridge'
import { receiveResults, withInputs, type FileGuard } from './files'

const name = z.string().min(1).max(128)
const identity = z.object({ account: name, environment: name, owner: name })
const profiles = z.object({ profiles: z.array(name), profile: name.nullish() })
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
function overlapsOutput(left: string, right: string) {
  const fold = (path: string) => path.normalize('NFC').toLowerCase() + '/'
  const a = fold(left),
    b = fold(right)
  return a.startsWith(b) || b.startsWith(a)
}
const failure = (err: unknown) =>
  err instanceof z.ZodError
    ? 'Modal 参数或云端响应格式错误'
    : redact(err instanceof Error ? err.message : 'Modal 操作失败').slice(0, 500)

async function directoryId(root: string) {
  const info = await stat(root, { bigint: true })
  if (!info.isDirectory()) throw Error('本地项目不可用')
  return [await realpath(root), info.dev, info.ino].join(':')
}

/** The journal holds local bindings only. Never infer release from client exit or a lost response. */
export class ModalComputeService {
  private rows: Row[] = []
  private readonly queue = new ComputeQueue()
  private readonly lifetime = new AbortController()
  private timer?: ReturnType<typeof setInterval>
  private polling = false
  private names: string[] = []
  private current?: string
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
    const data = await readFile(this.file, 'utf8').catch((e) => {
      if (e.code !== 'ENOENT') throw e
      return '[]'
    })
    this.rows = z.array(stored).parse(JSON.parse(data))
    this.timer = setInterval(() => void this.tick(), 15000)
    this.timer.unref()
    void this.tick()
  }
  async stop() {
    clearInterval(this.timer)
    this.lifetime.abort()
    await this.queue.drain()
  }
  profileSnapshot(profile: string) {
    return this.view(profile)
  }
  private scopedRows(profile?: string, root?: string, directory?: string) {
    const owner = profile ? this.accounts.get(profile)?.owner : undefined
    return this.rows.filter(
      (r) =>
        r.root === root &&
        r.directoryId === directory &&
        r.job.profile === profile &&
        r.owner === owner,
    )
  }
  private view(profile?: string, root?: string, directory?: string): ModalSnapshot {
    const account = profile ? this.accounts.get(profile) : undefined
    const diagnostic = this.diagnostics.get(profile ?? '')
    return structuredClone({
      profiles: this.names,
      profile,
      ready: !!account && !diagnostic,
      diagnostic,
      account: account?.account,
      accountRevision: account?.revision,
      environment: account?.environment,
      jobs: this.scopedRows(profile, root, directory).map((r) => r.job),
    })
  }
  private async save() {
    await saveComputeState(this.file, JSON.stringify(this.rows))
    this.changed()
  }
  private async probe(profile: string | undefined, signal: AbortSignal) {
    const list = profiles.parse(await this.bridge({ action: 'profiles' }, signal))
    this.names = list.profiles
    const key = profile ?? list.profile
    if (!key && this.names.length) throw Error('未指定默认配置，请手动选择计费工作区')
    if (!key || !this.names.includes(key))
      throw Error('未找到该 Modal 配置。请在终端运行 modal token new 后刷新')
    const target = identity.parse(await this.bridge({ action: 'probe', profile: key }, signal))
    const previous = this.accounts.get(key)
    this.accounts.set(key, {
      ...target,
      revision:
        previous?.owner === target.owner ? previous.revision : randomBytes(12).toString('hex'),
    })
    this.diagnostics.delete(key)
    this.current = key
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
    )
  }
  private requireOpen(root?: string): asserts root is string {
    if (!root || !this.open(root)) throw Error('请先打开原本地项目')
  }
  private async sameRoot(row: Row) {
    this.requireOpen(row.root)
    await this.assertOrigin?.(row.root)
    if ((await directoryId(row.root)) !== row.directoryId)
      throw Error('原项目目录已变化，未写入结果')
  }
  private async submit(input: ModalRun, root: string, owner: string, signal: AbortSignal) {
    const directory = await directoryId(root)
    if (
      this.rows.some(
        (r) =>
          r.directoryId === directory &&
          (!r.job.released || (r.job.status === 'succeeded' && !r.job.fetched)) &&
          overlapsOutput(r.job.output, input.output),
      )
    ) {
      throw Error('结果目录与已有任务重叠，请先核对原任务状态或取回结果')
    }
    const cost = estimateModalGpu(input.gpu, input.minutes)
    if (input.budgetUsd !== undefined && cost > input.budgetUsd)
      throw Error('GPU 估算超过本次预算，请缩短运行时间')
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
      this.rows.unshift(row)
      try {
        await this.save()
      } catch (e) {
        this.rows.shift()
        throw e
      }
      try {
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
    job.files = await receiveResults(row.root, job.output, this.check, async (stage) => {
      const result = await this.call(row, 'fetch', signal, { stage })
      await this.sameRoot(row)
      signal.throwIfAborted()
      return z.object({ files: z.array(modalPath) }).parse(result).files
    })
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
  async request(raw: ModalRequest, root?: string, abort?: AbortSignal): Promise<ModalResponse> {
    const input = modalRequest.parse(raw)
    let profile = input.profile ?? (input.action === 'snapshot' ? this.current : undefined)
    // Capture before yielding to the workspace guard or an earlier queued probe.
    const prior = profile ? this.accounts.get(profile) : undefined
    let directory: string | undefined
    const view = () => this.view(profile, root, directory)
    if (root && !this.open(root))
      return { ok: false, error: '请先打开原本地项目', snapshot: this.view(profile) }
    if (root) {
      try {
        await this.assertOrigin?.(root)
        directory = await directoryId(root)
      } catch (e) {
        return { ok: false, error: failure(e), snapshot: this.view(profile) }
      }
    }
    if (input.action === 'snapshot') return { ok: true, snapshot: view() }
    const signal = abort ? AbortSignal.any([abort, this.lifetime.signal]) : this.lifetime.signal
    return this.queue.run(async () => {
      try {
        signal.throwIfAborted()
        profile = await this.probe(input.profile, signal)
        const { owner, revision } = this.accounts.get(profile)!
        if (root) {
          this.requireOpen(root)
          await this.assertOrigin?.(root)
          if ((await directoryId(root)) !== directory)
            throw Error('原项目目录已变化，请重新打开项目')
        }
        const scoped = this.scopedRows(profile, root, directory)
        if (input.action === 'refresh') {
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
        } else {
          this.requireOpen(root)
          if (
            (prior && prior.revision !== revision) ||
            (input.action === 'run' &&
              input.accountRevision !== undefined &&
              input.accountRevision !== revision)
          )
            throw Error('Modal 账号已变化，请核对当前工作区后重试')
          if (input.action === 'run') {
            const { accountRevision: _revision, ...run } = input
            await this.submit(run, root, owner, signal)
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
        }
        return { ok: true, snapshot: view() }
      } catch (e) {
        const error = failure(e)
        if (input.action === 'refresh') this.diagnostics.set(profile ?? '', error)
        return { ok: false, error, snapshot: view() }
      }
    })
  }
}
