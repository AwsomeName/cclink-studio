import { constants, linkSync } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { createHash, type Hash } from 'node:crypto'
import type { Job, Worker } from './job'
import type { DiskBudget } from './disk-budget'
import {
  checkDownload,
  cleanPart,
  entry,
  identity,
  ownPart,
  part,
  validateTarget,
} from './download-target'
import { DriveError } from './errors'
import { digest, stamp } from './upload'

const block = 4 * 1024 * 1024
async function version(w: Worker) {
  const job = w.current()
  const f = await w.use((p) => p.stat(job.fileId!))
  checkDownload(f, job)
}
async function reserve(w: Worker, budget: DiskBudget) {
  const j = w.current()
  await validateTarget(j)
  await budget.reserve(j.taskId, j.ancestor!, j.volume!, BigInt(j.size - j.offset), w.current)
}
async function checksum(w: Worker, file: FileHandle) {
  const j = w.current()
  const before = await file.stat({ bigint: true })
  if (!before.isFile() || before.size !== BigInt(j.size)) throw new DriveError('conflict')
  if (!j.md5 && !j.sha256) throw new DriveError('no_digest')
  if (j.sha256 && (await digest(file, j.size, w.signal, 'sha256')) !== j.sha256.toLowerCase())
    throw new DriveError('checksum')
  if (j.md5 && (await digest(file, j.size, w.signal)) !== j.md5.toLowerCase())
    throw new DriveError('checksum')
  if (stamp(before) !== stamp(await file.stat({ bigint: true })))
    throw new DriveError('volume_changed')
  return before
}
async function existing(w: Worker) {
  const j = w.current()
  const found = await entry(j.localPath)
  if (!found) return false
  if (!found.isFile() || found.size !== BigInt(j.size) || (!j.md5 && !j.sha256))
    throw new DriveError('conflict')
  const file = await open(j.localPath, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const valid = await checksum(w, file).catch(() => {
      throw new DriveError('conflict')
    })
    await version(w)
    w.current()
    if (j.partId) await cleanPart(j)
    const final = await entry(j.localPath)
    if (
      !final ||
      identity(valid) !== identity(final) ||
      valid.mtimeNs !== final.mtimeNs ||
      valid.size !== final.size
    )
      throw new DriveError('volume_changed')
    w.save({
      state: 'done',
      committed: true,
      verified: true,
      stamp: stamp(final),
      partId: undefined,
      offset: j.size,
      message: '已复用本机同内容文件',
    })
    return true
  } finally {
    await file.close()
  }
}
async function restore(w: Worker, file: FileHandle) {
  const j = w.current()
  const s = await ownPart(j, file)
  const hash = createHash('sha256')
  if (s.size < BigInt(j.offset)) throw new DriveError('volume_changed')
  for (let n = 0; n < j.offset; ) {
    w.current()
    const bytes = Buffer.alloc(Math.min(block, j.offset - n))
    const { bytesRead } = await file.read(bytes, 0, bytes.length, n)
    if (!bytesRead) throw new DriveError('volume_changed')
    hash.update(bytes.subarray(0, bytesRead))
    n += bytesRead
  }
  if (j.offset && hash.copy().digest('hex') !== j.prefixHash) throw new DriveError('volume_changed')
  w.current()
  if (s.size > BigInt(j.offset)) await file.truncate(j.offset)
  return hash
}
export function validRange(response: Response, j: Pick<Job, 'offset' | 'size'>) {
  const length = response.headers.get('content-length')
  const coding = response.headers.get('content-encoding')
  if (
    (coding && coding.toLowerCase() !== 'identity') ||
    (length !== null && length !== String(j.size - j.offset))
  )
    return false
  if (response.status === 200) return j.offset === 0 && !response.headers.has('content-range')
  return (
    response.status === 206 &&
    response.headers.get('content-range') ===
      'bytes ' + j.offset + '-' + (j.size - 1) + '/' + j.size
  )
}
async function stream(w: Worker, budget: DiskBudget, file: FileHandle, hash: Hash) {
  const job = w.current()
  if (job.offset === job.size) return
  for (let attempt = 0; attempt < 2; attempt++) {
    await version(w)
    await reserve(w, budget)
    const j = w.save({ state: 'running' })
    const response = await w
      .use((p) => p.media(j.fileId!, j.offset))
      .catch((e) => {
        if (e instanceof DriveError && e.code === 'range_end') return undefined
        throw e
      })
    if (!response || (j.offset && response.status === 200)) {
      await response?.body?.cancel()
      await version(w)
      if (!j.offset || attempt) throw new DriveError('range')
      await ownPart(j, file)
      // Reset the checkpoint before truncation. The next pass reserves the full
      // length after the old prefix has been freed, never counting it twice.
      w.save({ offset: 0, prefixHash: undefined, restarted: j.offset })
      await file.truncate(0)
      hash = createHash('sha256')
      continue
    }
    if (!response.body || !validRange(response, j)) {
      await response.body?.cancel()
      throw new DriveError('range')
    }
    const reader = response.body.getReader()
    const cancel = () => {
      void reader.cancel().catch(() => {})
    }
    w.signal.addEventListener('abort', cancel, { once: true })
    let pos = j.offset
    let flushed = j.offset
    try {
      for (;;) {
        const { done, value } = await reader.read().catch(() => {
          throw new DriveError('offline')
        })
        if (done) break
        if (pos + value.length > j.size) throw new DriveError('range')
        if (pos === flushed) {
          await ownPart(j, file)
          await reserve(w, budget)
        }
        for (let n = 0; n < value.length; ) {
          w.current()
          const { bytesWritten } = await file.write(value, n, value.length - n, pos)
          if (!bytesWritten) throw new DriveError('no_space')
          n += bytesWritten
          pos += bytesWritten
        }
        hash.update(value)
        if (pos - flushed >= block || pos === j.size) {
          await file.sync()
          const actual = await ownPart(j, file)
          if (actual.size !== BigInt(pos)) throw new DriveError('volume_changed')
          w.save({ offset: pos, prefixHash: hash.copy().digest('hex') })
          flushed = pos
        }
      }
      if (pos !== j.size) throw new DriveError('offline')
      return
    } finally {
      w.signal.removeEventListener('abort', cancel)
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  }
}
export async function download(w: Worker, budget: DiskBudget) {
  await version(w)
  const start = w.current()
  await budget.reserve(
    start.taskId,
    start.ancestor!,
    start.volume!,
    BigInt(start.size - start.offset),
    w.current,
  )
  const j = w.save(await validateTarget(start, true, w.current))
  if (await existing(w)) return
  if (j.committed) throw new DriveError('volume_changed')
  await reserve(w, budget)
  const path = part(j)
  if (j.partId) await ownPart(j)
  w.current()
  const file = await open(
    path,
    constants.O_RDWR | constants.O_NOFOLLOW | (j.partId ? 0 : constants.O_CREAT | constants.O_EXCL),
    0o600,
  )
  try {
    if (!j.partId) {
      const partId = identity(await file.stat({ bigint: true }))
      try {
        w.save({ partId })
      } catch (e) {
        await cleanPart({ ...j, partId })
        throw e
      }
    }
    const hash = await restore(w, file)
    await stream(w, budget, file, hash)
    await file.sync()
    const final = w.save({ state: 'verifying' })
    const verified = await checksum(w, file).catch(async (e) => {
      if (e instanceof DriveError && e.code === 'checksum') {
        // Retrying an already complete but corrupt prefix would never fetch new bytes.
        await ownPart(final, file)
        w.save({ offset: 0, prefixHash: undefined, restarted: final.size })
        await file.truncate(0)
      }
      throw e
    })
    await version(w)
    await reserve(w, budget)
    if (stamp(verified) !== stamp(await ownPart(final, file)))
      throw new DriveError('volume_changed')
    // No yield between the final cancellation check and the no-clobber publication.
    w.current()
    linkSync(path, j.localPath)
    w.save({ committed: true })
    await cleanPart(w.current())
    const target = await entry(j.localPath)
    if (!target || identity(target) !== final.partId) throw new DriveError('volume_changed')
    w.save({ state: 'done', stamp: stamp(target), partId: undefined, verified: true })
  } finally {
    await file.close()
  }
}
