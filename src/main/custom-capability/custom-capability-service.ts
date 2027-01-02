import { ProjectFiles } from '../fs/project-files'
import { command, editManifest, skeleton } from './capability-remote-command'
import {
  capabilityPrompt,
  type CapabilityBinding,
  type CapabilityContext,
} from '../../shared/custom-capability/capability-prompt'
import type { CapabilityAction } from '../../shared/ipc/custom-capability-contract'
import type { CapabilityRecord } from './capability-local-store'
import {
  sameWorkspaceIdentity,
  type ProjectRef as Workspace,
  type RemoteWorkspaceRef,
} from '../../shared/workspace-ref'
import type {
  CapabilityProject,
  CapabilityWorkspaceSource,
  RemoteCapabilityOptions,
} from './capability-source'
import { LocalCapabilitySource } from './capability-local-source'
import { RemoteCapabilitySource } from './capability-remote-source'
import {
  CAPABILITY_LIMITS,
  capabilityIdentity,
  type CapabilityManifest,
} from '../../shared/custom-capability/capability-schema'
import {
  CapabilityError,
  type CapabilitySelection,
} from '../../shared/custom-capability/capability-bridge'
import type { FileService } from '../fs/file-service'
import { type CapabilityDataAccess, changedPaths } from './capability-data-access'
import {
  definitionPath,
  parseDefinition,
  parseManifest,
  utf8,
  type Definition,
  type DefinitionBytes,
} from './capability-definition'
import { CapabilityLocalStore, projectRef, type ProjectRef } from './capability-local-store'
import { CapabilitySnapshots } from './capability-snapshots'

type Expected = { expectedHash: string }
export type TrustedDefinition = Definition & {
  project: CapabilityProject
  source: CapabilityWorkspaceSource
  signal: AbortSignal
  verified?: boolean
  selection?: CapabilitySelection
}
interface DesignRunInput {
  root: string
  id: string
  runId: string
}
interface DesignRunLease extends DesignRunInput {
  project: ProjectRef
  executionRoot: string
  trusted: boolean
  before: Map<string, string>
  data: CapabilityDataAccess
  gitVersion: number | null
}
function clearRecord(entry: CapabilityRecord) {
  delete entry.trust
  delete entry.selection
  delete entry.health
}
function verify(current: DefinitionBytes, input: Expected) {
  if (current.hash !== input.expectedHash) throw new CapabilityError('conflict')
}
function changes(previous: Record<string, string>, current: Record<string, string>) {
  return [...new Set([...Object.keys(previous), ...Object.keys(current)])]
    .sort()
    .filter((path) => previous[path] !== current[path])
    .map((path) => ({
      path,
      kind: !previous[path]
        ? ('added' as const)
        : !current[path]
          ? ('removed' as const)
          : ('changed' as const),
    }))
}

export class CustomCapabilityService {
  private store: CapabilityLocalStore
  private queues = new Map<string, Promise<void>>()
  private runs = new Map<string, DesignRunLease>()
  private closed = false
  private listeners = new Set<(root: Workspace, id: string | null, reason: string) => void>()
  private remote?: RemoteCapabilitySource
  private unsubscribe?: () => void
  private sources: ProjectFiles
  private readonly options?: RemoteCapabilityOptions
  private controllers = new Map<string, AbortController>()
  private controller(id: string) {
    let controller = this.controllers.get(id)
    if (!controller) {
      controller = new AbortController()
      this.controllers.set(id, controller)
    }
    return controller
  }
  cancel(id: string) {
    this.controllers.get(id)?.abort()
    this.controllers.delete(id)
  }
  private offHome?: () => void
  reset() {
    this.offHome?.()
    this.offHome = undefined
    for (const id of this.controllers.keys()) this.cancel(id)
    if (this.remote) this.changes?.forgetCommand(this.remote.project)
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.remote = undefined
  }
  remoteChanged(matches: (ref: RemoteWorkspaceRef) => boolean, disconnect = false) {
    this.sources.notify(matches, disconnect)
  }
  private local(root: string) {
    const project = projectRef(root)
    return new LocalCapabilitySource(project, this.files, this.store.journal(project.key))
  }
  source(ref: Workspace): CapabilityWorkspaceSource {
    if (ref.kind === 'local') {
      const source = this.sources.open(ref)
      return new LocalCapabilitySource(
        source.project,
        this.files,
        this.store.journal(source.project.key),
        source,
      )
    }
    const files = this.sources.open(ref)
    if (this.remote?.source === files) return this.remote
    this.reset()
    this.unsubscribe = files.subscribe('', (disconnect) => {
      if (disconnect) for (const id of this.controllers.keys()) this.cancel(id)
      for (const listener of this.listeners) listener(ref, null, disconnect ? 'offline' : 'refresh')
    })
    return (this.remote = new RemoteCapabilitySource(files))
  }
  private signal(p: CapabilityProject, id: string) {
    return p.ref.kind === 'local' ? new AbortController().signal : this.controller(id).signal
  }

  constructor(
    userData: string,
    private files: FileService,
    private gitVersion: (root: string) => number | null = () => 0,
    options?: RemoteCapabilityOptions | ProjectFiles,
    private readonly changes?: Pick<
      import('../fs/project-change-set').ProjectChangeSet,
      'commandFor' | 'forgetCommand'
    >,
  ) {
    this.options = options instanceof ProjectFiles ? options.options : options
    this.sources = options instanceof ProjectFiles ? options : new ProjectFiles(files, this.options)
    this.store = new CapabilityLocalStore(userData)
  }

  // Serialize the directory scan and id allocation with all writes in this project.
  private serial<T>(project: CapabilityProject, operation: () => Promise<T>) {
    if (this.closed) throw new CapabilityError('unavailable')
    const previous = this.queues.get(project.key) ?? Promise.resolve()
    const task = previous.then(async () => {
      project.assertCurrent()
      if (project.ref.kind === 'local') await this.local(project.ref.path).recover()
      project.assertCurrent()
      return operation()
    })
    const tail = task.then(
      () => {},
      () => {},
    )
    this.queues.set(project.key, tail)
    void tail.then(() => {
      if (this.queues.get(project.key) === tail) this.queues.delete(project.key)
    })
    return task
  }
  onChange(listener: (root: Workspace, id: string | null, reason: string) => void) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  private changed(project: CapabilityProject, id: string) {
    for (const listener of this.listeners) listener(project.ref, id, 'definition')
  }
  async isHome(project: CapabilityProject, id: string) {
    return (await this.store.home(project)) === id
  }
  async checkOpenFile(def: TrustedDefinition, path: string, signal: AbortSignal) {
    def.project.assertCurrent()
    const source = this.sources.open(def.project.ref)
    if (source.project.key !== def.project.key) throw new CapabilityError('stale')
    const scope = source.scope(signal)
    if (!(await source.access(scope)).online) throw new CapabilityError('unavailable')
    if (!(await source.stat(path, scope))) throw new CapabilityError('not-found')
    scope.throwIfAborted()
    def.project.assertCurrent()
  }
  async home(root: Workspace, selection?: { id: string; expectedHash: string } | null) {
    const source = this.source(root)
    const id = await this.saveOrReadHome(source, selection)
    source.project.assertCurrent()
    this.offHome?.()
    this.offHome = undefined
    if (id && source instanceof LocalCapabilitySource) {
      try {
        this.offHome = source.watchHome(id, () => this.changed(source.project, id))
      } catch {
        // A removed parent directory can still be rechecked on focus.
      }
    }
    return id
  }
  private async saveOrReadHome(
    source: CapabilityWorkspaceSource,
    selection?: { id: string; expectedHash: string } | null,
  ) {
    if (!selection) return this.store.home(source.project, selection)
    const { id } = selection
    return this.mutate(source, id, selection, async (p, current, _snapshots, signal) => {
      parseDefinition(current, id)
      const { trust } = await this.store.transaction(p.key, id)
      if (trust?.hash !== current.hash) throw new CapabilityError('denied', '请先信任当前版本')
      return this.store.home(
        {
          key: p.key,
          assertCurrent: () => {
            signal.throwIfAborted()
            p.assertCurrent()
          },
        },
        id,
      )
    })
  }
  async list(root: Workspace) {
    const source = this.source(root)
    const p = source.project
    const signal = this.signal(p, '')
    const ids = await this.serial(p, () => source.listIds(signal))
    const items = await Promise.all(
      ids.slice(0, CAPABILITY_LIMITS.capabilities).map(async (id) => {
        try {
          if (source.readManifest) {
            const manifest = parseManifest(utf8(await source.readManifest(id, signal)), id)
            return {
              id,
              identity: capabilityIdentity(id),
              name: manifest.name,
              description: manifest.description,
              status: 'unchecked' as const,
            }
          }
          const detail = await this.open(root, id)
          const { identity, name, description, status } = detail
          return {
            id,
            identity,
            name,
            description,
            status,
            reason: 'reason' in detail ? detail.reason : undefined,
          }
        } catch (error) {
          const reason = error instanceof CapabilityError ? error.message : '无法读取能力'
          return {
            id,
            identity: capabilityIdentity(id),
            name: id,
            description: '',
            reason,
            status:
              reason === '需要更新 Studio'
                ? ('unsupported-version' as const)
                : ('invalid' as const),
          }
        }
      }),
    )
    signal.throwIfAborted()
    p.assertCurrent()
    return {
      items,
      ...(root.kind === 'remote' ? { canUseAgent: (await source.access(signal)).canUseAgent } : {}),
      truncated: ids.length > CAPABILITY_LIMITS.capabilities,
    }
  }
  private async detail(p: CapabilityProject, id: string, bytes: DefinitionBytes) {
    const { trust } = await this.store.transaction(p.key, id)
    const snapshots = await new CapabilitySnapshots(this.store, p, id).list()
    const common = {
      id,
      identity: capabilityIdentity(id),
      hash: bytes.hash,
      definitionPath: '.cclink-studio/capabilities/' + id,
      files: Object.keys(bytes.digests),
      changes: changes(trust?.digests ?? {}, bytes.digests),
      designRunning: this.runs.has(p.key + ':' + id),
      version: (snapshots[0]?.version ?? 0) + 1,
      canRestore: snapshots.some((s) => s.health === 'ready' && s.hash !== bytes.hash),
    }
    p.assertCurrent()
    try {
      const { manifest, hasSidebar, sidebarFallback } = parseDefinition(bytes, id)
      const status = !trust
        ? ('untrusted' as const)
        : trust.hash === bytes.hash
          ? ('ready' as const)
          : ('changed' as const)
      return {
        ...common,
        name: manifest.name,
        description: manifest.description,
        data: manifest.data,
        status,
        hasSidebar,
        sidebarFallback,
      }
    } catch (error) {
      const reason = error instanceof CapabilityError ? error.message : '无法读取能力'
      return {
        ...common,
        name: id,
        description: '',
        data: [],
        hasSidebar: false,
        reason,
        status:
          reason === '需要更新 Studio' ? ('unsupported-version' as const) : ('invalid' as const),
      }
    }
  }
  async open(root: Workspace, id: string) {
    const source = this.source(root)
    const p = source.project
    const signal = this.signal(p, id)
    const result = await this.serial(p, async () =>
      this.detail(p, id, await source.readDefinition(id, signal)),
    )
    signal.throwIfAborted()
    return result
  }
  async snapshots(root: Workspace, id: string) {
    const p = this.source(root).project
    return this.serial(p, () => new CapabilitySnapshots(this.store, p, id).list())
  }
  private async remember(
    p: CapabilityProject,
    id: string,
    definition: Definition,
    signal?: AbortSignal,
  ) {
    const { hash, digests } = definition
    p.assertCurrent()
    await this.store.transaction(p.key, id, (entry) => {
      signal?.throwIfAborted()
      p.assertCurrent()
      entry.trust = { hash, digests }
    })
    this.changed(p, id)
    return this.detail(p, id, definition)
  }
  async create(root: Workspace, input: { name: string; description?: string }) {
    const source = this.writable(root)
    const p = source.project
    return this.serial(p, async () => {
      const ids = await source.listIds(this.signal(p, ''))
      const { id, files } = skeleton(ids, input)
      const definition = await source.replaceDefinition(id, files, null)
      return this.remember(p, id, definition)
    })
  }
  private mutate<T>(
    source: CapabilityWorkspaceSource,
    id: string,
    input: Expected,
    action: (
      p: CapabilityProject,
      current: DefinitionBytes,
      snapshots: CapabilitySnapshots,
      signal: AbortSignal,
    ) => Promise<T>,
  ) {
    const p = source.project
    const signal = this.signal(p, id)
    return this.serial(p, async () => {
      if (this.runs.has(p.key + ':' + id)) throw new CapabilityError('conflict', '请先停止定制运行')
      const current = await source.readDefinition(id, signal)
      verify(current, input)
      signal.throwIfAborted()
      return action(p, current, new CapabilitySnapshots(this.store, p, id), signal)
    })
  }
  async trust(root: Workspace, id: string, input: Expected) {
    return this.mutate(this.source(root), id, input, async (p, current, snapshots, signal) => {
      const definition = parseDefinition(current, id)
      await snapshots.save(definition, 'trust')
      signal.throwIfAborted()
      return this.remember(p, id, definition, signal)
    })
  }
  private writable(ref: Workspace) {
    if (ref.kind !== 'local') throw new CapabilityError('read-only')
    return this.local(ref.path)
  }
  private edit(
    root: Workspace,
    id: string,
    input: Expected,
    reason: 'rename' | 'sidebar',
    patch: Partial<CapabilityManifest>,
  ) {
    const source = this.writable(root)
    return this.mutate(source, id, input, async (p, current, snapshots) => {
      if ((await this.store.transaction(p.key, id)).trust?.hash !== current.hash)
        throw new CapabilityError('denied', '请先信任当前版本')
      const files = editManifest(current, id, patch)
      await snapshots.save(current, reason)
      return this.remember(p, id, await source.replaceDefinition(id, files, current.hash))
    })
  }
  async rename(root: Workspace, id: string, input: Expected & { name: string }) {
    return this.edit(root, id, input, 'rename', { name: input.name })
  }
  async setSidebar(root: Workspace, id: string, input: Expected & { enabled: boolean }) {
    return this.edit(root, id, input, 'sidebar', { hasSidebar: input.enabled })
  }
  private async clearRemovedHome(p: CapabilityProject, id: string) {
    const remaining = await this.store.home(p, null, id)
    if (remaining === null) {
      this.offHome?.()
      this.offHome = undefined
      for (const listener of this.listeners) listener(p.ref, id, 'removed')
    }
  }
  async remove(root: Workspace, id: string, input: Expected) {
    const source = this.writable(root)
    return this.mutate(source, id, input, async (p, current, snapshots) => {
      await snapshots.save(current, 'remove')
      await source.removeDefinition(id, current.hash)
      await this.store.transaction(p.key, id, (entry) => {
        clearRecord(entry)
      })
      await this.clearRemovedHome(p, id)
      this.changed(p, id)
    })
  }
  async restore(root: Workspace, id: string, input: Expected & { snapshotId?: string }) {
    const source = this.writable(root)
    return this.mutate(source, id, input, async (p, current, snapshots) =>
      this.remember(
        p,
        id,
        await source.replaceDefinition(
          id,
          await snapshots.restore(current, input.snapshotId),
          current.hash,
        ),
      ),
    )
  }
  async loadTrusted(root: Workspace, id: string): Promise<TrustedDefinition> {
    return this.load(root, id, false)
  }
  async loadView(root: Workspace, id: string): Promise<TrustedDefinition> {
    return this.load(root, id, true)
  }
  private async load(root: Workspace, id: string, preview: boolean): Promise<TrustedDefinition> {
    const source = this.source(root)
    const project = source.project
    const signal = this.signal(project, id)
    return this.serial(project, async () => {
      const definition = parseDefinition(await source.readDefinition(id, signal), id)
      signal.throwIfAborted()
      const entry = await this.store.transaction(project.key, id)
      project.assertCurrent()
      const lease = this.runs.get(project.key + ':' + id)
      const livePreview =
        project.ref.kind === 'local' &&
        preview &&
        lease?.trusted &&
        lease.gitVersion !== null &&
        lease.gitVersion === this.gitVersion(project.ref.path)
      if (!livePreview && entry.trust?.hash !== definition.hash) throw new CapabilityError('denied')
      signal.throwIfAborted()
      return {
        ...definition,
        source,
        signal,
        project,
        verified: entry.trust?.hash === definition.hash,
        selection: entry.selection,
      }
    })
  }
  data(def: TrustedDefinition, current: () => void, signal = def.signal) {
    return def.source.data(def.manifest.data, current, signal)
  }
  select(def: TrustedDefinition, selection?: CapabilitySelection) {
    return this.store.transaction(def.project.key, def.manifest.id, (entry) => {
      def.project.assertCurrent()
      entry.selection = selection
    })
  }
  health(def: TrustedDefinition, status: 'ready' | 'error') {
    const { project, manifest, hash } = def
    return this.serial(project, () =>
      new CapabilitySnapshots(this.store, project, manifest.id).mark(hash, status),
    )
  }
  conversationOwner(conversationId: string) {
    return this.store.owner(conversationId)
  }
  session(
    project: ProjectRef,
    id: string,
    mode: 'work' | 'design',
    change?: { previous?: string; next?: string },
  ) {
    return this.store.session(project, id, mode, change)
  }
  private attached(ref: RemoteWorkspaceRef) {
    const source = this.remote
    if (!source || !sameWorkspaceIdentity(source.project.ref, ref))
      throw new CapabilityError('stale', '请先打开对应远程项目')
    source.project.assertCurrent()
    return source
  }
  async remoteSession(ref: RemoteWorkspaceRef, id: string, mode: CapabilityBinding['mode']) {
    return this.store.session(this.source(ref).project, id, mode)
  }
  async captureBinding(ref: RemoteWorkspaceRef, binding: CapabilityBinding) {
    const source = this.attached(ref)
    const { capabilityId: id, mode } = binding
    const signal = this.signal(source.project, id)
    const check = () => {
      signal.throwIfAborted()
      if (this.attached(ref) !== source) throw new CapabilityError('stale')
    }
    if (!(await source.access(signal)).canUseAgent) throw Error('当前连接不支持远端 Agent')
    check()
    const previous = await this.store.session(source.project, id, mode)
    check()
    return {
      binding,
      check,
      commit: async (next: string) => {
        check()
        await this.store.session({ key: source.project.key, assertCurrent: check }, id, mode, {
          previous,
          next,
        })
      },
    }
  }
  async remotePrompt(
    ref: RemoteWorkspaceRef,
    sessionId: string,
    text: string,
    first?: CapabilityBinding,
  ) {
    const project = this.remote?.project
    const owner = first ? null : await this.conversationOwner(sessionId)
    if (!owner && !first) return text
    project?.assertCurrent()
    const source = this.attached(ref)
    if (owner && owner.key !== source.project.key)
      throw new CapabilityError('denied', '会话与能力项目不匹配')
    const { capabilityId: id, mode } = first ?? { capabilityId: owner!.id, mode: owner!.mode }
    const signal = this.signal(source.project, id)
    const active = this.changes?.commandFor(source.project)
    const plan = active?.id === id && active.text === text && mode === 'design' ? active : undefined
    let info: CapabilityContext
    if (plan?.original === null) {
      if (await source.exists(id, signal)) throw Error('能力目录已存在，请重新新建')
      info = plan.context
    } else {
      const current = await source.readDefinition(id, signal)
      source.project.assertCurrent()
      if (plan && current.hash !== plan.original) throw new CapabilityError('conflict')
      const entry = await this.store.transaction(source.project.key, id)
      if (owner && entry.sessions?.[mode] !== sessionId) throw new CapabilityError('stale')
      let name = id
      try {
        name = parseManifest(utf8(current.files.get('capability.json')!), id).name
      } catch {
        /* Allow repairs of an invalid manifest. */
      }
      info = {
        capabilityId: id,
        mode,
        name,
        instructionsHash: current.digests['instructions.md'] ?? null,
        ...(mode === 'work' && entry.selection
          ? { selection: JSON.stringify(entry.selection) }
          : {}),
      }
    }
    signal.throwIfAborted()
    if (this.attached(ref) !== source) throw new CapabilityError('stale')
    return capabilityPrompt(text, info, source.source.messageByteLimit)
  }
  async prepareCommand(ref: Workspace, action: CapabilityAction) {
    if (ref.kind !== 'remote') throw new CapabilityError('denied')
    const source = this.attached(ref)
    const p = source.project
    const signal = this.signal(p, action.type === 'create' ? '' : action.id)
    const check = () => {
      signal.throwIfAborted()
      p.assertCurrent()
    }
    return this.serial(p, async () => {
      check()
      let result: ReturnType<typeof command>
      if (action.type === 'create') {
        const ids = await source.listIds(signal)
        check()
        const { id, files } = skeleton(ids, action)
        if (await source.exists(id, signal)) throw Error('能力目录已存在')
        result = command(id, action.name, null, files, source.source.messageByteLimit)
      } else {
        const { id } = action
        const current = await source.readDefinition(id, signal)
        check()
        verify(current, action)
        const snapshots = new CapabilitySnapshots(this.store, p, id)
        const entry = await this.store.transaction(p.key, id)
        check()
        if (
          (action.type === 'rename' || action.type === 'sidebar') &&
          entry.trust?.hash !== current.hash
        )
          throw Error('请先信任当前版本')
        const files =
          action.type === 'remove'
            ? null
            : action.type === 'restore'
              ? (await snapshots.ready(action.snapshotId)).files
              : editManifest(
                  current,
                  id,
                  action.type === 'rename' ? { name: action.name } : { hasSidebar: action.enabled },
                )
        check()
        const detail = await this.detail(p, id, current)
        check()
        result = command(
          id,
          detail.name,
          current,
          files,
          source.source.messageByteLimit,
          action.type === 'restore',
        )
        await snapshots.save(current, action.type)
      }
      signal.throwIfAborted()
      if (this.attached(ref) !== source) throw new CapabilityError('stale')
      return result
    })
  }
  // Keep trust and deletion bookkeeping inside the original capability lock.
  async inspectCommand(
    ref: RemoteWorkspaceRef,
    id: string,
    reconcile: (bytes: DefinitionBytes | null) => 'revoke' | 'trust' | undefined,
  ) {
    const source = this.attached(ref)
    const p = source.project
    const signal = this.signal(p, id)
    const check = () => {
      signal.throwIfAborted()
      p.assertCurrent()
    }
    return this.serial(p, async () => {
      const exists = await source.exists(id, signal)
      check()
      const bytes = exists ? await source.readDefinition(id, signal) : null
      check()
      const action = reconcile(bytes)
      if (!bytes) {
        if (action !== 'revoke') return
        await this.store.transaction(p.key, id, (entry) => {
          check()
          clearRecord(entry)
          delete entry.sessions
        })
        check()
        await this.clearRemovedHome(p, id)
        check()
        this.changed(p, id)
        return null
      }
      if (action !== 'trust') return
      const def = parseDefinition(bytes, id)
      await new CapabilitySnapshots(this.store, p, id).save(def, 'trust')
      check()
      return this.remember(p, id, def, signal)
    })
  }
  async preview(ref: Workspace, id: string, snapshotId: string): Promise<TrustedDefinition> {
    if (ref.kind !== 'remote') throw new CapabilityError('denied')
    const source = this.attached(ref)
    const project = source.project
    const signal = this.signal(project, id)
    return this.serial(project, async () => {
      const def = await new CapabilitySnapshots(this.store, project, id).ready(snapshotId)
      signal.throwIfAborted()
      project.assertCurrent()
      return { ...def, project, source, signal }
    })
  }
  async beginDesignRun(input: DesignRunInput): Promise<DesignRunLease> {
    const source = this.local(input.root)
    const project = source.project
    const { id } = input
    return this.serial(project, async () => {
      const key = project.key + ':' + id
      if (this.runs.has(key)) throw new CapabilityError('conflict')
      const executionRoot = definitionPath(project.root, id)
      const gitVersion = this.gitVersion(project.root)
      const signal = this.signal(project, id)
      const def = parseDefinition(await source.readDefinition(id, signal), id)
      const trusted = (await this.store.transaction(project.key, id)).trust?.hash === def.hash
      await new CapabilitySnapshots(this.store, project, id).save(def, 'design')
      const data = source.data(def.manifest.data, project.assertCurrent, signal)
      const lease = {
        ...input,
        project,
        executionRoot,
        trusted,
        gitVersion,
        data,
        before: await data.hashes(),
      }
      project.assertCurrent()
      verify(await source.readDefinition(id, signal), { expectedHash: def.hash })
      this.runs.set(key, lease)
      this.changed(project, id)
      return lease
    })
  }
  async finishDesignRun(lease: DesignRunLease, result: { failed: boolean }) {
    const { project, id } = lease
    const key = project.key + ':' + id
    try {
      return await this.serial(project, async () => {
        if (this.runs.get(key) !== lease) throw new CapabilityError('stale')
        const changedData = changedPaths(lease.before, await lease.data.hashes())
        const def = parseDefinition(
          await this.local(lease.root).readDefinition(id, this.signal(project, id)),
          id,
        )
        const trusted =
          !result.failed &&
          lease.trusted &&
          lease.gitVersion !== null &&
          lease.gitVersion === this.gitVersion(project.root)
        if (trusted) await this.remember(project, id, def)
        return { runId: lease.runId, trusted, changedData }
      })
    } finally {
      if (this.runs.get(key) === lease) {
        this.runs.delete(key)
        this.changed(project, id)
      }
    }
  }
  async dispose() {
    this.closed = true
    this.reset()
    this.listeners.clear()
    await Promise.all(this.queues.values())
    this.runs.clear()
    await this.store.flush()
  }
}
