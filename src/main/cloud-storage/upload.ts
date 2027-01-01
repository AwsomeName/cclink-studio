import { createHash } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises'
import { match, sameContent } from './conflicts'
import { siblings } from './directories'
import type { Job, Worker } from './job'
import { DriveError } from './errors'
import type { UploadSessions } from './sessions'
export const chunkSize = 16 * 1024 * 1024
export function stamp(s: BigIntStats) {
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':')
}
export async function inspect(path: string) {
  const s = await lstat(path, { bigint: true }).catch(() => undefined)
  if (!s?.isFile() || s.size > Number.MAX_SAFE_INTEGER || (await realpath(path)) !== path)
    throw new DriveError('source_changed')
  return { size: Number(s.size), stamp: stamp(s) }
}
async function read(handle: FileHandle, offset: number, count: number) {
  const chunk = new Uint8Array(count)
  let pos = 0
  while (pos < count) {
    const { bytesRead } = await handle.read(chunk, pos, count - pos, offset + pos)
    if (!bytesRead) throw new DriveError('source_changed')
    pos += bytesRead
  }
  return chunk
}
export async function digest(
  handle: FileHandle,
  size: number,
  signal: AbortSignal,
  algorithm = 'md5',
) {
  const hash = createHash(algorithm)
  for (let pos = 0; pos < size; pos += chunkSize) {
    signal.throwIfAborted()
    hash.update(await read(handle, pos, Math.min(chunkSize, size - pos)))
  }
  return hash.digest('hex')
}
async function check(handle: FileHandle, j: Job) {
  if (
    stamp(await handle.stat({ bigint: true })) !== j.stamp ||
    (await inspect(j.localPath)).stamp !== j.stamp
  )
    throw new DriveError('source_changed')
}
async function verify(w: Worker, handle: FileHandle, sessions: UploadSessions) {
  const j = w.save({ state: 'verifying', committed: true, offset: w.current().size })
  await sessions.remove(j.credentialRef)
  w.save({ credentialRef: undefined })
  const f = await w.use((p) => p.stat(j.fileId!))
  if (!sameContent(f, j))
    throw new DriveError(f.md5Checksum && f.md5Checksum !== j.md5 ? 'checksum' : 'uncertain')
  const names = await w.use((p) => siblings(p, j.folderId, j.name))
  if (names.length !== 1 || names[0].id !== f.id || names[0].version !== f.version)
    throw new DriveError('conflict', names.slice(0, 100))
  await check(handle, j)
  if ((await digest(handle, j.size, w.signal)) !== j.md5) throw new DriveError('source_changed')
  await check(handle, j)
  if (j.version && j.version !== f.version) throw new DriveError('conflict')
  w.save({
    state: 'verifying',
    verifiedAt: Date.now(),
    verified: true,
    version: f.version,
    committing: false,
  })
}
async function transmit(w: Worker, handle: FileHandle, sessions: UploadSessions) {
  let j = w.current()
  if (j.committed) return await verify(w, handle, sessions)
  const remote = await w.use((p) => match(p, j.folderId, j.name, 'update'))
  if (remote?.file?.id === j.fileId && remote?.file?.version !== j.previous && j.committing)
    return await verify(w, handle, sessions)
  if (
    remote?.file?.id !== (j.previous ? j.fileId : undefined) ||
    remote?.file?.version !== j.previous
  )
    throw new DriveError('conflict', remote?.file ? [remote.file] : [])
  let uri = sessions.read(j)
  let offset = 0
  if (uri) {
    try {
      const result = await w.use((p) => p.send(uri!, j.size, 0))
      if (result === 'complete') return await verify(w, handle, sessions)
      offset = result
    } catch (e) {
      if (!(e instanceof DriveError && e.code === 'session_expired')) throw e
      await sessions.remove(j.credentialRef)
      w.save({ credentialRef: undefined })
      uri = undefined
    }
  }
  if (!uri) {
    if (j.committing) throw new DriveError('uncertain')
    if (!j.fileId) j = w.save({ fileId: await w.use((p) => p.allocate()) })
    await check(handle, j)
    uri = await w.use((p) => p.initiate(j.folderId, j.name, j.fileId!, j.size, !!j.previous))
    await sessions.bind(w, uri)
  }
  w.save({
    state: 'running',
    offset,
    committing: false,
    restarted: offset < j.offset ? j.offset - offset : j.restarted,
  })
  let stalls = 0
  for (;;) {
    await check(handle, j)
    const chunk = await read(handle, offset, Math.min(j.size - offset, chunkSize))
    await check(handle, j)
    if (offset + chunk.length === j.size) {
      if (j.previous) {
        const latest = await w.use((p) => match(p, j.folderId, j.name, 'update'))
        if (latest?.file?.id !== j.fileId || latest?.file?.version !== j.previous)
          throw new DriveError('conflict', latest?.file ? [latest.file] : [])
        await check(handle, j)
      }
      w.save({ committing: true })
    }
    const next = await w.use((p) => p.send(uri!, j.size, offset, chunk))
    if (next === 'complete') return await verify(w, handle, sessions)
    w.save({ offset: next, committing: false })
    if (next <= offset || next === j.size) {
      if (++stalls >= 2) throw new DriveError('rate')
    } else stalls = 0
    offset = next
  }
}
export async function upload(w: Worker, sessions: UploadSessions) {
  const j = w.current()
  const handle = await open(j.localPath, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => {
    throw new DriveError('source_changed')
  })
  try {
    await check(handle, j)
    const md5 = await digest(handle, j.size, w.signal)
    await check(handle, j)
    if (j.md5 && j.md5 !== md5) throw new DriveError('source_changed')
    w.save({ md5 })
    try {
      await transmit(w, handle, sessions)
    } catch (e) {
      const latest = w.current()
      if (
        latest.fileId &&
        !latest.committed &&
        ((e instanceof DriveError && e.code === 'uncertain') || latest.committing)
      ) {
        const remote = await w.use((p) => p.stat(latest.fileId!)).catch(() => undefined)
        if (remote && remote.version !== latest.previous && sameContent(remote, latest))
          return await verify(w, handle, sessions)
      }
      throw e
    }
  } finally {
    await handle.close()
  }
}
