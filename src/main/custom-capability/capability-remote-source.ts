import { posix } from 'node:path'
import { deadline, check } from '../../shared/project-remote-read'
import type { RemoteProjectFiles } from '../fs/remote-project-files'
import { CapabilityError } from '../../shared/custom-capability/capability-bridge'
import {
  CAPABILITY_LIMITS as limits,
  capabilityId,
  matchesDataRule,
  type DataRule,
} from '../../shared/custom-capability/capability-schema'
import { readCapabilityGroup, sha256, utf8 } from './capability-definition'
import { DataScope } from './capability-data-access'
import type { CapabilityWorkspaceSource } from './capability-source'

const parent = '.cclink-studio/capabilities'

export class RemoteCapabilitySource implements CapabilityWorkspaceSource {
  readonly project
  constructor(readonly source: RemoteProjectFiles) {
    this.project = source.project
  }
  subscribe(id: string, listener: (offline?: boolean) => void) {
    return this.source.subscribe(id, listener)
  }
  async access(signal: AbortSignal) {
    const access = await this.source.access(signal)
    if (access.online) check(signal)
    this.project.assertCurrent()
    if (access.online && (!access.canList || !access.canReadText))
      throw new CapabilityError('denied', access.reason)
    return {
      ...access,
      canWriteData: false,
      canWriteDefinition: false,
      reason: access.online ? '远程项目暂不支持写入' : access.reason,
    }
  }
  private async online(signal: AbortSignal) {
    const access = await this.access(signal)
    this.project.assertCurrent()
    if (!access.online) throw new CapabilityError('unavailable', access.reason)
    check(signal)
    return access
  }
  async exists(id: string, input: AbortSignal) {
    const signal = deadline(input)
    await this.online(signal)
    return (await this.source.directory(parent, signal)).some((n) => n.name === id)
  }
  async listIds(input: AbortSignal) {
    const signal = deadline(input)
    await this.online(signal)
    return (await this.source.directory(parent, signal))
      .filter((n) => n.type === 'directory' && capabilityId.safeParse(n.name).success)
      .map((n) => n.name)
  }

  readManifest(id: string, input: AbortSignal) {
    return this.source.readBytes(
      parent + '/' + capabilityId.parse(id) + '/capability.json',
      limits.manifestBytes,
      input,
    )
  }
  async readDefinition(id: string, input: AbortSignal) {
    const signal = deadline(input)
    const access = await this.online(signal)
    const base = parent + '/' + capabilityId.parse(id)
    // ADR 0105 allows one fresh attempt on drift, never mixing the two sets.
    for (let attempt = 0; ; attempt++) {
      check(signal)
      this.project.assertCurrent()
      try {
        return await readCapabilityGroup(this.source, base, signal, access.canReadBinary)
      } catch (error) {
        if (attempt || !(error instanceof CapabilityError && error.code === 'conflict')) throw error
      }
    }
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
        for (const n of await this.source.directory(dir === '.' ? '' : dir, signal)) {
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
        const node = (await this.source.directory(dir === '.' ? '' : dir, signal)).find(
          (n) => n.name === posix.basename(path),
        )
        if (!node || node.type !== 'file') throw new CapabilityError('not-found')
        if ((node.size ?? 0) > limits.dataFileBytes) throw new CapabilityError('too-large')
        const bytes = await this.source.readBytes(path, limits.dataFileBytes, signal)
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
