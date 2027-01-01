import { createHash } from 'node:crypto'
import { lstat, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { ProjectFileError } from '../../shared/project-file-error'
import { check, deadline } from '../../shared/project-remote-read'
import type { ProjectRef } from '../../shared/workspace-ref'
import type { AuthorizedFileSnapshot } from './file-service'

export const fileHash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
export interface ProjectIdentity {
  ref: ProjectRef
  key: string
  assertCurrent(): void
}
export interface ProjectFileAccess {
  online: boolean
  canList: boolean
  canReadText: boolean
  canReadBinary: boolean
  canWrite: boolean
  canUseAgent: boolean
  reason?: string
}
export interface ProjectEntry {
  name: string
  type: 'file' | 'directory'
  size?: number
  lastModified?: number
  directoryVersion?: string
  linked?: boolean
}
export interface ProjectFileStat {
  size?: number
  version?: string
  lastModified?: number
}
export interface GroupFile {
  path: string
  maxBytes: number
  size?: number
}
export type GroupPlan = { files: GroupFile[]; revision?: string }
export type GroupScan = (signal: AbortSignal) => Promise<GroupPlan>
export type ProjectFileListener = (
  offline?: boolean,
  relative?: string,
  invalidated?: boolean,
) => void

const prefix = 'cclink-project-file-'
// Only reclaim private, per-read directories of exited processes. Another running
// Studio (or another user on a shared temp volume) may still be consuming a snapshot.
export async function cleanProjectSnapshots(root = tmpdir()) {
  for (const item of await readdir(root, { withFileTypes: true })) {
    const match = /^cclink-project-file-([1-9]\d*)-[a-f0-9]{64}-[a-zA-Z0-9]{6}$/.exec(item.name)
    if (!item.isDirectory() || !match) continue
    try {
      process.kill(Number(match[1]), 0)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ESRCH') continue
      const path = join(root, item.name)
      const info = await lstat(path).catch(() => undefined)
      if (!info?.isDirectory() || (process.getuid && info.uid !== process.getuid())) continue
      await rm(path, { recursive: true, force: true })
    }
  }
}

export function projectScratch(key: string, root = tmpdir()) {
  return mkdtemp(join(root, prefix + process.pid + '-' + key + '-'))
}

export abstract class ProjectFileSource {
  abstract readonly project: ProjectIdentity
  abstract access(signal: AbortSignal): Promise<ProjectFileAccess>
  abstract list(dir: string, signal: AbortSignal): Promise<ProjectEntry[]>
  abstract stat(path: string, signal: AbortSignal): Promise<ProjectFileStat | null>
  abstract readBytes(path: string, maxBytes: number, signal: AbortSignal): Promise<Buffer>
  abstract subscribe(dir: string, listener: ProjectFileListener): () => void
  protected abstract absolute(path: string): string
  protected abstract readonly versioned: boolean
  protected lifetime = new AbortController()

  protected guard(signal: AbortSignal) {
    check(signal)
    this.project.assertCurrent()
  }
  // Each stat/read guards its own physical boundary. Local workers only need
  // the activation and signal between those operations.
  protected checkActive(signal: AbortSignal) {
    this.guard(signal)
  }
  scope(signal: AbortSignal) {
    const scoped = AbortSignal.any([signal, this.lifetime.signal])
    this.guard(scoped)
    return scoped
  }
  dispose() {
    this.lifetime.abort()
  }

  // One attempt only. A caller retry must rediscover the entire set. Where
  // versions are unavailable, read every byte twice in two distinct passes.
  async readGroup(
    input: GroupFile[] | GroupScan,
    maxTotal: number,
    signal: AbortSignal,
    // Select referenced assets from the first pass. All dependencies still enter
    // the same byte budget, final comparison and directory revision check.
    dependencies?: (manifests: ReadonlyMap<string, Buffer>) => GroupFile[],
  ) {
    const cancel = new AbortController()
    const batch = this.scope(deadline(AbortSignal.any([signal, cancel.signal])))
    const guard = () => this.guard(batch)
    const scan = async () => (typeof input === 'function' ? input(batch) : { files: input })
    try {
      const plan = await scan()
      guard()
      const revision = JSON.stringify(plan)
      const files = plan.files
      const result = new Map<string, Buffer>()
      const versions = new Map<string, { version: string; size?: number }>()
      if (new Set(files.map((f) => f.path)).size !== files.length)
        throw new ProjectFileError('invalid')
      const pass = async (work: (file: GroupFile) => Promise<void>, batchFiles = files) => {
        const remaining = batchFiles.values()
        const worker = async () => {
          for (const file of remaining) {
            this.checkActive(batch)
            await work(file)
            this.checkActive(batch)
          }
        }
        await Promise.all(Array.from({ length: Math.min(batchFiles.length, 4) }, worker))
        guard()
      }
      const compare = async (file: GroupFile) => {
        const meta = await this.stat(file.path, batch)
        this.checkActive(batch)
        if (!meta?.version || (file.size !== undefined && meta.size !== file.size))
          throw new ProjectFileError('conflict')
        if ((meta.size ?? 0) > file.maxBytes) throw new ProjectFileError('too-large')
        const before = versions.get(file.path)
        if (before && (before.version !== meta.version || before.size !== meta.size))
          throw new ProjectFileError('conflict')
        versions.set(file.path, { version: meta.version, size: meta.size })
      }
      if (this.versioned) await pass(compare)
      guard()
      let total = 0
      const read = async (file: GroupFile) => {
        const bytes = await this.readBytes(file.path, file.maxBytes, batch)
        this.checkActive(batch)
        const size = versions.get(file.path)?.size ?? file.size
        if (size !== undefined && size !== bytes.length) throw new ProjectFileError('conflict')
        const first = result.get(file.path)
        if (first) {
          if (!first.equals(bytes)) throw new ProjectFileError('conflict')
        } else {
          total += bytes.length
          if (total > maxTotal) throw new ProjectFileError('too-large')
          result.set(file.path, bytes)
        }
      }
      await pass(read)
      guard()
      const extra = dependencies?.(result) ?? []
      if (extra.length) {
        if (
          new Set(extra.map((f) => f.path)).size !== extra.length ||
          extra.some((f) => result.has(f.path))
        )
          throw new ProjectFileError('invalid')
        if (this.versioned) await pass(compare, extra)
        guard()
        await pass(read, extra)
        guard()
      }
      await pass(this.versioned ? compare : read, extra.length ? [...files, ...extra] : files)
      guard()
      const after = await scan()
      guard()
      if (JSON.stringify(after) !== revision) throw new ProjectFileError('conflict')
      return result
    } finally {
      cancel.abort()
    }
  }

  async snapshot(
    path: string,
    maxBytes: number,
    input: AbortSignal,
  ): Promise<AuthorizedFileSnapshot> {
    const signal = this.scope(input)
    const originalPath = this.absolute(path)
    const bytes = await this.readBytes(path, maxBytes, signal)
    this.guard(signal)
    const hash = fileHash(bytes)
    const key = fileHash(JSON.stringify([this.project.key, path, hash]))
    const dir = await projectScratch(key)
    let removing: Promise<void> | undefined
    const release = () => {
      void cleanup().catch(() => {})
    }
    const cleanup = () => {
      signal.removeEventListener('abort', release)
      return (removing ??= rm(dir, { recursive: true, force: true }))
    }
    try {
      this.guard(signal)
      const snapshotPath = join(dir, 'source' + (extname(path).toLowerCase() || '.bin'))
      await writeFile(snapshotPath, bytes, { flag: 'wx', mode: 0o400 })
      this.guard(signal)
      signal.addEventListener('abort', release, { once: true })
      return {
        originalPath,
        snapshotPath,
        hash,
        size: bytes.length,
        cleanup,
        verifyUnchanged: async () => {
          this.guard(signal)
          const current = await this.readBytes(path, maxBytes, signal)
          this.guard(signal)
          if (removing || fileHash(current) !== hash)
            throw new ProjectFileError('conflict', 'SOURCE_CHANGED: 源文件内容已变化')
        },
      }
    } catch (e) {
      await cleanup()
      throw e
    }
  }
}
