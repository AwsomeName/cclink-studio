import { posix, win32 } from 'node:path'
import type { CclinkTreeNode } from '../../shared/cclink'
import { sameWorkspaceIdentity, type RemoteWorkspaceRef } from '../../shared/workspace-ref'
import { CapabilityError } from '../../shared/custom-capability/capability-bridge'
import {
  CAPABILITY_LIMITS as limits,
  capabilityId,
  capabilityMime,
  definitionFileLimit,
  matchesDataRule,
  isCapabilityDataPath,
  type DataRule,
} from '../../shared/custom-capability/capability-schema'
import { fingerprint, sha256, utf8 } from './capability-definition'
import { DataScope } from './capability-data-access'
import type { CapabilityProvider, CapabilityWorkspaceSource } from './capability-source'

const parent = '.cclink-studio/capabilities'
const pathApi = (root: string) => (root.startsWith('/') ? posix : win32)
function normalized(path: string) {
  const api = pathApi(path)
  const value = api.normalize(path)
  return value === api.parse(value).root ? value : value.replace(/[\\/]+$/, '')
}
export function remoteProjectKey(ref: RemoteWorkspaceRef, accountId?: string) {
  return sha256(
    JSON.stringify([
      'remote-v1',
      ref.transport,
      ref.endpointId,
      ref.workspaceId,
      normalized(ref.path),
      accountId ?? '',
    ]),
  )
}
function check(signal: AbortSignal) {
  if (signal.aborted)
    throw new CapabilityError(
      signal.reason?.name === 'TimeoutError' ? 'unavailable' : 'stale',
      signal.reason?.name === 'TimeoutError' ? '读取远程文件超时' : '读取已取消',
    )
}
function deadline(signal: AbortSignal) {
  return AbortSignal.any([signal, AbortSignal.timeout(30000)])
}

// Providers may not implement cancellation. Stop awaiting immediately but retain the
// permit until the underlying request settles, including for late replies.
class ReadPool {
  private running = 0
  private queue = new Set<() => void>()
  run<T>(signal: AbortSignal, read: () => Promise<T>) {
    return new Promise<T>((resolve, reject) => {
      check(signal)
      const abort = () => {
        this.queue.delete(start)
        try {
          check(signal)
        } catch (e) {
          reject(e)
        }
      }
      const start = () => {
        this.queue.delete(start)
        this.running++
        void Promise.resolve()
          .then(() => {
            check(signal)
            return read()
          })
          .then(resolve, reject)
          .finally(() => {
            signal.removeEventListener('abort', abort)
            this.running--
            this.queue.values().next().value?.()
          })
      }
      signal.addEventListener('abort', abort, { once: true })
      if (this.running < 4) start()
      else this.queue.add(start)
    })
  }
}
export class RemoteCapabilitySource implements CapabilityWorkspaceSource {
  readonly project
  private lifetime = new AbortController()
  private pool = new ReadPool()
  private listeners = new Set<(offline?: boolean) => void>()
  private offline = false
  constructor(
    private ref: RemoteWorkspaceRef,
    private provider: CapabilityProvider,
    account: () => string | undefined,
  ) {
    const key = remoteProjectKey(ref, account())
    this.project = {
      ref,
      key,
      assertCurrent: () => {
        if (remoteProjectKey(ref, account()) !== key) throw new CapabilityError('stale')
      },
    }
  }
  subscribe(_id: string, listener: (offline?: boolean) => void) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  refresh(disconnect = false) {
    if (disconnect) {
      this.lifetime.abort()
      this.lifetime = new AbortController()
    }
    this.offline = disconnect
    for (const listener of this.listeners) listener(disconnect)
  }
  private async request<T>(signal: AbortSignal, work: () => Promise<T>) {
    this.project.assertCurrent()
    signal = AbortSignal.any([signal, this.lifetime.signal])
    const value = await this.pool.run(signal, work)
    check(signal)
    this.project.assertCurrent()
    return value
  }
  async access(signal: AbortSignal) {
    const { provider, ref } = this
    // Each caller owns its cancellation. Sharing an in-flight request would
    // let one closing tab cancel the access check for another.
    const status = await this.request(deadline(signal), () => provider.getStatus(ref))
    check(signal)
    this.project.assertCurrent()
    if (!sameWorkspaceIdentity(status.ref, ref)) throw new CapabilityError('stale')
    const online = status.state === 'online'
    const offline = !online
    if (this.offline !== offline) {
      this.offline = offline
      for (const listener of this.listeners) listener(offline)
    }
    const { file, agent } = status.capabilities
    if (online && (!file.tree || !file.read))
      throw new CapabilityError('denied', '当前连接不支持列目录或读取文件')
    return {
      online,
      canReadBinary: !!provider.readDocumentAsset,
      canWriteData: false,
      canWriteDefinition: false,
      canUseAgent: online && agent.session && agent.stream,
      reason: online ? '远程项目暂不支持写入' : '远程项目已离线',
    }
  }
  private async online(signal: AbortSignal) {
    const access = await this.access(signal)
    if (!access.online) throw new CapabilityError('unavailable', access.reason)
  }
  private absolute(relative: string) {
    return pathApi(this.ref.path).join(this.ref.path, relative)
  }
  private async children(relative: string, signal: AbortSignal) {
    const path = this.absolute(relative)
    const result = await this.request(signal, () =>
      this.provider.listFileTree({ ref: this.ref, path, depth: 1 }),
    )
    const tree = result.tree
    if (
      !result.success ||
      !tree ||
      tree.type !== 'directory' ||
      normalized(tree.path) !== normalized(path) ||
      !Array.isArray(tree.children)
    )
      throw new CapabilityError('unavailable', '远端目录读取不完整，请重试')
    const nodes = tree.children
    if (result.workspaceId !== undefined && result.workspaceId !== this.ref.workspaceId)
      throw new CapabilityError('stale')
    if (result.truncated || nodes.length >= (this.provider.treeLimit ?? 500))
      throw new CapabilityError('too-large', '远端目录达到列举上限')
    const names = new Set<string>()
    for (const n of nodes) {
      if (
        !n.name ||
        /[\\/\0]/.test(n.name) ||
        n.name === '.' ||
        n.name === '..' ||
        names.has(n.name) ||
        !['file', 'directory'].includes(n.type) ||
        normalized(n.path) !== normalized(this.absolute(posix.join(relative, n.name)))
      )
        throw new CapabilityError('invalid', '远端目录项无效')
      names.add(n.name)
    }
    return [...nodes].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  }
  // Confirm absence from a complete parent listing, never from a failed read.
  private async directory(path: string, signal: AbortSignal) {
    let current = ''
    for (const part of path.split('/').filter(Boolean)) {
      const node = (await this.children(current, signal)).find((n) => n.name === part)
      if (!node) return []
      if (node.type !== 'directory') throw new CapabilityError('invalid')
      current = posix.join(current, part)
    }
    return this.children(current, signal)
  }
  async exists(id: string, input: AbortSignal) {
    const signal = deadline(input)
    await this.online(signal)
    return (await this.directory(parent, signal)).some((n) => n.name === id)
  }
  async listIds(input: AbortSignal) {
    const signal = deadline(input)
    await this.online(signal)
    return (await this.directory(parent, signal))
      .filter((n) => n.type === 'directory' && capabilityId.safeParse(n.name).success)
      .map((n) => n.name)
  }
  private async bytes(relative: string, max: number, signal: AbortSignal) {
    const path = this.absolute(relative)
    const { provider, ref } = this
    if (provider.readDocumentAsset) {
      const bytes = await this.request(signal, () => provider.readDocumentAsset!(ref, path, max))
      if (!bytes) throw new CapabilityError('not-found')
      if (bytes.length > max) throw new CapabilityError('too-large')
      return Buffer.from(bytes)
    }
    const { success, file, remoteError } = await this.request(signal, () =>
      provider.readFile({ ref, path }),
    )
    if (remoteError?.code === 'REMOTE_FILE_TOO_LARGE') throw new CapabilityError('too-large')
    if (!success || !file?.complete || normalized(file.path) !== normalized(path))
      throw new CapabilityError('unavailable', '远端文件读取不完整')
    const bytes = Buffer.from(file.content)
    if (bytes.length > max) throw new CapabilityError('too-large')
    if (file.sha256 && sha256(bytes) !== file.sha256) throw new CapabilityError('conflict')
    return bytes
  }
  readManifest(id: string, input: AbortSignal) {
    return this.bytes(
      parent + '/' + capabilityId.parse(id) + '/capability.json',
      limits.manifestBytes,
      deadline(input),
    )
  }
  private async scan(base: string, signal: AbortSignal) {
    const entries = new Map<string, CclinkTreeNode>()
    const summary: unknown[] = []
    let total = 0
    const walk = async (dir: string) => {
      for (const n of await this.children(posix.join(base, dir), signal)) {
        if (n.name === '.DS_Store' && n.type === 'file') continue
        const path = posix.join(dir, n.name)
        if (!isCapabilityDataPath(path))
          throw new CapabilityError('invalid', '定义含隐藏或非法路径')
        summary.push([path, n.type, n.size, n.lastModified])
        if (summary.length > limits.files * 2) throw new CapabilityError('too-large')
        if (n.type === 'directory') {
          await walk(path)
          continue
        }
        if (!capabilityMime(path))
          throw new CapabilityError('invalid', '不支持的定义文件类型：' + path)
        total += n.size ?? 0
        if (
          (n.size ?? 0) > definitionFileLimit(path) ||
          entries.size >= limits.files ||
          total > limits.totalBytes
        )
          throw new CapabilityError('too-large')
        entries.set(path, n)
      }
    }
    await walk('')
    return { entries, summary: JSON.stringify(summary) }
  }
  async readDefinition(id: string, input: AbortSignal) {
    const signal = deadline(input)
    await this.online(signal)
    const base = parent + '/' + capabilityId.parse(id)
    for (let attempt = 0; attempt < 2; attempt++) {
      const { entries, summary } = await this.scan(base, signal)
      const binary = [...entries.keys()].filter((path) =>
        /^(image\/(?!svg)|font\/)/.test(capabilityMime(path)!),
      )
      if (!this.provider.readDocumentAsset && binary.length)
        throw new CapabilityError('invalid', '当前连接不支持读取二进制资源：' + binary.join('、'))
      const files = new Map<string, Buffer>()
      const remaining = entries.entries()
      let total = 0,
        changed = false
      const controller = new AbortController()
      const batch = AbortSignal.any([signal, controller.signal])
      const worker = async () => {
        for (const [path, node] of remaining) {
          const bytes = await this.bytes(base + '/' + path, definitionFileLimit(path), batch)
          if (node.size !== undefined && node.size !== bytes.length) changed = true
          total += bytes.length
          if (total > limits.totalBytes) throw new CapabilityError('too-large')
          files.set(path, bytes)
        }
      }
      try {
        await Promise.all(Array.from({ length: 4 }, worker))
      } finally {
        controller.abort()
      }
      const after = await this.scan(base, signal)
      if (!changed && summary === after.summary) {
        check(signal)
        return { files, ...fingerprint(files) }
      }
    }
    throw new CapabilityError('conflict', '远端正在修改，请稍后刷新')
  }
  data(rules: DataRule[], current: () => void, input: AbortSignal) {
    const scope = new DataScope(rules)
    const list = async (pattern?: string) => {
      current()
      const requested = scope.requested(pattern)
      const signal = deadline(input)
      await this.online(signal)
      const files = []
      for (const dir of new Set(requested.map((r) => posix.dirname(r.path)))) {
        for (const n of await this.directory(dir === '.' ? '' : dir, signal)) {
          const path = posix.join(dir, n.name)
          if (
            n.type !== 'file' ||
            !scope.allows(path) ||
            !requested.some((r) => matchesDataRule(r.path, path)) ||
            (n.size ?? 0) > limits.dataFileBytes
          )
            continue
          files.push({
            path,
            size: n.size ?? 0,
            modifiedAt: n.lastModified ? new Date(n.lastModified).toISOString() : '',
          })
          if (files.length > limits.dataListEntries) break
        }
        if (files.length > limits.dataListEntries) break
      }
      current()
      return {
        files: files.slice(0, limits.dataListEntries),
        truncated: files.length > limits.dataListEntries,
      }
    }
    return {
      allows: (path: string) => scope.allows(path),
      list,
      read: async (path: string) => {
        if (!scope.allows(path)) throw new CapabilityError('denied')
        current()
        const signal = deadline(input)
        await this.online(signal)
        const dir = posix.dirname(path)
        const node = (await this.directory(dir === '.' ? '' : dir, signal)).find(
          (n) => n.name === posix.basename(path),
        )
        if (!node || node.type !== 'file') throw new CapabilityError('not-found')
        if ((node.size ?? 0) > limits.dataFileBytes) throw new CapabilityError('too-large')
        const bytes = await this.bytes(path, limits.dataFileBytes, signal)
        current()
        if (bytes.includes(0)) throw new CapabilityError('invalid')
        return { path, content: utf8(bytes), hash: sha256(bytes) }
      },
      write: async () => {
        current()
        await this.online(input)
        throw new CapabilityError('read-only')
      },
      watch: (notify: (paths: string[]) => void) => {
        let stopped = false
        return {
          stop: () => {
            stopped = true
          },
          refresh: async () => {
            if (stopped) return
            try {
              const { files } = await list()
              if (!stopped) notify(files.map((f) => f.path))
            } catch {
              /* Offline content stays in memory. */
            }
          },
        }
      },
    }
  }
}
