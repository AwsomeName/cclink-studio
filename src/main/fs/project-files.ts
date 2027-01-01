import type { CclinkRealtimeStatus } from '../../shared/ipc/cclink'
import { ProjectFileError } from '../../shared/project-file-error'
import {
  sameWorkspaceIdentity,
  type ProjectRef,
  type RemoteWorkspaceRef,
  type WorkspaceRef,
} from '../../shared/workspace-ref'
import type { FileService } from './file-service'
import { LocalProjectFiles, projectRef } from './local-project-files'
import { RemoteProjectFiles, type ProjectProvider } from './remote-project-files'

export interface ProjectFileOptions {
  provider(ref: RemoteWorkspaceRef): ProjectProvider | null | undefined
  accountId(ref: RemoteWorkspaceRef): string | undefined
  activation?(): { ref: WorkspaceRef; generation: number }
}

export class ProjectDisconnectedError extends ProjectFileError {
  constructor() {
    super('unavailable', '远程主机已断开')
  }
}

export interface BackgroundRead {
  signal: AbortSignal
  check(): void
  readText(path: string): Promise<string>
}

// One foreground source per activation. Background jobs keep their own task
// scope rather than activating a project on behalf of a scheduled operation.
export class ProjectFiles {
  private active?: LocalProjectFiles | RemoteProjectFiles
  private pending = new Map<RemoteProjectFiles, AbortController>()
  constructor(
    private files: FileService,
    readonly options?: ProjectFileOptions,
  ) {}
  isActive(source: RemoteProjectFiles) {
    return this.active === source
  }
  reset() {
    this.active?.dispose()
    this.active = undefined
  }
  dispose() {
    this.reset()
    for (const task of this.pending.values()) task.abort()
    this.pending.clear()
  }
  notifyConnection(
    matches: (ref: RemoteWorkspaceRef) => boolean,
    state: CclinkRealtimeStatus['state'],
  ) {
    // A scheduled read may itself initiate the connection it is waiting for.
    if (state !== 'connecting') this.notify(matches, state !== 'online')
  }
  notify(matches: (ref: RemoteWorkspaceRef) => boolean, disconnect = false) {
    if (this.active instanceof RemoteProjectFiles && matches(this.active.project.ref))
      this.active.refresh(disconnect)
    if (disconnect) {
      for (const [source, task] of this.pending)
        if (matches(source.project.ref)) task.abort(new ProjectDisconnectedError())
    }
  }
  private capture(expected: ProjectRef) {
    const activation = this.options?.activation?.()
    if (activation && !sameWorkspaceIdentity(activation.ref, expected))
      throw new ProjectFileError('stale')
    return () => {
      const next = this.options?.activation?.()
      if (
        activation &&
        (!next ||
          activation.generation !== next.generation ||
          !sameWorkspaceIdentity(next.ref, activation.ref))
      )
        throw new ProjectFileError('stale')
    }
  }
  private remote(ref: RemoteWorkspaceRef, current?: () => void) {
    const provider = this.options?.provider(ref)
    if (!provider) throw new ProjectFileError('unavailable')
    const account = () => {
      if (ref.transport !== 'cclink') return undefined
      const id = this.options?.accountId(ref)
      if (!id) throw new ProjectFileError('denied', '请先登录当前远程账号')
      return id
    }
    // Background jobs pin their provider and project/account key independently
    // of the foreground activation. Disconnects still abort matching reads.
    const connected = () => {
      if (this.options?.provider(ref) !== provider) throw new ProjectFileError('stale')
    }
    return new RemoteProjectFiles(ref, provider, account, current ?? connected)
  }
  // Cover connection/status probes, reads and delivery with one registration.
  // Never renew a disconnected task's signal on reconnect.
  async background<T>(
    ref: RemoteWorkspaceRef,
    input: AbortSignal,
    run: (read: BackgroundRead) => Promise<T>,
  ): Promise<T> {
    input.throwIfAborted()
    const source = this.remote(ref)
    const task = new AbortController()
    const signal = AbortSignal.any([input, task.signal])
    const check = () => {
      input.throwIfAborted()
      if (task.signal.aborted && !(task.signal.reason instanceof ProjectDisconnectedError))
        task.signal.throwIfAborted()
      // An account or project change must never become a retry on a new owner.
      source.project.assertCurrent()
      signal.throwIfAborted()
    }
    this.pending.set(source, task)
    try {
      return await run({ signal, check, readText: (path) => source.readText(path, signal) })
    } finally {
      this.pending.delete(source)
      source.dispose()
      // The shared file reader normalizes aborts to stale. Recover the task's
      // actual cancellation reason on both success and failure.
      check()
    }
  }
  open(ref: RemoteWorkspaceRef): RemoteProjectFiles
  open(ref: Extract<ProjectRef, { kind: 'local' }>): LocalProjectFiles
  open(ref: ProjectRef): LocalProjectFiles | RemoteProjectFiles
  open(ref: ProjectRef) {
    const current = this.capture(ref)
    if (this.active && sameWorkspaceIdentity(this.active.project.ref, ref)) {
      try {
        this.active.project.assertCurrent()
        return this.active
      } catch {
        if (this.active instanceof RemoteProjectFiles) this.active.refresh(true)
      }
    }
    this.active?.dispose()
    this.active = undefined
    if (ref.kind === 'local')
      return (this.active = new LocalProjectFiles(projectRef(ref.path, current), this.files))
    return (this.active = this.remote(ref, current))
  }
}
