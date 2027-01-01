import { lstat, realpath, readdir, mkdir, unlink, type FileHandle } from 'node:fs/promises'
import { dirname, join, resolve, relative, sep, isAbsolute } from 'node:path'
import type { BigIntStats } from 'node:fs'
import type { FileService, FileAccessContext } from '../fs/file-service'
import { resolveProjectedSymlinkTarget } from '../fs/projected-realpath'
import type { Job } from './job'
import type { CloudFile } from '../../shared/cloud-storage'
import { DriveError } from './errors'

export function checkName(name: string) {
  if (
    !name ||
    /[\\/\x00-\x1f:]/.test(name) ||
    name === '.' ||
    name === '..' ||
    Buffer.byteLength(name) > 255
  )
    throw new DriveError('conflict')
}
export function checkDownload(f: CloudFile, j?: Job) {
  if (
    f.trashed ||
    f.mimeType.startsWith('application/vnd.google-apps.') ||
    !f.capabilities?.canDownload ||
    !f.version ||
    !f.size ||
    !Number.isSafeInteger(Number(f.size))
  )
    throw new DriveError('unsupported')
  checkName(f.name)
  if (
    j &&
    (j.version !== f.version ||
      j.fileId !== f.id ||
      j.size !== Number(f.size) ||
      j.md5 !== f.md5Checksum ||
      j.sha256 !== f.sha256Checksum)
  )
    throw new DriveError('conflict')
}
export const identity = (s: BigIntStats) => [s.dev, s.ino, s.birthtimeNs].join(':')
export const part = (j: Job) => join(dirname(j.localPath), '.drive-' + j.taskId + '.part')
export async function entry(path: string) {
  try {
    return await lstat(path, { bigint: true })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new DriveError('volume_changed')
  }
}
async function unique(path: string) {
  const fold = (n: string) => n.normalize('NFC').toLowerCase()
  const name = path.slice(dirname(path).length).replace(/^[/\\]/, '')
  if ((await readdir(dirname(path))).some((n) => n !== name && fold(n) === fold(name)))
    throw new DriveError('conflict')
}
export async function locateTarget(
  files: FileService | undefined,
  access: FileAccessContext,
  root: string,
  destination: string,
  name: string,
) {
  if (!files) throw new DriveError('unavailable')
  checkName(name)
  const directory = resolve(root, destination)
  const path = join(directory, name)
  if (access.rendererId !== undefined) {
    const rel = relative(root, path)
    if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel))
      throw new DriveError('workspace')
  }
  let ancestor = directory
  while (!(await entry(ancestor))) {
    if (dirname(ancestor) === ancestor) throw new DriveError('volume_changed')
    ancestor = dirname(ancestor)
  }
  const info = await entry(ancestor)
  if (
    !info?.isDirectory() ||
    (await realpath(ancestor)) !== ancestor ||
    (await resolveProjectedSymlinkTarget(path)) !== path
  )
    throw new DriveError('volume_changed')
  await files.withAccess(access, () => files.assertWritableTarget(path))
  await files.assertMachineBrowsable?.(path)
  if (directory === ancestor) await unique(path)
  return { localPath: path, ancestor, volume: String(info.dev), parentStamp: identity(info) }
}
export async function validateTarget(j: Job, create = false, check: () => void = () => {}) {
  const dir = dirname(j.localPath)
  let path = j.ancestor!
  let info = await entry(path)
  if (!info?.isDirectory() || identity(info) !== j.parentStamp || (await realpath(path)) !== path)
    throw new DriveError('volume_changed')
  const suffix = relative(path, dir)
  if (suffix) {
    if (!create || suffix === '..' || suffix.startsWith('..' + sep) || isAbsolute(suffix))
      throw new DriveError('volume_changed')
    for (const segment of suffix.split(sep)) {
      path = join(path, segment)
      await unique(path)
      if (!(await entry(path))) {
        check()
        await mkdir(path, { mode: 0o700 })
      }
      info = await entry(path)
      if (!info?.isDirectory() || String(info.dev) !== j.volume || (await realpath(path)) !== path)
        throw new DriveError('volume_changed')
    }
  }
  await unique(j.localPath)
  return { ancestor: dir, parentStamp: identity(info) }
}
export async function ownPart(j: Job, handle?: FileHandle, linked = false) {
  const info = await entry(part(j))
  if (
    !info?.isFile() ||
    (!linked && info.nlink !== 1n) ||
    String(info.dev) !== j.volume ||
    identity(info) !== j.partId ||
    (handle && identity(await handle.stat({ bigint: true })) !== j.partId)
  )
    throw new DriveError('volume_changed')
  return info
}
export async function cleanPart(j: Job) {
  if (!j.partId) return
  await validateTarget(j)
  if (!(await entry(part(j)))) return
  await ownPart(j, undefined, true)
  await unlink(part(j))
}
