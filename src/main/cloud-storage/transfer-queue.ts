import { transferFolder } from './folder-transfer'
import { cleanStage, stagePath } from './archive'
import { finishUpload, pendingOutcome, type SavedCheck } from './verification'
import { assertAgentTarget } from '../agent-core/tools/space-source-protection'
import { DiskBudget } from './disk-budget'
import { download } from './download'
import { cleanPart, part } from './download-target'
import { busyTransfer, type TransferInput } from '../../shared/cloud-storage'
import { sameContent } from './conflicts'
import type { CredentialService } from '../credentials/credential-service'
import type { FileService } from '../fs/file-service'
import { workspaceDirectoryIdentity } from '../workspace/workspace-output'
import { DriveError } from './errors'
import type { Connection } from './google/connection'
import { project, terminal, type Job, type Worker } from './job'
import { UploadSessions } from './sessions'
import type { StorageStore } from './store'
import { upload } from './upload'

const active = (job: Job) => busyTransfer(project(job))
export class TransferQueue {
  readonly budget = new DiskBudget()
  private records = new Map<string, Job>()
  private workers = new Map<string, { abort: AbortController; done: Promise<void> }>()
  private timer?: ReturnType<typeof setTimeout>
  private sessions: UploadSessions
  private closed = false
  private ready = false
  private failed = false
  get unavailable() {
    return this.failed
  }
  private starting: Promise<void>
  private generation: number
  constructor(
    private db: StorageStore,
    private auth: Connection,
    credentials: CredentialService,
    private changed: (contentChanged?: boolean) => void,
    private files?: FileService,
    private saved?: SavedCheck,
  ) {
    this.sessions = new UploadSessions(credentials)
    this.generation = auth.revision
    for (const job of db.jobs()) this.records.set(job.taskId, job)
    this.starting = this.recover().catch(() => {
      this.failed = true
      this.changed()
    })
  }
  private async recover() {
    const live = new Set<string>()
    for (const j of this.records.values()) {
      if (j.stageId && terminal(j)) {
        await this.cleanup(j)
        continue
      }
      if (j.state === 'trash_pending') {
        await this.cleanup(this.update(j, await pendingOutcome(j)))
        continue
      }
      const ref =
        !terminal(j) &&
        j.account === this.db.profile().accountKey &&
        this.auth.status().authorized &&
        j.credentialRef &&
        this.sessions.read(j)
          ? j.credentialRef
          : undefined
      if (ref) live.add(ref)
      if (j.state === 'cancelled' && j.direction === 'download' && j.partId) {
        try {
          await cleanPart(j)
          this.update(j, { partId: undefined, residue: undefined })
        } catch {
          this.update(j, { residue: part(j), message: '取消后有临时文件残留' })
        }
        continue
      }
      const restart = ['preparing', 'running', 'verifying'].includes(j.state)
      if (restart || ref !== j.credentialRef)
        this.update(j, {
          credentialRef: ref,
          ...(restart ? { state: 'queued', reason: 'interrupted', attempt: j.attempt + 1 } : {}),
        })
    }
    await this.sessions.reconcile(live)
    this.ready = true
    this.schedule()
  }
  private update(j: Job, patch: Partial<Job>) {
    if (this.records.get(j.taskId) !== j) throw new DriveError('stale')
    const next = { ...j, ...patch, updated: Math.max(j.updated + 1, Date.now()) }
    this.db.write(next, j.attempt, j.direction === 'upload' ? next.offset - j.offset : 0)
    this.records.set(j.taskId, next)
    if (next.verified && !j.verified && next.direction === 'upload' && next.committed) {
      // A successful manual probe clears the account-wide hold. Other jobs
      // still need their own explicit resume, including after a restart.
      for (const row of this.accountJobs()) {
        if (row.state === 'quota_paused')
          this.update(row, {
            state: 'paused',
            reason: 'quota_recovered',
            retryAt: undefined,
            message: '已有上传通过，请手动续传此任务',
          })
      }
    }
    if (next.verified && !j.verified && next.fileId && next.version) {
      for (const row of this.accountJobs()) {
        if (row.taskId === next.taskId || !row.verified) continue
        if (row.fileId === next.fileId && row.version !== next.version)
          this.update(row, { verified: false, message: '云端版本已更新' })
        else if (row.localPath === next.localPath && row.stamp !== next.stamp)
          this.update(row, { verified: false, message: '本机版本已更新' })
      }
    }
    // A committed upload can still end paused, cancelled or awaiting verification.
    // Only invalidate listings at a state boundary, never for each chunk.
    this.changed(
      next.direction === 'upload' &&
        ((active(j) &&
          !active(next) &&
          (next.committed || !!next.folderMode || !!next.committing)) ||
          (!j.committed && next.committed && !active(next))),
    )
    return next
  }
  private accountJobs() {
    const account = this.db.profile().accountKey
    return [...this.records.values()].filter((j) => j.account === account)
  }
  private trashing = new Set<string>()
  async withTrashLock<T>(id: string, operation: () => Promise<T>) {
    if (
      this.trashing.has(id) ||
      this.accountJobs().some(
        (j) =>
          active(j) &&
          (j.fileId === id || (j.folderMode === 'tree' && this.db.contains(j.taskId, id))),
      )
    )
      throw new DriveError('busy')
    this.trashing.add(id)
    try {
      return await operation()
    } finally {
      this.trashing.delete(id)
    }
  }
  observe(files: import('../../shared/cloud-storage').CloudFile[]) {
    if (!files.length) return
    const byId = new Map(files.map((f) => [f.id, f]))
    for (const job of this.accountJobs()) {
      if (!job.verified) continue
      if (job.folderMode === 'tree' && this.db.changedChild(job.taskId, byId)) {
        this.update(job, { verified: false, message: '目录内文件已变更或回收' })
        continue
      }
      const latest = job.fileId && byId.get(job.fileId)
      if (latest && (latest.trashed || latest.version !== job.version))
        this.update(job, { verified: false, message: '云端版本已更新' })
    }
  }
  summary() {
    const jobs = this.accountJobs()
    return {
      activeCount: jobs.filter(active).length,
      pausedCount: jobs.filter((j) => !active(j) && !terminal(j)).length,
      quotaPaused: jobs.some((j) => j.state === 'quota_paused'),
      uploaded24h: this.db.traffic(this.db.profile().accountKey ?? ''),
    }
  }
  list(id?: string, before?: number) {
    if (id) return [project(this.lookup(id))]
    return this.accountJobs()
      .filter((j) => !before || j.updated < before)
      .sort((a, b) => b.updated - a.updated)
      .slice(0, 100)
      .map(project)
  }
  lookup(id: string) {
    const j = this.records.get(id)
    if (!j || j.account !== this.db.profile().accountKey) throw new DriveError('unknown_task')
    return j
  }
  replay(requestId: string, fingerprint: string) {
    const j = [...this.records.values()].find((j) => j.requestId === requestId)
    if (j && j.fingerprint !== fingerprint) throw new DriveError('stale')
    return j
  }
  async admit(j: Job, check: () => void) {
    await this.budget.reserve(j.taskId, j.ancestor!, j.volume!, BigInt(j.size), check)
    try {
      check()
      const result = this.enqueue(j)
      if (result !== j) this.budget.release(j.taskId)
      return result
    } catch (e) {
      this.budget.release(j.taskId)
      throw e
    }
  }
  enqueue(j: Job) {
    if (j.fileId && this.trashing.has(j.fileId)) throw new DriveError('busy')
    if (!this.ready || this.closed) throw new DriveError('unavailable')
    const existing = this.replay(j.requestId, j.fingerprint)
    if (existing) return existing
    if (j.direction === 'upload' && j.state === 'queued') {
      const paused = this.accountJobs().find((row) => row.state === 'quota_paused')
      if (paused)
        j = {
          ...j,
          state: 'quota_paused',
          reason: 'quota',
          message: new DriveError('quota').message,
          retryAt: paused.retryAt,
        }
    }
    this.db.write(j)
    this.records.set(j.taskId, j)
    this.changed()
    this.schedule()
    return j
  }
  private interrupt(j: Job, state: 'paused' | 'cancelled' | 'queued', reason: string) {
    if (j.state === 'trash_pending') return j
    const next = this.update(j, {
      state,
      reason,
      attempt: j.attempt + 1,
      retryAt: undefined,
      message: j.committed
        ? j.direction === 'upload'
          ? '云端已写入，本地保留'
          : '本机已发布'
        : j.committing
          ? '提交结果待核实，本地保留'
          : undefined,
    })
    this.budget.release(j.taskId)
    this.workers.get(j.taskId)?.abort.abort()
    return next
  }
  connectionChanged() {
    if (this.generation === this.auth.revision || this.closed) return
    this.generation = this.auth.revision
    for (const j of this.records.values())
      if (active(j)) this.interrupt(j, 'paused', 'connection_changed')
  }
  disable() {
    for (const j of this.records.values())
      if (j.origin === 'agent' && active(j)) this.interrupt(j, 'paused', 'disabled')
  }
  async disconnect() {
    await this.starting
    await Promise.allSettled([...this.workers.values()].map((w) => w.done))
    for (const j of this.records.values())
      if (j.credentialRef) this.update(j, { credentialRef: undefined })
    await this.sessions.reconcile(new Set())
  }
  async control(
    j: Job,
    operation: Extract<TransferInput, { action: 'control' }>['operation'],
    check: () => void = () => {},
    signal?: AbortSignal,
  ) {
    const latest = this.lookup(j.taskId)
    if (terminal(latest) || latest.attempt !== j.attempt || this.closed)
      throw new DriveError('stale')
    if (
      latest.state === 'trash_pending' ||
      latest.reason === 'trash_uncertain' ||
      (latest.fileId && this.trashing.has(latest.fileId))
    )
      throw new DriveError('busy')
    j = latest
    if (operation === 'cancel') {
      const next = this.interrupt(j, 'cancelled', 'user')
      await this.workers.get(j.taskId)?.done
      if (next.direction === 'download') {
        try {
          await cleanPart(next)
          this.update(next, { partId: undefined, residue: undefined })
        } catch {
          return this.update(next, {
            residue: part(next),
            message: '临时文件归属已变化或清理失败，请核对残留路径',
          })
        }
      }
      await this.clearSession(next.taskId)
      await this.cleanup(this.lookup(next.taskId))
      if (next.direction === 'upload' && next.committing && !next.committed && next.fileId) {
        const file = await this.auth.use((p) => p.stat(next.fileId!)).catch(() => undefined)
        const row = this.lookup(next.taskId)
        if (file && sameContent(file, next))
          this.update(row, { committed: true, message: '云端已写入，本地保留' })
      }
      return this.lookup(next.taskId)
    }
    if (operation === 'pause') {
      if (!active(j)) throw new DriveError('stale')
      return this.interrupt(j, 'paused', 'user')
    }
    if (active(j) || !this.ready) throw new DriveError('busy')
    if (j.state === 'needs_verification' && !j.committed && j.folderMode !== 'tree') {
      if (!j.fileId || j.direction !== 'upload') throw new DriveError('uncertain')
      const file = await this.auth.use((p) => p.stat(j.fileId!), signal)
      check()
      if (!sameContent(file, j)) throw new DriveError('uncertain')
      j = this.update(j, { committed: true })
    }
    const resume = (row: Job) =>
      this.update(row, {
        state: 'queued',
        attempt: row.attempt + 1,
        retries: 0,
        reason: undefined,
        message: undefined,
        retryAt: undefined,
      })
    const next = resume(j)
    // A new authorization only covers this task. Other queued transfers remain paused.
    this.schedule()
    return next
  }
  private schedule() {
    if (this.closed || !this.ready) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.pump(), 0)
  }
  private pump() {
    if (this.closed) return
    let wait = Infinity
    for (const j of this.records.values()) {
      if (j.state !== 'queued' && j.state !== 'retry_wait') continue
      if (j.retryAt && j.retryAt > Date.now()) {
        wait = Math.min(wait, j.retryAt - Date.now())
        continue
      }
      if ([...this.workers.keys()].some((id) => this.records.get(id)?.direction === j.direction))
        continue
      const abort = new AbortController()
      const done = Promise.resolve()
        .then(() => this.run(j, abort.signal))
        .catch(() => {
          this.failed = true
          this.ready = false
          this.changed()
        })
        .finally(() => {
          this.workers.delete(j.taskId)
          this.schedule()
        })
      this.workers.set(j.taskId, { abort, done })
    }
    if (Number.isFinite(wait)) this.timer = setTimeout(() => this.pump(), wait)
  }
  private async cleanup(j: Job) {
    if (!j.stageId) return
    try {
      await cleanStage(this.db.directory, j)
    } catch {
      this.update(j, {
        residue: stagePath(this.db.directory, j),
        message: '暂存包清理失败，请核对文件归属',
      })
      return
    }
    this.update(j, { stageId: undefined, stageStamp: undefined, residue: undefined })
  }
  private async clearSession(id: string) {
    const ref = this.records.get(id)?.credentialRef
    if (!ref) return
    await this.sessions.remove(ref)
    const latest = this.records.get(id)!
    if (latest.credentialRef === ref) this.update(latest, { credentialRef: undefined })
  }
  private async run(initial: Job, signal: AbortSignal) {
    if (signal.aborted || this.records.get(initial.taskId) !== initial) return
    const job = this.update(initial, {
      state: 'preparing',
      space: undefined,
      residue: undefined,
      reason: undefined,
      message: undefined,
      attempt: initial.attempt + 1,
      retryAt: undefined,
    })
    const current = () => {
      const j = this.records.get(job.taskId)!
      if (signal.aborted || j.attempt !== job.attempt || terminal(j))
        throw new DriveError('cancelled')
      return j
    }
    const check = () => {
      current()
      this.auth.check(this.generation)
      if (this.db.profile().accountKey !== job.account) throw new DriveError('stale')
      if (
        workspaceDirectoryIdentity(job.root, { allowAlias: true }) !== job.directory ||
        workspaceDirectoryIdentity(job.execution, { allowAlias: true }) !== job.checkout
      )
        throw new DriveError('workspace')
    }
    const worker: Worker = {
      current,
      save: (patch) => this.update(current(), patch),
      signal,
      use: (operation) => {
        check()
        return this.auth.use((p) => {
          check()
          return operation(p)
        }, signal)
      },
    }
    try {
      check()
      await this.files?.assertMachineBrowsable?.(job.localPath)
      if (job.direction === 'download' && job.origin === 'agent')
        await assertAgentTarget(job.localPath)
      if (job.direction === 'download') await download(worker, this.budget)
      else if (job.folderMode) {
        if (!this.files) throw new DriveError('unavailable')
        await transferFolder(
          worker,
          this.db,
          this.sessions,
          this.budget,
          this.files,
          this.saved,
          check,
        )
      } else {
        await upload(worker, this.sessions)
        await finishUpload(worker, this.files, this.saved, check)
      }
    } catch (error) {
      if (signal.aborted) return
      const code = (error as NodeJS.ErrnoException)?.code
      const e =
        error instanceof DriveError
          ? error
          : new DriveError(
              code === 'ENOSPC' ? 'no_space' : code === 'EEXIST' ? 'conflict' : 'unavailable',
            )
      const j = current()
      const patch = {
        reason: e.code,
        message:
          e.message +
          (e.item ? ' · ' + e.item : '') +
          (job.folderMode === 'archive' && e.code === 'no_space' ? '，可改用保持原目录' : ''),
        verified: false,
        candidates: e.candidates,
        space: e.space,
        residue: j.partId ? part(j) : undefined,
      }
      if (job.direction === 'upload' && e.code === 'quota') {
        for (const row of this.accountJobs())
          if (row.direction === 'upload' && active(row))
            this.update(row, {
              ...(row === j ? patch : { reason: e.code, message: e.message }),
              state: 'quota_paused',
              retryAt: e.delay ? Date.now() + e.delay : undefined,
              ...(row === j ? { committing: false } : {}),
            })
      } else if ((e.code === 'rate' || e.code === 'session_expired') && j.retries < 4) {
        this.update(j, {
          ...patch,
          state: 'retry_wait',
          committing: e.code === 'session_expired' ? false : j.committing,
          retries: j.retries + 1,
          retryAt:
            Date.now() + (e.delay ?? Math.ceil((1000 + Math.random() * 500) * 2 ** j.retries)),
        })
      } else {
        const state =
          j.committed || e.code === 'uncertain' || e.code === 'no_digest'
            ? 'needs_verification'
            : [
                  'credential_capacity',
                  'credential_conflict',
                  'offline',
                  'rate',
                  'no_space',
                  'capacity_unknown',
                ].includes(e.code)
              ? 'paused'
              : 'blocked'
        this.update(j, { ...patch, state })
      }
      if (['session_expired', 'forbidden', 'invalid_response'].includes(e.code))
        await this.clearSession(j.taskId)
    } finally {
      this.budget.release(job.taskId)
      const j = this.records.get(job.taskId)!
      if (
        terminal(j) ||
        j.committed ||
        j.state === 'needs_verification' ||
        j.reason === 'source_changed' ||
        j.reason === 'archive_invalid' ||
        j.reason === 'conflict'
      )
        await this.clearSession(j.taskId)
      if ((terminal(j) && j.state !== 'cancelled') || j.reason === 'trash_uncertain')
        await this.cleanup(this.records.get(j.taskId)!)
    }
  }
  async stop() {
    this.closed = true
    clearTimeout(this.timer)
    for (const j of this.records.values())
      if (this.workers.has(j.taskId) && active(j)) this.interrupt(j, 'queued', 'interrupted')
    await Promise.allSettled([this.starting, ...[...this.workers.values()].map((w) => w.done)])
  }
}
