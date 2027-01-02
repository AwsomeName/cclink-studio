import { randomUUID, createHash } from 'node:crypto'
import {
  open,
  type FileHandle,
  lstat,
  mkdir,
  readFile,
  rename,
  writeFile,
  rm,
} from 'node:fs/promises'
import { posix as path } from 'node:path'
import { z } from 'zod'
import {
  fileEntry,
  transferName,
  transferPath,
  transferHost,
  jobState,
  type HostJob,
  type FileEntry,
  type TransferRequest,
  type TransferReply,
  type ConflictPolicy,
} from '../../shared/ipc/host-transfer'
import { TransferChannel as Peer, TransferError, type Launch } from './transfer-channel'

const itemSchema = fileEntry.extend({
  parent: z.number().int().min(-1),
  target: transferName.optional(),
  skip: z.boolean().optional(),
  directory: z
    .object({
      key: fileEntry.shape.key,
      mtime: fileEntry.shape.mtime,
      mode: fileEntry.shape.mode,
      merged: z.boolean(),
    })
    .optional(),
})
const endpoint = z.object({ path: transferPath, host: transferHost, identity: z.string() })
const savedJob = z.object({
  id: z.uuid(),
  from: endpoint,
  to: endpoint,
  side: z.enum(['left', 'right']),
  names: z.array(transferName).min(1).max(256),
  started: z.number(),
  ended: z.number().optional(),
  state: jobState,
  message: z.string().optional(),
  total: z.number(),
  offset: z.number(),
  items: z.array(itemSchema).max(20000),
  index: z.number().int().nonnegative(),
  completed: z.number(),
  skips: z.number(),
  special: z
    .object({ count: z.number().int().positive(), samples: z.array(z.string()).max(4) })
    .optional(),
  part: z
    .object({ nonce: z.uuid(), key: z.string().optional(), token: z.uuid().optional() })
    .optional(),
  replace: z.string().optional(),
  observed: z.string().optional(),
  root: z.string().optional(),
  all: z.enum(['skip', 'keep', 'overwrite']).optional(),
})
const records = z.object({
  version: z.literal(1),
  epoch: z.uuid().optional(),
  jobs: z.array(savedJob).max(100),
})
const progress = savedJob
  .pick({
    id: true,
    index: true,
    completed: true,
    skips: true,
    offset: true,
    part: true,
    replace: true,
  })
  .extend({
    epoch: z.uuid(),
    at: z.number().int().nonnegative(),
    item: itemSchema,
  })
type Item = z.infer<typeof itemSchema>
type Job = z.infer<typeof savedJob> & {
  speed?: number
  conflict?: HostJob['conflict']
  decision?: ConflictPolicy
}
const finished = (j: Job) => ['cancelled', 'skipped', 'done', 'partial'].includes(j.state)
const failure = (e: unknown) => (e instanceof TransferError ? e : new TransferError('io'))
function filePath(j: Job, index: number, target = false) {
  const names: string[] = []
  while (index >= 0) {
    const item = j.items[index]
    if (!item || item.parent >= index) throw new TransferError('state')
    names.push(target ? (item.target ?? item.name) : item.name)
    index = item.parent
  }
  const result = path.join(target ? j.to.path : j.from.path, ...names.reverse())
  if (!transferPath.safeParse(result).success) throw new TransferError('io', '文件路径过长')
  return result
}
function partPath(j: Job) {
  return path.join(
    path.dirname(filePath(j, j.index, true)),
    '.cclink-xfer-' + j.part!.nonce + '.part',
  )
}
function view(j: Job): HostJob {
  const first = j.items.find((i) => i.parent === -1 && !i.skip)
  return {
    id: j.id,
    state: j.state,
    name: j.names[0] + (j.names.length > 1 ? ' 等 ' + j.names.length + ' 项' : ''),
    from: j.from.host,
    to: j.to.host,
    side: j.side,
    destination: path.join(j.to.path, first?.target ?? first?.name ?? j.names[0]),
    offset: j.offset,
    total: j.total,
    speed: j.speed ?? 0,
    message: j.message,
    conflict: j.conflict,
  }
}
function complete(j: Job) {
  const messages: string[] = []
  if (j.skips) messages.push('已跳过 ' + j.skips + ' 项同名内容')
  if (j.special)
    messages.push(
      '已跳过 ' +
        j.special.count +
        ' 个链接或特殊文件（' +
        j.special.samples.join('、') +
        (j.special.count > j.special.samples.length ? ' 等' : '') +
        '）',
    )
  j.message = messages.join(' · ') || undefined
  j.state = j.skips === j.items.length ? 'skipped' : j.special || j.skips ? 'partial' : 'done'
  j.ended = Date.now()
}
function version(f: FileEntry) {
  return [f.key, f.size, f.mtime, f.ctime].join(':')
}
function numbered(name: string, directory: boolean, n: number) {
  const suffix = ' (' + n + ')'
  let ext = directory ? '' : path.extname(name)
  if (Buffer.byteLength(ext + suffix) >= 255) ext = ''
  const stem = Array.from(name.slice(0, name.length - ext.length))
  while (Buffer.byteLength(stem.join('') + suffix + ext) > 255) stem.pop()
  return stem.join('') + suffix + ext
}
function checkSource(current: FileEntry | null, item: Item) {
  if (
    !current ||
    current.kind !== item.kind ||
    current.key !== item.key ||
    current.mtime !== item.mtime ||
    (item.ctime !== undefined && current.ctime !== item.ctime) ||
    current.size !== item.size
  )
    throw new TransferError('changed')
}
async function inventory(j: Job, source: Peer, ancestors: string[]) {
  const items: Item[] = []
  let total = 0
  const special = { count: 0, samples: [] as string[] }
  async function visit(file: FileEntry, parent: number, p: string) {
    if (items.length + special.count >= 20000) throw new TransferError('limit')
    if (file.kind === 'other') {
      if (parent < 0) throw new TransferError('link')
      special.count++
      if (special.samples.length < 4) special.samples.push(path.relative(j.from.path, p))
      return
    }
    const index = items.push({ ...file, parent }) - 1
    if (file.kind === 'dir') {
      if (ancestors.includes(file.key)) throw new TransferError('self')
      for (const child of await source.children(p))
        await visit(child, index, path.join(p, child.name))
    } else total += file.size
  }
  const root = await source.space(j.from.path)
  if (root.ancestors[0] === ancestors[0]) throw new TransferError('self')
  for (const name of j.names) {
    const p = path.join(j.from.path, name)
    const f = await source.stat(p)
    if (!f) throw new TransferError('missing')
    await visit({ ...f, name }, -1, p)
  }
  j.special = special.count ? special : undefined
  j.items = items
  j.total = total
}

export class HostFileTransferService {
  private jobs: Job[] = []
  private running?: { job: Job; abort: AbortController; work: Promise<void> }
  private pending = Promise.resolve()
  private epoch: string = randomUUID()
  private journal?: FileHandle
  private warning?: string
  private changing = new Set<Job>()
  private actions = new Set<Promise<TransferReply>>()
  private browsing = new Set<AbortController>()
  private recovering = new Map<Job, Promise<void>>()
  private stopped = false
  private unavailable = false
  private get file() {
    return path.join(this.directory, 'transfers.json')
  }
  constructor(
    private directory: string,
    private launch: Launch,
    private preventSleep: () => () => void = () => () => {},
  ) {}
  private get log() {
    return this.file + '.' + this.epoch + '.log'
  }
  private async restore() {
    const snapshot = records.parse(JSON.parse(await readFile(this.file, 'utf8')))
    const jobs = snapshot.jobs
    if (new Set(jobs.map((j) => j.id)).size !== jobs.length) throw new TransferError('state')
    if (snapshot.epoch) {
      this.epoch = snapshot.epoch
      this.journal = await open(this.log, 'r').catch((e) => {
        if (e.code === 'ENOENT') return undefined
        throw e
      })
      if (!this.journal) return jobs
      const data = await this.journal.readFile('utf8')
      // Only complete lines are acknowledged checkpoints. A crash may tear the tail.
      for (const line of data.split('\n').slice(0, -1)) {
        const row = progress.parse(JSON.parse(line))
        if (row.epoch !== snapshot.epoch) throw new TransferError('state')
        const j = jobs.find((job) => job.id === row.id)
        if (
          !j ||
          finished(j) ||
          row.index < j.index ||
          row.index > j.index + 1 ||
          !j.items[row.at] ||
          j.items[row.at].key !== row.item.key ||
          j.items[row.at].parent !== row.item.parent ||
          j.items[row.at].name !== row.item.name
        )
          throw new TransferError('state')
        j.items[row.at] = row.item
        j.index = row.index
        j.completed = row.completed
        j.offset = row.offset
        j.skips = row.skips
        j.part = row.part
        j.replace = row.replace
        j.observed = undefined
      }
    }
    return jobs
  }
  async load() {
    try {
      this.jobs = await this.restore()
      for (const j of this.jobs) {
        if (
          j.index > j.items.length ||
          j.items.some((item, i) => item.parent >= i) ||
          (j.part && (finished(j) || j.items[j.index]?.kind !== 'file')) ||
          j.offset < 0 ||
          j.completed < 0 ||
          j.offset > j.total ||
          j.completed > j.total ||
          (!finished(j) &&
            j.items.some(
              (item, i) =>
                (item.parent >= 0 && j.items[item.parent]?.kind !== 'dir') ||
                (i < j.index &&
                  item.kind === 'dir' &&
                  !item.skip &&
                  !item.directory &&
                  j.index < j.items.length),
            ))
        )
          throw new TransferError('state')
        if (j.state === 'conflict') j.all = undefined
        if (j.state === 'cancelling') j.state = 'cleanup'
        if (!finished(j) && j.state !== 'changed' && j.state !== 'cleanup') {
          if (j.state === 'running' || j.state === 'checking' || j.state === 'verifying')
            j.message = '上次退出时传输尚未完成'
          j.state = 'interrupted'
        }
      }
      // A crash can leave an exclusive reservation behind. Do not block Studio
      // startup on an offline SSH endpoint, or race a user-initiated retry.
      for (const j of this.jobs) {
        if (!j.part?.token) continue
        const recovery = this.recoverReservation(j)
          .then(() => this.save())
          .catch(() => {
            j.message = messagesSave
          })
          .finally(() => this.recovering.delete(j))
        this.recovering.set(j, recovery)
      }
    } catch (e) {
      this.jobs = []
      await this.journal?.close().catch(() => {})
      this.journal = undefined
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
      if (!(e instanceof SyntaxError || e instanceof z.ZodError || e instanceof TransferError)) {
        this.unavailable = true
        return
      }
      // Never execute cleanup from a damaged record or overwrite its evidence.
      const suffix = '.corrupt-' + randomUUID()
      try {
        await rename(this.file, this.file + suffix)
        // A matching journal remains next to the archived snapshot.
        this.epoch = randomUUID()
        this.warning = '互传记录损坏，已保留原记录。旧任务未恢复，请检查目标目录中的临时文件'
      } catch {
        this.unavailable = true
      }
    }
  }
  // Serialize transitions with snapshot rotation. During a batch only its cursor
  // and the one modified entry change, regardless of the size of the inventory.
  private save(job?: Job, at = job?.index) {
    const write = async () => {
      if (job && at !== undefined) {
        const { id, index, completed, skips, offset, part, replace } = job
        const line = JSON.stringify({
          epoch: this.epoch,
          id,
          index,
          completed,
          skips,
          offset,
          part,
          replace,
          at,
          item: job.items[at],
        })
        // As before, await every write before the next operation. Sync the
        // reservation token to disk before exposing a public placeholder.
        this.journal ??= await open(this.log, 'ax', 0o600)
        await this.journal.writeFile(line + '\n')
        if (part?.token) await this.journal.sync()
        return
      }
      const previous = this.log
      const epoch = randomUUID()
      const tmp = this.file + '.' + epoch
      await mkdir(this.directory, { recursive: true, mode: 0o700 })
      try {
        await writeFile(tmp, JSON.stringify({ version: 1, epoch, jobs: this.jobs }), {
          flag: 'wx',
          mode: 0o600,
          flush: true,
        })
        await rename(tmp, this.file)
        this.epoch = epoch
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST')
          await rm(tmp, { force: true }).catch(() => {})
        throw e
      }
      const journal = this.journal
      this.journal = undefined
      if (journal) {
        // A snapshot is already durable. Stale logs are harmless, and a
        // different file at the old path must never be removed.
        try {
          const [file, entry] = await Promise.all([journal.stat(), lstat(previous)])
          if (file.dev === entry.dev && file.ino === entry.ino) await rm(previous)
        } catch {
          // Keep the old generation if ownership cannot be established.
        } finally {
          await journal.close()
        }
      }
    }
    this.pending = this.pending.then(write, write).catch(() => {
      throw new TransferError('state')
    })
    return this.pending
  }
  private endpoint(loc: { host: string; path: string }) {
    try {
      const spec = loc.host === 'local' ? 'local' : JSON.stringify(this.launch(loc.host))
      return { ...loc, identity: createHash('sha256').update(spec).digest('hex') }
    } catch {
      throw new TransferError('host')
    }
  }
  private open(loc: Job['from'], signal: AbortSignal) {
    if (this.endpoint(loc).identity !== loc.identity) throw new TransferError('host')
    return new Peer(loc.host, this.launch, signal)
  }
  handle(q: TransferRequest) {
    const action = this.dispatch(q)
    this.actions.add(action)
    return action.finally(() => this.actions.delete(action))
  }
  private async dispatch(q: TransferRequest): Promise<TransferReply> {
    let changing: Job | undefined
    try {
      if (this.stopped) throw new TransferError('state')
      if (q.action === 'list' || q.action === 'mkdir') {
        if (this.browsing.size >= 8) throw new TransferError('busy')
        const abort = new AbortController()
        this.browsing.add(abort)
        try {
          const peer = new Peer(q.host, this.launch, abort.signal)
          if (q.action === 'mkdir') await peer.mkdir(path.join(q.path, q.name))
          return { ok: true, jobs: [], folder: await peer.list(q.path) }
        } finally {
          abort.abort()
          this.browsing.delete(abort)
        }
      }
      if (this.unavailable) throw new TransferError('state')
      if (q.action === 'copy') {
        while (this.jobs.length >= 100) {
          const old = this.jobs.findIndex(finished)
          if (old === -1) throw new TransferError('busy', '传输列表已满，请先处理未完成的任务')
          this.jobs.splice(old, 1)
        }
        const job: Job = {
          id: randomUUID(),
          started: Date.now(),
          from: this.endpoint(q.from),
          to: this.endpoint(q.to),
          names: q.names,
          side: q.targetSide,
          state: 'queued',
          items: [],
          index: 0,
          total: 0,
          offset: 0,
          completed: 0,
          skips: 0,
        }
        this.jobs.push(job)
        changing = job
        this.changing.add(job)
        try {
          await this.save()
        } catch (e) {
          this.jobs = this.jobs.filter((j) => j !== job)
          throw e
        }
      } else if (q.action !== 'status') {
        const j = this.jobs.find((job) => job.id === q.id)
        if (j && this.recovering.has(j)) await this.recovering.get(j)
        if (!j || finished(j) || this.changing.has(j)) throw new TransferError('busy')
        changing = j
        this.changing.add(j)
        // Wait for a previous run's reservation cleanup and final save before
        // accepting a decision or reopening a peer for the same task.
        if (this.running?.job === j && !['checking', 'running', 'verifying'].includes(j.state))
          await this.running.work
        if (this.stopped || finished(j)) throw new TransferError('busy')
        const previous = { state: j.state, conflict: j.conflict, all: j.all }
        if (q.action === 'cancel' || q.action === 'restart') {
          if (q.action === 'restart' && j.state !== 'changed') throw new TransferError('busy')
          j.state = 'cancelling'
          j.conflict = undefined
          if (this.running?.job === j) {
            this.running.abort.abort()
            await this.running.work
            j.conflict = undefined
          }
          // A commit may already have completed before cancellation reached the peer.
          if (j.index === j.items.length && j.index > 0 && !j.items.some((i) => i.directory)) {
            complete(j)
          } else if ((await this.cleanup(j, q.action === 'restart')) && q.action === 'restart') {
            const current = j.items[j.index]
            if (current?.kind === 'dir') {
              // A directory change invalidates its descendants and their indices.
              // Rebuild the batch and ask again before touching already delivered names.
              j.items = []
              j.index = j.total = j.completed = j.skips = 0
              j.all = j.replace = j.observed = j.decision = undefined
            } else if (current) {
              const abort = new AbortController()
              try {
                const src = this.open(j.from, abort.signal)
                const latest = await src.stat(filePath(j, j.index))
                if (!latest || latest.kind !== 'file') throw new TransferError('changed')
                j.total += latest.size - current.size
                Object.assign(current, latest)
              } catch (e) {
                j.state = 'changed'
                j.message = failure(e).message
                await this.save()
                throw e
              } finally {
                abort.abort()
              }
            }
            j.offset = j.completed
            j.state = 'queued'
            j.ended = undefined
            j.message = undefined
          }
        } else if (
          q.action === 'resolve' &&
          j.state === 'conflict' &&
          j.conflict?.id === q.conflict
        ) {
          if (!j.conflict.canOverwrite && q.policy === 'overwrite')
            throw new TransferError('exists')
          j.decision = q.policy
          if (q.all) j.all = q.policy
          j.conflict = undefined
          j.state = 'queued'
        } else if (q.action === 'resume' && (j.state === 'interrupted' || j.state === 'blocked'))
          j.state = 'queued'
        else throw new TransferError('busy')
        if (finished(j)) this.compact(j)
        try {
          await this.save()
        } catch (e) {
          if (q.action === 'resolve' || q.action === 'resume') {
            j.state = previous.state
            j.conflict = previous.conflict
            j.all = previous.all
            j.decision = undefined
          } else {
            if (j.state === 'queued') j.state = 'changed'
            j.message = messagesSave
          }
          throw e
        }
      }
      return { ok: true, jobs: this.jobs.map(view).reverse(), warning: this.warning }
    } catch (e) {
      const error = failure(e)
      return { ok: false, code: error.code, message: error.message }
    } finally {
      if (changing) {
        this.changing.delete(changing)
        this.pump()
      }
    }
  }
  private async releaseReservation(j: Job, dst: Peer) {
    if (!j.part?.token) return
    await dst.unreserve(filePath(j, j.index, true), j.part.token)
    j.part.token = undefined
  }
  private async recoverReservation(j: Job) {
    if (!j.part?.token) return
    const abort = new AbortController()
    this.browsing.add(abort)
    try {
      await this.releaseReservation(j, this.open(j.to, abort.signal))
    } catch {
      j.message = '暂时无法核对目标占位文件，请继续或取消以重试清理 ' + filePath(j, j.index, true)
    } finally {
      abort.abort()
      this.browsing.delete(abort)
    }
  }
  private async finishDirectories(j: Job, dst: Peer, mergedOnly = false) {
    // The inventory is parent-first. Restore inner directories before taking
    // write/search access away on a read-only parent.
    for (let i = j.items.length - 1; i >= 0; i--) {
      const attributes = j.items[i].directory
      if (!attributes || (mergedOnly && !attributes.merged)) continue
      await dst.directory(filePath(j, i, true), attributes)
      j.items[i].directory = undefined
    }
  }
  private async cleanup(j: Job, restarting: boolean): Promise<boolean> {
    if (j.part) {
      const abort = new AbortController()
      try {
        const dest = this.open(j.to, abort.signal)
        await this.releaseReservation(j, dest)
        const p = partPath(j)
        if (j.part.key) await dest.discard(p, j.part.key)
        else if (await dest.stat(p)) throw new TransferError('foreign')
        j.part = undefined
      } catch (e) {
        j.state = 'cleanup'
        j.message =
          failure(e).message +
          '，可能残留在目标端 ' +
          partPath(j) +
          (j.part?.token ? '、' + filePath(j, j.index, true) : '')
        return false
      } finally {
        abort.abort()
      }
    }
    if (
      (!restarting || j.items[j.index]?.kind === 'dir') &&
      j.items.some((i) => i.directory?.merged)
    ) {
      const abort = new AbortController()
      try {
        await this.finishDirectories(j, this.open(j.to, abort.signal), true)
      } catch (e) {
        j.state = 'cleanup'
        j.message = '未能恢复原目录时间，' + failure(e).message
        return false
      } finally {
        abort.abort()
      }
    }
    if (!restarting) {
      j.state = 'cancelled'
      j.message = undefined
      j.ended = Date.now()
    }
    return true
  }
  private compact(j: Job) {
    // History needs only the first delivered location, never the recursive manifest.
    const first = j.items.find((i) => i.parent === -1 && !i.skip)
    j.items = first ? [first] : []
    j.index = j.items.length
  }
  private pump() {
    if (this.running || this.stopped) return
    const j = this.jobs.find((job) => job.state === 'queued' && !this.changing.has(job))
    if (!j) return
    const abort = new AbortController()
    const work = this.run(j, abort.signal)
      .catch((e) => {
        if (j.state === 'cancelling') return
        if (this.stopped) {
          j.state = 'interrupted'
          j.message = '上次退出时传输尚未完成'
          return
        }
        const err = failure(e)
        j.state = ['changed', 'mismatch'].includes(err.code)
          ? 'changed'
          : !j.part && !j.index
            ? 'blocked'
            : 'interrupted'
        j.message = err.message
      })
      .finally(async () => {
        abort.abort()
        if (!this.stopped) await this.recoverReservation(j)
        j.speed = 0
        if (finished(j)) this.compact(j)
        await this.save().catch(() => {
          j.message = messagesSave
        })
        this.running = undefined
        this.pump()
      })
    this.running = { job: j, abort, work }
  }
  private async run(j: Job, signal: AbortSignal) {
    j.state = 'checking'
    j.message = undefined
    const release = this.preventSleep()
    const peers: Peer[] = []
    try {
      const src = this.open(j.from, signal)
      peers.push(src)
      const dst = this.open(j.to, signal)
      peers.push(dst)
      await this.releaseReservation(j, dst)
      const space = await dst.space(j.to.path)
      if (j.root && j.root !== space.ancestors[0]) throw new TransferError('parent')
      j.root = space.ancestors[0]
      if (!j.items.length) await inventory(j, src, space.ancestors)
      else if (j.items.some((item) => item.kind === 'dir' && space.ancestors.includes(item.key)))
        throw new TransferError('self')
      let offset = 0
      if (j.part) {
        const item = j.items[j.index]
        await this.validate(src, j, item)
        const f = await dst.stat(partPath(j))
        if (!f) {
          // Publication may have succeeded just before the connection was lost.
          j.part = undefined
          j.replace = undefined
          if (j.all === 'overwrite') j.all = undefined
        } else if (f.kind !== 'file' || f.key !== j.part.key || f.size > item.size)
          throw new TransferError('foreign')
        else offset = f.size
      }
      j.offset = j.completed + offset
      const missing = j.total - j.offset - space.free
      if (missing > 0)
        throw new TransferError(
          'full',
          '目标空间不足，还差 ' + Math.ceil(missing / 1048576) + ' MB',
        )
      const strategies = new Map<string, 'link' | 'reserve'>()
      if (j.items.some((i) => i.kind === 'file'))
        strategies.set(j.to.path, await dst.strategy(j.to.path))
      await this.save()
      while (j.index < j.items.length) {
        signal.throwIfAborted()
        const item = j.items[j.index]
        const parent = j.items[item.parent]
        if (parent?.skip) item.skip = true
        else {
          const proceed = await this.copyItem(j, item, src, dst, offset, signal, strategies)
          if (!proceed) return
        }
        j.observed = undefined
        j.replace = undefined
        if (item.skip) j.skips++
        if (item.kind === 'file') j.completed += item.size
        j.offset = j.completed
        j.index++
        offset = 0
        await this.save(j, j.index - 1)
      }
      await this.finishDirectories(j, dst)
      complete(j)
    } finally {
      try {
        release()
      } finally {
        await Promise.all(peers.map((p) => p.close()))
      }
    }
  }
  private async validate(src: Peer, j: Job, item: Item) {
    const f = await src.stat(filePath(j, j.index))
    checkSource(f, item)
  }
  private async copyItem(
    j: Job,
    item: Item,
    src: Peer,
    dst: Peer,
    offset: number,
    signal: AbortSignal,
    strategies: Map<string, 'link' | 'reserve'>,
  ) {
    const source = filePath(j, j.index)
    const parent = item.parent < 0 ? j.root : j.items[item.parent].directory?.key
    let to = filePath(j, j.index, true)
    let [old] = await Promise.all([dst.stat(to, parent), this.validate(src, j, item)])
    let replace: string | undefined
    if (old) {
      const canOverwrite = old.kind === item.kind && old.key !== item.key
      const seen = version(old)
      const approved = j.observed ?? j.replace
      const decision =
        approved && approved !== seen
          ? undefined
          : (j.decision ?? (j.replace === seen ? 'overwrite' : j.all))
      j.decision = undefined
      if (!decision || (decision === 'overwrite' && !canOverwrite)) {
        j.observed = seen
        // Directory stat sizes describe the directory entry itself. Descendants
        // form a contiguous range in the depth-first inventory.
        let size = item.size
        if (item.kind === 'dir') {
          size = 0
          for (let i = j.index + 1; i < j.items.length && j.items[i].parent >= j.index; i++) {
            if (j.items[i].kind === 'file') size += j.items[i].size
          }
        }
        j.conflict = { id: randomUUID(), path: to, size, canOverwrite }
        j.state = 'conflict'
        return false
      }
      if (decision === 'skip') {
        if (j.part) {
          await dst.discard(partPath(j), j.part.key!)
          j.part = undefined
        }
        item.skip = true
        return true
      }
      if (decision === 'keep') {
        j.replace = undefined
        let i = 2
        do {
          item.target = numbered(item.name, item.kind === 'dir', i++)
          to = filePath(j, j.index, true)
          old = await dst.stat(to, parent)
        } while (old)
      } else replace = j.replace = seen
    }
    j.observed = undefined
    j.decision = undefined
    if (item.kind === 'dir') {
      if (old) {
        item.directory = { key: old.key, mtime: old.mtime, merged: true }
      } else {
        await dst.mkdir(to, parent)
        const created = await dst.stat(to)
        if (created?.kind !== 'dir') throw new TransferError('foreign')
        item.directory = { key: created.key, mode: item.mode, mtime: item.mtime, merged: false }
      }
      return true
    }
    const dir = path.dirname(to)
    if (!strategies.has(dir)) strategies.set(dir, await dst.strategy(dir))
    const reserve = strategies.get(dir) === 'reserve'
    if (!j.part) {
      // On exFAT the first allocation changes st_ino. Seed with a real byte
      // through the exclusive descriptor, then persist the stable identity.
      const first = reserve && item.size > 0 ? await src.first(source, item.key) : undefined
      j.part = { nonce: randomUUID() }
      await this.save(j)
      signal.throwIfAborted()
      j.part.key = await dst.create(partPath(j), first)
      if (first !== undefined) offset = 1
      await this.save(j)
    }
    signal.throwIfAborted()
    const part = partPath(j)
    const key = j.part.key!
    j.state = 'running'
    let time = Date.now(),
      base = offset
    let checkpoint = time
    await src.relay(
      source,
      item,
      dst,
      part,
      key,
      offset,
      (n) => {
        j.offset = j.completed + n
        const now = Date.now()
        if (now - time >= 250) {
          j.speed = Math.round(((n - base) * 1000) / (now - time))
          base = n
          time = now
          if (now - checkpoint > 5000) {
            checkpoint = now
            void this.save(j).catch(() => {
              j.message = messagesSave
            })
          }
        }
      },
      () => {
        signal.throwIfAborted()
        j.state = 'verifying'
      },
    )
    signal.throwIfAborted()
    await this.validate(src, j, item)
    signal.throwIfAborted()
    // Journal the unguessable marker before the peer can reserve a public name.
    if (reserve && !replace) {
      j.part.token = randomUUID()
      await this.save(j)
      signal.throwIfAborted()
    }
    const committed = await dst.commit(
      part,
      key,
      item.size,
      to,
      replace,
      item,
      j.part.token,
      parent,
    )
    j.part.token = undefined
    if (!committed) {
      signal.throwIfAborted()
      const arrival = await dst.stat(to, parent)
      j.observed = arrival ? version(arrival) : undefined
      j.conflict = {
        id: randomUUID(),
        path: to,
        size: item.size,
        canOverwrite: arrival?.kind === 'file' && arrival.key !== item.key,
      }
      j.state = 'conflict'
      return false
    }
    j.part = undefined
    return true
  }
  async stop() {
    this.stopped = true
    for (const c of this.browsing) c.abort()
    this.running?.abort.abort()
    await Promise.all(this.actions)
    await this.running?.work
    await Promise.all(this.recovering.values())
    await this.pending.catch(() => {})
    await this.journal?.close()
    this.journal = undefined
  }
}
const messagesSave = '任务记录保存失败，请检查本机磁盘'
