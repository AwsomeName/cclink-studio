import * as zlib from 'node:zlib'
import { pack, extract } from 'tar-stream'
import { createHash } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, mkdir, open, realpath, unlink } from 'node:fs/promises'
import { basename, join, dirname } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { Entry } from './inventory'
import type { Job, Worker } from './job'
import type { DiskBudget } from './disk-budget'
import { DriveError } from './errors'
import { stamp } from './upload'

export async function supportsArchive(codec: Partial<typeof zlib> = zlib) {
  try {
    const sample = Buffer.from('CCLink Studio Zstd')
    if (!codec.createZstdCompress || !codec.createZstdDecompress) return false
    const chunks: Buffer[] = []
    await pipeline(
      Readable.from([sample]),
      codec.createZstdCompress(),
      codec.createZstdDecompress(),
      async (source) => {
        for await (const chunk of source) chunks.push(Buffer.from(chunk))
      },
    )
    return Buffer.concat(chunks).equals(sample)
  } catch {
    return false
  }
}
export const archiveAvailable = supportsArchive()
export function stagePath(directory: string, j: Job) {
  return join(directory, 'staging', j.taskId + '.tar.zst')
}
function identity(s: BigIntStats) {
  return [s.dev, s.ino, s.birthtimeNs].join(':')
}
async function owned(path: string, id: string) {
  const s = await lstat(path, { bigint: true })
  if (!s.isFile() || s.nlink !== 1n || identity(s) !== id || (await realpath(path)) !== path)
    throw new DriveError('archive_invalid')
  return s
}
export async function cleanStage(directory: string, j: Job) {
  if (!j.stageId) return
  const path = stagePath(directory, j)
  try {
    await owned(path, j.stageId)
    await unlink(path)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
}
function* manifest(entries: Entry[]) {
  for (const e of entries) yield Buffer.from(JSON.stringify(e) + '\n')
}
function manifestInfo(entries: Entry[], root: string) {
  let size = 0
  const hash = createHash('sha256')
  for (const line of manifest(entries)) {
    size += line.length
    hash.update(line)
  }
  const name =
    basename(root) === '.cclink-manifest.jsonl'
      ? '.cclink-manifest-1.jsonl'
      : '.cclink-manifest.jsonl'
  return { name, size, sha256: hash.digest('hex') }
}
function entryName(root: string, e: Entry) {
  return basename(root) + (e.path ? '/' + e.path : '') + (e.directory ? '/' : '')
}
async function stream(path: string, expected?: string) {
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const s = await fd.stat({ bigint: true })
    if (!s.isFile() || (expected && stamp(s) !== expected) || (await realpath(path)) !== path)
      throw new DriveError('source_changed')
    return fd.createReadStream()
  } catch (e) {
    await fd.close()
    throw e
  }
}
export async function verifyArchive(
  path: string,
  root: string,
  entries: Entry[],
  signal: AbortSignal,
) {
  const meta = manifestInfo(entries, root)
  const out = extract()
  let count = 0
  out.on('entry', (header, input, next) => {
    const entry = entries[count++]
    const name = entry ? entryName(root, entry) : meta.name
    const expected = entry ?? meta
    const hash = createHash('sha256')
    input.on('data', (chunk) => hash.update(chunk))
    input.once('error', next)
    input.once('end', () => {
      if (
        count > entries.length + 1 ||
        header.name !== name ||
        header.size !== expected.size ||
        header.type !== (entry?.directory ? 'directory' : 'file') ||
        (!entry?.directory && hash.digest('hex') !== expected.sha256)
      )
        return next(new DriveError('archive_invalid'))
      next()
    })
  })
  try {
    await pipeline(await stream(path), zlib.createZstdDecompress(), out, { signal })
  } catch {
    throw new DriveError('archive_invalid')
  }
  if (count !== entries.length + 1) throw new DriveError('archive_invalid')
}
export async function stage(w: Worker, entries: Entry[], directory: string, budget: DiskBudget) {
  if (!(await archiveAvailable)) throw new DriveError('archive_unavailable')
  const j = w.current()
  const path = stagePath(directory, j),
    dir = dirname(path)
  await mkdir(dir, { mode: 0o700, recursive: true })
  if ((await realpath(dir)) !== dir) throw new DriveError('archive_invalid')
  if (j.stageStamp) {
    const s = await owned(path, j.stageId!)
    if (j.stageStamp !== stamp(s)) throw new DriveError('archive_invalid')
    await verifyArchive(path, j.localPath, entries, w.signal)
    return path
  }
  if (j.stageId) await cleanStage(directory, j)
  const meta = manifestInfo(entries, j.localPath)
  const bound =
    BigInt(j.size) +
    BigInt(meta.size) +
    entries.reduce(
      (n, e) => n + 8192n + BigInt(Buffer.byteLength(entryName(j.localPath, e)) * 2),
      0n,
    )
  const dev = String((await lstat(dir, { bigint: true })).dev)
  await budget.reserve(j.taskId, dir, dev, bound + bound / 32n + 1048576n, w.current)
  const fd = await open(path, 'wx', 0o600)
  const id = identity(await fd.stat({ bigint: true }))
  try {
    w.save({ stageId: id })
    const tar = pack()
    const output = pipeline(tar, zlib.createZstdCompress(), fd.createWriteStream(), {
      signal: w.signal,
    })
    void output.catch(() => {})
    try {
      for (const entry of entries) {
        w.signal.throwIfAborted()
        const name = entryName(j.localPath, entry)
        if (entry.directory)
          await new Promise<void>((resolve, reject) =>
            tar.entry({ name, type: 'directory', size: 0 }, (e) => (e ? reject(e) : resolve())),
          )
        else
          await pipeline(
            await stream(join(j.localPath, entry.path), entry.stamp),
            tar.entry({ name, type: 'file', size: entry.size }),
            { signal: w.signal },
          )
      }
      await pipeline(
        Readable.from(manifest(entries)),
        tar.entry({ name: meta.name, type: 'file', size: meta.size }),
        { signal: w.signal },
      )
      tar.finalize()
      await output
    } catch (e) {
      tar.destroy()
      await output.catch(() => {})
      throw e
    }
    const s = await owned(path, id)
    await verifyArchive(path, j.localPath, entries, w.signal)
    if (stamp(await owned(path, id)) !== stamp(s)) throw new DriveError('archive_invalid')
    w.save({ stageStamp: stamp(s), size: Number(s.size) })
    return path
  } catch (e) {
    await fd.close()
    await cleanStage(directory, { ...j, stageId: id })
    throw e
  } finally {
    await fd.close()
    budget.release(j.taskId)
  }
}
