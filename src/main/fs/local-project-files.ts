import { constants, realpathSync, watch, type BigIntStats } from 'node:fs'
import { lstat, open, realpath, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { ProjectFileError } from '../../shared/project-file-error'
import { check, checkRelative } from '../../shared/project-remote-read'
import { workspaceDirectoryIdentity } from '../workspace/workspace-output'
import type { FileService } from './file-service'
import { resolveProjectedSymlinkTarget } from './projected-realpath'
import { fileHash, ProjectFileSource, type ProjectFileListener } from './project-file-source'

function directoryIdentity(root: string) {
  const identity = workspaceDirectoryIdentity(root, { allowAlias: true })
  if (!identity) throw new ProjectFileError('unavailable', '项目目录不可用')
  return identity
}
export function projectKey(root: string) {
  return fileHash(directoryIdentity(root))
}
export function projectRef(path: string, assertActivation: () => void = () => {}) {
  const identity = directoryIdentity(path)
  const root = realpathSync.native(path)
  const assertCurrent = () => {
    assertActivation()
    if (
      directoryIdentity(root) !== identity ||
      (path !== root && directoryIdentity(path) !== identity)
    )
      throw new ProjectFileError('stale')
  }
  assertCurrent()
  return {
    ref: { kind: 'local' as const, path },
    root,
    key: fileHash(identity),
    assertCurrent,
    assertActivation,
  }
}
export async function fence(target: string) {
  if ((await resolveProjectedSymlinkTarget(target)) !== resolve(target))
    throw new ProjectFileError('denied')
}
function same(a: BigIntStats, b: BigIntStats) {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs &&
    a.size === b.size &&
    a.nlink === b.nlink
  )
}
function checkFile(stat: BigIntStats, max: number) {
  if (!stat.isFile() || stat.nlink !== 1n)
    throw new ProjectFileError('denied', '只允许无链接的普通文件')
  if (stat.size > max) throw new ProjectFileError('too-large')
}

// Pin the opened inode, bound the read even for a growing file, then check the name again.
export async function readRegular(
  path: string,
  max: number,
  guard: () => void = () => {},
  beforeRead = guard,
) {
  const stat = await lstat(path, { bigint: true })
  guard()
  checkFile(stat, max)
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    guard()
    const opened = await file.stat({ bigint: true })
    guard()
    if (!same(stat, opened) || (await realpath(path)) !== path)
      throw new ProjectFileError('conflict', 'changing')
    beforeRead()
    const bytes = Buffer.alloc(Number(stat.size))
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
      guard()
      if (!bytesRead) throw new ProjectFileError('conflict', 'changing')
      offset += bytesRead
    }
    const after = await lstat(path, { bigint: true })
    guard()
    if (!same(stat, after) || (await realpath(path)) !== path)
      throw new ProjectFileError('conflict', 'changing')
    guard()
    return bytes
  } finally {
    await file.close()
  }
}

function info(stat: BigIntStats) {
  return {
    size: Number(stat.size),
    lastModified: Number(stat.mtimeMs),
    version: [stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs, stat.size, stat.nlink].join('/'),
  }
}

class StrictDirectoryFiles extends ProjectFileSource {
  protected readonly versioned = true
  constructor(
    readonly project: ReturnType<typeof projectRef>,
    private files?: FileService,
  ) {
    super()
  }
  // Keep cancellation and activation checks at every await. Pin the physical
  // root at operation boundaries and again before reading the opened inode.
  protected checkActive(signal: AbortSignal) {
    check(signal)
    this.project.assertActivation()
  }
  protected absolute(path: string) {
    if (!path) return this.project.root
    checkRelative(path)
    return join(this.project.root, path)
  }
  private async authorize(full: string, signal: AbortSignal, dir = false) {
    await fence(full)
    this.checkActive(signal)
    const files = this.files
    if (files) {
      await files.withAccess(
        {
          trustedWorkspace: { kind: 'local', rootPath: this.project.root },
          assertCurrent: () => this.guard(signal),
        },
        () => (dir ? files.assertReadableDirectory(full) : files.assertReadableFile(full)),
      )
      this.checkActive(signal)
    }
  }
  async access(input: AbortSignal) {
    this.scope(input)
    return {
      online: true,
      canList: true,
      canReadText: true,
      canReadBinary: true,
      canWrite: true,
      canUseAgent: true,
    }
  }
  async list(dir: string, input: AbortSignal) {
    const signal = this.scope(input)
    const full = this.absolute(dir)
    await this.authorize(full, signal, true)
    this.guard(signal)
    const before = await lstat(full, { bigint: true })
    this.checkActive(signal)
    if (!before.isDirectory()) throw new ProjectFileError('denied')
    const entries = await readdir(full, { withFileTypes: true })
    this.checkActive(signal)
    const after = await lstat(full, { bigint: true })
    this.checkActive(signal)
    if (!same(before, after)) throw new ProjectFileError('conflict')
    await fence(full)
    this.guard(signal)
    const directoryVersion = info(before).version
    return entries.map((entry) => ({
      name: entry.name,
      type: entry.isDirectory() ? ('directory' as const) : ('file' as const),
      linked: !entry.isFile() && !entry.isDirectory(),
      directoryVersion,
    }))
  }
  async stat(path: string, input: AbortSignal) {
    const signal = this.scope(input)
    const full = this.absolute(path)
    try {
      await this.authorize(full, signal)
      this.checkActive(signal)
      const stat = await lstat(full, { bigint: true })
      this.guard(signal)
      checkFile(stat, Infinity)
      return info(stat)
    } catch (e) {
      this.guard(signal)
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw e
    }
  }
  async readBytes(path: string, maxBytes: number, input: AbortSignal) {
    const signal = this.scope(input)
    const full = this.absolute(path)
    await this.authorize(full, signal)
    this.checkActive(signal)
    const bytes = await readRegular(
      full,
      maxBytes,
      () => this.checkActive(signal),
      () => this.guard(signal),
    )
    this.guard(signal)
    return bytes
  }
  subscribe(dir: string, listener: ProjectFileListener) {
    const signal = this.scope(this.lifetime.signal)
    const full = this.absolute(dir)
    if (realpathSync.native(full) !== full) throw new ProjectFileError('denied')
    const watcher = watch(full, { recursive: true, persistent: false, signal }, (_, name) =>
      listener(false, name?.toString()),
    )
    watcher.on('error', () => {
      watcher.close()
      listener(false, undefined, true)
    })
    return () => watcher.close()
  }
}

export class LocalProjectFiles extends StrictDirectoryFiles {
  constructor(project: ReturnType<typeof projectRef>, files: FileService) {
    super(project, files)
  }
}

// Recovery journals and trust archives are private host directories outside
// the workspace. Keep the same no-link, pinned-inode reader for those copies.
export async function privateDirectoryFiles(dir: string) {
  await fence(dir)
  const stat = await lstat(dir)
  if (!stat.isDirectory()) throw new ProjectFileError('denied')
  return new StrictDirectoryFiles(projectRef(dir))
}
