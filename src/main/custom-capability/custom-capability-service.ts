import { randomBytes } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import {
  CAPABILITY_LIMITS,
  capabilityId,
  capabilityIdentity,
  capabilityManifest,
  type CapabilityManifest,
} from '../../shared/custom-capability/capability-schema'
import {
  capabilitySkeleton,
  manifestText,
} from '../../shared/custom-capability/capability-skeleton'
import {
  CapabilityError,
  type CapabilitySelection,
} from '../../shared/custom-capability/capability-bridge'
import type { FileService } from '../fs/file-service'
import { CapabilityDataAccess, changedPaths } from './capability-data-access'
import {
  definitionParent,
  definitionPath,
  fence,
  missing,
  parseDefinition,
  readDefinition,
  readDefinitionBytes,
  recoverDefinition,
  replaceDefinition,
  type Definition,
  type DefinitionBytes,
} from './capability-definition'
import { CapabilityLocalStore, projectRef, type ProjectRef } from './capability-local-store'
import { CapabilitySnapshots } from './capability-snapshots'

type Expected = { expectedHash: string }
export type TrustedDefinition = Definition & {
  project: ProjectRef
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
const suffix = () => randomBytes(4).toString('hex')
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
  private listeners = new Set<(root: string, id: string) => void>()
  constructor(
    userData: string,
    private files: FileService,
    private gitVersion: (root: string) => number | null = () => 0,
  ) {
    this.store = new CapabilityLocalStore(userData)
  }

  // Serialize the directory scan and id allocation with all writes in this project.
  private serial<T>(project: ProjectRef, operation: () => Promise<T>) {
    if (this.closed) throw new CapabilityError('unavailable')
    const previous = this.queues.get(project.key) ?? Promise.resolve()
    const task = previous.then(async () => {
      project.assertCurrent()
      await recoverDefinition(project.root, this.store.journal(project.key))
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
  onChange(listener: (root: string, id: string) => void) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  private changed(project: ProjectRef, id: string) {
    for (const listener of this.listeners) listener(project.root, id)
  }
  private async scan(project: ProjectRef) {
    const parent = definitionParent(project.root)
    await fence(parent)
    const entries = await readdir(parent, { withFileTypes: true }).catch((error) => {
      if (!missing(error)) throw error
      return []
    })
    return entries
      .filter((item) => capabilityId.safeParse(item.name).success)
      .map((item) => item.name)
      .sort()
  }
  async list(root: string) {
    const p = projectRef(root)
    const ids = await this.serial(p, () => this.scan(p))
    const items = []
    for (const id of ids.slice(0, CAPABILITY_LIMITS.capabilities)) {
      try {
        const detail = await this.open(root, id)
        const { identity, name, description, status } = detail
        items.push({
          id,
          identity,
          name,
          description,
          status,
          reason: 'reason' in detail ? detail.reason : undefined,
        })
      } catch (error) {
        const reason = error instanceof CapabilityError ? error.message : '无法读取能力'
        items.push({
          id,
          identity: capabilityIdentity(id),
          name: id,
          description: '',
          reason,
          status:
            reason === '需要更新 Studio' ? ('unsupported-version' as const) : ('invalid' as const),
        })
      }
    }
    p.assertCurrent()
    return { items, truncated: ids.length > CAPABILITY_LIMITS.capabilities }
  }
  private async detail(p: ProjectRef, id: string, bytes: DefinitionBytes) {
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
  async open(root: string, id: string) {
    const p = projectRef(root)
    return this.serial(p, async () =>
      this.detail(p, id, await readDefinitionBytes(definitionPath(p.root, id))),
    )
  }
  async snapshots(root: string, id: string) {
    const p = projectRef(root)
    return this.serial(p, () => new CapabilitySnapshots(this.store, p, id).list())
  }
  private async remember(p: ProjectRef, id: string, definition: Definition) {
    const { hash, digests } = definition
    p.assertCurrent()
    await this.store.transaction(p.key, id, (entry) => {
      entry.trust = { hash, digests }
    })
    this.changed(p, id)
    return this.detail(p, id, definition)
  }
  async create(root: string, input: { name: string; description?: string }) {
    const p = projectRef(root)
    return this.serial(p, async () => {
      const ids = await this.scan(p)
      if (ids.length >= CAPABILITY_LIMITS.capabilities) throw new CapabilityError('too-large')
      const slug = input.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .slice(0, 48)
        .replace(/^-|-$/g, '')
      let id = slug || 'cap-' + suffix()
      while (ids.includes(id)) id = id.slice(0, 39).replace(/-$/, '') + '-' + suffix()
      const files = new Map(
        Object.entries(capabilitySkeleton(id, input.name, input.description)).map(
          ([path, text]) => [path, Buffer.from(text)],
        ),
      )
      const definition = await replaceDefinition(
        p.root,
        id,
        files,
        null,
        p.assertCurrent,
        this.store.journal(p.key),
      )
      return this.remember(p, id, definition)
    })
  }
  private mutate<T>(
    root: string,
    id: string,
    input: Expected,
    action: (p: ProjectRef, current: DefinitionBytes, snapshots: CapabilitySnapshots) => Promise<T>,
  ) {
    const p = projectRef(root)
    return this.serial(p, async () => {
      if (this.runs.has(p.key + ':' + id)) throw new CapabilityError('conflict', '请先停止定制运行')
      const current = await readDefinitionBytes(definitionPath(p.root, id))
      verify(current, input)
      return action(p, current, new CapabilitySnapshots(this.store, p, id))
    })
  }
  async trust(root: string, id: string, input: Expected) {
    return this.mutate(root, id, input, (p, current) =>
      this.remember(p, id, parseDefinition(current, id)),
    )
  }
  private edit(
    root: string,
    id: string,
    input: Expected,
    reason: 'rename' | 'sidebar',
    patch: Partial<CapabilityManifest>,
  ) {
    return this.mutate(root, id, input, async (p, current, snapshots) => {
      const { manifest } = parseDefinition(current, id)
      if ((await this.store.transaction(p.key, id)).trust?.hash !== current.hash)
        throw new CapabilityError('denied', '请先信任当前版本')
      const updated = capabilityManifest.parse({ ...manifest, ...patch })
      const files = new Map(current.files)
      files.set('capability.json', Buffer.from(manifestText(updated)))
      await snapshots.save(current, reason)
      return this.remember(
        p,
        id,
        await replaceDefinition(
          p.root,
          id,
          files,
          current.hash,
          p.assertCurrent,
          this.store.journal(p.key),
        ),
      )
    })
  }
  async rename(root: string, id: string, input: Expected & { name: string }) {
    return this.edit(root, id, input, 'rename', { name: input.name })
  }
  async setSidebar(root: string, id: string, input: Expected & { enabled: boolean }) {
    return this.edit(root, id, input, 'sidebar', { hasSidebar: input.enabled })
  }
  async remove(root: string, id: string, input: Expected) {
    return this.mutate(root, id, input, async (p, current, snapshots) => {
      await snapshots.save(current, 'remove')
      const targetPath = definitionPath(p.root, id)
      verify(await readDefinitionBytes(targetPath), input)
      await this.files.withAccess(
        { trustedWorkspace: { kind: 'local', rootPath: p.root }, assertCurrent: p.assertCurrent },
        () => this.files.trashPath({ workspacePath: p.root, targetPath }),
      )
      await this.store.transaction(p.key, id, (entry) => {
        delete entry.trust
        delete entry.selection
        delete entry.health
      })
      this.changed(p, id)
    })
  }
  async restore(root: string, id: string, input: Expected & { snapshotId?: string }) {
    return this.mutate(root, id, input, async (p, current, snapshots) =>
      this.remember(p, id, await snapshots.restore(current, input.snapshotId)),
    )
  }
  async loadTrusted(root: string, id: string): Promise<TrustedDefinition> {
    return this.load(root, id, false)
  }
  async loadView(root: string, id: string): Promise<TrustedDefinition> {
    return this.load(root, id, true)
  }
  private async load(root: string, id: string, preview: boolean): Promise<TrustedDefinition> {
    const project = projectRef(root)
    return this.serial(project, async () => {
      const definition = await readDefinition(definitionPath(project.root, id), id)
      const entry = await this.store.transaction(project.key, id)
      project.assertCurrent()
      const lease = this.runs.get(project.key + ':' + id)
      const livePreview =
        preview &&
        lease?.trusted &&
        lease.gitVersion !== null &&
        lease.gitVersion === this.gitVersion(project.root)
      if (!livePreview && entry.trust?.hash !== definition.hash) throw new CapabilityError('denied')
      return { ...definition, project, selection: entry.selection }
    })
  }
  data(def: TrustedDefinition, current: () => void) {
    return new CapabilityDataAccess(def.project, def.manifest.data, this.files, current)
  }
  select(def: TrustedDefinition, selection?: CapabilitySelection) {
    return this.store.transaction(def.project.key, def.manifest.id, (entry) => {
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
  async beginDesignRun(input: DesignRunInput): Promise<DesignRunLease> {
    const project = projectRef(input.root)
    const { id } = input
    return this.serial(project, async () => {
      const key = project.key + ':' + id
      if (this.runs.has(key)) throw new CapabilityError('conflict')
      const executionRoot = definitionPath(project.root, id)
      const gitVersion = this.gitVersion(project.root)
      const def = await readDefinition(executionRoot, id)
      const trusted = (await this.store.transaction(project.key, id)).trust?.hash === def.hash
      await new CapabilitySnapshots(this.store, project, id).save(def, 'design')
      const data = new CapabilityDataAccess(project, def.manifest.data, this.files)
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
      verify(await readDefinitionBytes(executionRoot), { expectedHash: def.hash })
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
        const def = await readDefinition(lease.executionRoot, id)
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
    this.listeners.clear()
    await Promise.all(this.queues.values())
    this.runs.clear()
    await this.store.flush()
  }
}
