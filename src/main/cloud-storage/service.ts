import type { TrashInput } from '../../shared/cloud-storage'
import type { SavedCheck } from './verification'
import { inspect } from './upload'
import { resolve, sep } from 'node:path'
import type { FileService, FileAccessContext } from '../fs/file-service'
import type { TransferInput } from '../../shared/cloud-storage'
import { TransferQueue } from './transfer-queue'
import { archiveAvailable } from './archive'
import { prepareTransfer, source, type Plan } from './transfer-plan'
import { project } from './job'
import { statfs } from 'node:fs/promises'
import { browse, colabPath, locate, resolveBinding, type Scan } from './directories'
import type { BindInput } from '../../shared/cloud-storage'
import { createHash, randomUUID } from 'node:crypto'
import type { CloudResult, ConnectionInput, QueryInput } from '../../shared/cloud-storage'
import type { CredentialService } from '../credentials/credential-service'
import { Connection } from './google/connection'
import { DriveError, failure } from './errors'
import { StorageStore } from './store'

export type StorageScope = {
  execution?: string
  root: string
  directory: string
  current: () => boolean
}
export class CloudStorageService {
  readonly connection: Connection
  readonly queue: TransferQueue
  private store: StorageStore
  private pending = new Set<Promise<CloudResult>>()
  private closing?: Promise<void>
  private bindingRevision = 0
  private contentRevision = 0
  private binding = false
  private resettingTransfers = false
  private cursors = new Map<
    string,
    { key: string; revision: number; scan: Scan; expires: number }
  >()
  constructor(
    directory: string,
    credentials: CredentialService,
    private notify: () => void,
    private files?: FileService,
    saved?: SavedCheck,
  ) {
    this.store = new StorageStore(directory)
    this.connection = new Connection(credentials, this.store, () => {
      this.queue?.connectionChanged()
      this.cursors.clear()
      this.notify()
    })
    this.queue = new TransferQueue(
      this.store,
      this.connection,
      credentials,
      (contentChanged) => {
        if (contentChanged) {
          this.contentRevision++
          this.refreshUsage()
        }
        notify()
      },
      files,
      saved,
    )
  }
  private refreshUsage() {
    // Never delay the task receipt or turn a failed capacity read into a failed upload.
    if (this.closing) return
    void this.track('quota', async () => {
      const status = this.connection.status()
      if (status.connected && !status.authorizing)
        await this.connection.manage({
          action: 'verify',
          connectionId: 'default',
          revision: status.revision,
        })
      return { ok: true, status: this.connection.status() }
    })
  }
  get revision() {
    return this.connection.revision
  }
  private track(stage: string, operation: () => Promise<CloudResult>): Promise<CloudResult> {
    if (this.closing) return Promise.resolve(failure(new DriveError('unavailable'), stage))
    const result = operation()
      .catch((e) => failure(e, stage))
      .finally(() => this.pending.delete(result))
    this.pending.add(result)
    return result
  }
  manage(input: ConnectionInput) {
    return this.track(input.action, async () => {
      if (this.resettingTransfers) throw new DriveError('busy')
      await this.connection.manage(input)
      if (input.action === 'disconnect' || input.action === 'authorize') {
        this.resettingTransfers = true
        try {
          await this.queue.disconnect()
        } finally {
          this.resettingTransfers = false
        }
      }
      return { ok: true, status: this.connection.status() }
    })
  }

  connectionStatus() {
    const status = this.connection.status()
    if (this.queue.unavailable) {
      status.state = 'failed'
      status.reason = '传输存储不可用，请检查本地凭证和任务库'
    }
    return status
  }
  private status(scope?: StorageScope) {
    const status = this.connectionStatus()
    if (status.authorized) Object.assign(status, this.queue.summary())
    status.contentRevision = this.contentRevision
    const account = this.store.profile().accountKey
    if (scope && status.authorized && account) {
      if (!scope.current()) throw new DriveError('workspace')
      status.binding = this.store.binding(scope.root, scope.directory, account)
    }
    return status
  }
  query(input: QueryInput, signal?: AbortSignal, scope?: StorageScope, taskIds?: string[]) {
    const revision = this.revision
    const bindingRevision = this.bindingRevision
    return this.track(input.action, async () => {
      if (input.action === 'status') return { ok: true, status: this.status(scope) }
      if (input.action === 'transfers') {
        if (!this.connection.status().authorized) throw new DriveError('not_connected')
        const transfers = taskIds
          ? taskIds.map((id) => project(this.queue.lookup(id)))
          : this.queue.list(input.taskId, input.before)
        await Promise.all(
          transfers
            .filter(
              (t) => t.verified && t.root === scope?.root && t.localPath.startsWith(t.root + sep),
            )
            .map(async (t) => {
              const job = this.queue.lookup(t.taskId)
              const file = await inspect(t.localPath).catch(() => undefined)
              t.localVerified = file?.stamp === job.stamp
            }),
        )
        if (this.revision !== revision) throw new DriveError('stale')
        let entries
        if (input.itemOffset !== undefined) {
          if (
            !input.taskId ||
            transfers.length !== 1 ||
            transfers[0].taskId !== input.taskId ||
            !transfers[0].folderMode
          )
            throw new DriveError('unknown_task')
          entries = this.store.details(this.queue.lookup(input.taskId), input.itemOffset)
        }
        const space =
          scope && !taskIds
            ? await statfs(scope.root, { bigint: true }).catch(() => undefined)
            : undefined
        this.connection.check(revision)
        const status = this.status(scope)
        if (space) status.available = String(space.bavail * space.bsize)
        return { ok: true, status, transfers, entries }
      }
      if (input.action === 'colabPath') {
        const path = await this.connection.use((provider) => {
          const folder = input.folderId ?? this.status(scope).binding
          if (!folder) throw new DriveError('unbound')
          return colabPath(provider, folder)
        }, signal)
        this.connection.check(revision)
        return { ok: true, status: this.status(scope), colabPath: path }
      }
      const key = JSON.stringify([scope?.root, scope?.directory, { ...input, cursor: undefined }])
      const cursor = input.cursor ? this.cursors.get(input.cursor) : undefined
      if (
        input.cursor &&
        (!cursor ||
          cursor.key !== key ||
          cursor.revision !== revision ||
          cursor.expires < Date.now())
      )
        throw new DriveError('cursor')
      const { trail, page } = await this.connection.use(async (provider) => {
        const trail = await locate(
          provider,
          this.store.profile(),
          this.status(scope).binding,
          input,
        )
        const page = await browse(provider, input, trail.at(-1)!.id, cursor?.scan)
        return { trail, page }
      }, signal)
      const space = scope
        ? await statfs(scope.root, { bigint: true }).catch(() => undefined)
        : undefined
      this.connection.check(revision)
      if (bindingRevision !== this.bindingRevision) throw new DriveError('stale')
      const status = this.status(scope)
      this.queue.observe(page.files)
      if (space) status.available = String(space.bavail * space.bsize)
      if (input.cursor) this.cursors.delete(input.cursor)
      let next: string | undefined
      if (page.next) {
        next = randomUUID()
        if (this.cursors.size >= 16) this.cursors.delete(this.cursors.keys().next().value!)
        this.cursors.set(next, { revision, key, scan: page.next, expires: Date.now() + 300000 })
      }
      return {
        ok: true,
        status,
        files: page.files,
        trail,
        cursor: next,
        incomplete: page.incomplete,
      }
    })
  }
  trash(input: TrashInput, revision: number, scope: StorageScope, signal?: AbortSignal) {
    return this.track('trash', () =>
      this.queue.withTrashLock(input.fileId, async () => {
        const check = () => {
          this.connection.check(revision)
          if (!scope.current() || signal?.aborted) throw new DriveError('stale')
        }
        check()
        const file = await this.connection.use(async (p) => {
          const current = await p.stat(input.fileId, true)
          check()
          if (current.trashed) return current
          if (
            !current.capabilities?.canTrash ||
            current.mimeType === 'application/vnd.google-apps.folder'
          )
            throw new DriveError('forbidden')
          if (current.version !== input.version) throw new DriveError('conflict', [current])
          await p.trash(input.fileId)
          const result = await p.stat(input.fileId, true)
          if (!result.trashed) throw new DriveError('uncertain')
          return result
        }, signal)
        check()
        this.queue.observe([file])
        this.contentRevision++
        this.refreshUsage()
        this.cursors.clear()
        this.notify()
        return { ok: true as const, status: this.status(scope), files: [file] }
      }),
    )
  }
  bind(input: BindInput, revision: number, scope?: StorageScope, signal?: AbortSignal) {
    return this.track(input.action, async () => {
      if (!scope) throw new DriveError('workspace')
      if (this.binding) throw new DriveError('busy')
      this.binding = true
      const check = () => {
        this.connection.check(revision)
        if (!scope.current()) throw new DriveError('workspace')
        if (signal?.aborted) throw new DriveError('cancelled')
      }
      try {
        check()
        return await this.connection.use(async (provider) => {
          check()
          const profile = this.store.profile()
          if (!profile.accountKey) throw new DriveError('not_connected')
          const fingerprint = createHash('sha256')
            .update(JSON.stringify([scope.root, scope.directory, profile.accountKey, input]))
            .digest('hex')
          if (!this.store.replay(input.requestId, fingerprint)) {
            const selected = input.unbind
              ? undefined
              : await resolveBinding(provider, profile, input, check)
            check()
            this.store.bind(
              scope.root,
              scope.directory,
              profile.accountKey,
              selected?.folder.id,
              selected?.rootId ?? profile.rootId,
              input.requestId,
              fingerprint,
            )
            this.bindingRevision++
            this.contentRevision++
            this.cursors.clear()
            this.notify()
          }
          return { ok: true as const, status: this.status(scope) }
        }, signal)
      } finally {
        this.binding = false
      }
    })
  }
  footprint(paths: string[], scope: StorageScope, revision: number) {
    return this.track('footprint', async () => {
      let total = 0n,
        count = 0
      const verified: string[] = []
      const tasks = this.queue.list()
      for (const raw of new Set(paths)) {
        this.connection.check(revision)
        if (!scope.current()) throw new DriveError('workspace')
        const path = resolve(raw)
        if (!path.startsWith(scope.root + sep)) continue
        try {
          await this.files?.assertMachineBrowsable?.(path)
          const file = await inspect(path)
          const t = tasks.find((t) => t.localPath === path && t.verified)
          if (t && this.queue.lookup(t.taskId).stamp === file.stamp) verified.push(path)
          else total += BigInt(file.size)
          count++
        } catch {
          continue
        }
      }
      const disk = await statfs(scope.root, { bigint: true }).catch(() => undefined)
      this.connection.check(revision)
      return {
        ok: true,
        status: this.status(scope),
        footprint: {
          count,
          bytes: String(total),
          verified,
          capacity: disk ? String(disk.blocks * disk.bsize) : undefined,
          available: disk ? String(disk.bavail * disk.bsize) : undefined,
        },
      }
    })
  }
  inspect(path: string, scope: StorageScope, access: FileAccessContext, revision: number) {
    return this.track('inspect', async () => {
      this.connection.check(revision)
      // After a restart the saved grant has not yet been matched to a live account.
      if (!this.connection.status().connected) await this.connection.use(async () => undefined)
      this.connection.check(revision)
      const local = await source(this.files, access, scope.root, resolve(scope.root, path))
      this.connection.check(revision)
      return {
        ok: true,
        status: this.status(scope),
        source: {
          stamp: local.inventory ?? local.stamp,
          size: String(local.size),
          ...(local.inventory ? { directory: true, archiveAvailable: await archiveAvailable } : {}),
        },
      }
    })
  }
  prepare(
    input: TransferInput,
    scope: StorageScope,
    access: FileAccessContext,
    revision: number,
    signal?: AbortSignal,
  ) {
    const binding = this.bindingRevision
    const check = () => {
      this.connection.check(revision)
      if (this.resettingTransfers) throw new DriveError('busy')
      if (this.closing || signal?.aborted || !scope.current() || binding !== this.bindingRevision)
        throw new DriveError('stale')
    }
    return prepareTransfer(
      this.queue,
      this.store,
      this.connection,
      this.files,
      binding,
      input,
      scope,
      access,
      check,
      signal,
    )
  }
  transfer(plan: Promise<Plan> | Plan) {
    return this.track('transfer', async () => {
      const j = await (await plan).apply()
      return { ok: true, status: this.status(), taskId: j.taskId, transfers: [project(j)] }
    })
  }
  stop() {
    if (!this.closing) {
      const stopping = this.queue.stop()
      this.connection.stop()
      this.closing = Promise.allSettled([...this.pending, stopping]).then(() => this.store.close())
    }
    return this.closing
  }
}
