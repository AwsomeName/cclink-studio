import { constants, lstatSync } from 'node:fs'
import { lstat, readdir, realpath, open } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { FileService } from '../fs/file-service'
import { DriveError } from './errors'
import { digest, stamp } from './upload'

export type Entry = {
  path: string
  directory: boolean
  size: number
  stamp: string
  sha256?: string
}
export function identity(entries: Entry[], content = false) {
  const h = createHash('sha256')
  for (const e of entries) h.update(JSON.stringify(content ? e : [e.path, e.stamp, e.directory]))
  return h.digest('hex')
}
export async function inventory(
  root: string,
  files: FileService,
  signal?: AbortSignal,
  hash = false,
) {
  const entries: Entry[] = []
  let size = 0
  const device = (await lstat(root, { bigint: true })).dev
  async function visit(path: string) {
    signal?.throwIfAborted()
    const full = join(root, path)
    try {
      const s = await lstat(full, { bigint: true })
      if (
        s.dev !== device ||
        (!s.isFile() && !s.isDirectory()) ||
        (await realpath(full)) !== full ||
        (await files.assertMachineBrowsable?.(full)) !== full
      )
        throw new DriveError('unsafe_item')
      const entry: Entry = {
        path,
        directory: s.isDirectory(),
        size: s.isFile() ? Number(s.size) : 0,
        stamp: stamp(s),
      }
      entries.push(entry)
      size += entry.size
      if (!Number.isSafeInteger(size)) throw new DriveError('unsafe_item')
      if (entry.directory) {
        for (const name of (await readdir(full)).sort()) {
          if (/[\\\ufffd]/.test(name)) throw new DriveError('unsafe_item')
          await visit(path ? path + '/' + name : name)
        }
      } else if (hash) {
        const fd = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW)
        try {
          if (stamp(await fd.stat({ bigint: true })) !== entry.stamp)
            throw new DriveError('source_changed')
          entry.sha256 = await digest(fd, entry.size, signal!, 'sha256')
        } finally {
          await fd.close()
        }
      }
      if (stamp(await lstat(full, { bigint: true })) !== entry.stamp)
        throw new DriveError('source_changed')
    } catch (e) {
      if (e instanceof DriveError && e.item !== undefined) throw e
      const error = e instanceof DriveError ? e : new DriveError('unsafe_item')
      error.item = path || '.'
      throw error
    }
  }
  await visit('')
  if (!entries[0].directory) throw new DriveError('source_changed')
  return { entries, size, inventory: identity(entries) }
}
export function guardTree(root: string, entries: Entry[]) {
  for (const e of entries)
    if (stamp(lstatSync(join(root, e.path), { bigint: true })) !== e.stamp)
      throw new DriveError('source_changed')
}
export async function metadataRisk(root: string, entries: Entry[], signal: AbortSignal) {
  if (process.platform !== 'darwin') return false
  for (let i = 0; i < entries.length; i += 64) {
    signal.throwIfAborted()
    try {
      const result = await promisify(execFile)(
        '/usr/bin/xattr',
        ['-s', ...entries.slice(i, i + 64).map((e) => join(root, e.path))],
        { signal },
      )
      if (result.stdout.trim() || result.stderr.trim()) return true
    } catch {
      return true
    }
  }
  return false
}
