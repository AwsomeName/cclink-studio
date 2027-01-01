import { lstatSync, realpathSync } from 'node:fs'
import { statfs, lstat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { FileService } from '../fs/file-service'
import { DriveError } from './errors'
import { guardTree, metadataRisk, type Entry } from './inventory'
import { siblings } from './directories'
import { sameContent } from './conflicts'
import { inspect, stamp } from './upload'
import type { Job, Worker } from './job'

export type SavedCheck = (path: string) => Promise<boolean>
export async function pendingOutcome(job: Job): Promise<Partial<Job>> {
  const found = await lstat(job.localPath, { bigint: true }).catch(() => undefined)
  const retained = found && stamp(found) === job.stamp
  return {
    state: 'needs_verification',
    reason: 'trash_uncertain',
    localTrash: retained ? 'retained' : 'unknown',
    message: retained
      ? '移动中断，原件仍在原处，不会再次移动'
      : '移动结果待核实，请检查系统废纸篓，不会再次移动',
  }
}
export async function confirmRemote(w: Worker, j: Job) {
  if (!j.verified || !j.committed || !j.fileId || !j.version || !j.md5)
    throw new DriveError('uncertain')
  const names = await w.use((p) => siblings(p, j.folderId, j.name))
  if (names.length !== 1 || names[0].id !== j.fileId || names[0].version !== j.version)
    throw new DriveError('conflict', names.slice(0, 100))
  const remote = await w.use((p) => p.stat(j.fileId!))
  if (remote.version !== j.version || !sameContent(remote, j)) throw new DriveError('conflict')
}
export async function finishUpload(
  w: Worker,
  files: FileService | undefined,
  saved: SavedCheck | undefined,
  check: () => void,
  folder?: { entries: Entry[]; verify: () => Promise<void> },
) {
  const job = w.current()
  const entries = folder?.entries
  let metadata = false
  if (job.moveToTrash) {
    const paths = entries?.map((e) => join(job.localPath, e.path)) ?? [job.localPath]
    metadata = await metadataRisk(paths, w.signal)
    if (!metadata) {
      for (const [i, path] of paths.entries()) {
        w.current()
        if (!entries?.[i].directory && !(await saved?.(path))) throw new DriveError('dirty')
      }
    }
  }
  // Scanning metadata and querying editor state may take a long time. Check
  // the remote objects afterwards, before claiming the whole directory.
  await folder?.verify()
  if (metadata) {
    w.save({ state: 'done', reason: 'metadata', message: new DriveError('metadata').message })
    return
  }
  if (!job.moveToTrash) {
    w.save({ state: 'done' })
    return
  }
  if (!files || !saved) throw new DriveError('dirty')
  if (!w.current().verified) throw new DriveError('uncertain')
  let assertUnchanged: () => void
  if (entries) assertUnchanged = () => guardTree(job.localPath, entries)
  else {
    await confirmRemote(w, job)
    if ((await inspect(job.localPath)).stamp !== job.stamp) throw new DriveError('source_changed')
    assertUnchanged = () => {
      const source = lstatSync(job.localPath, { bigint: true })
      if (
        !source.isFile() ||
        realpathSync.native(job.localPath) !== job.localPath ||
        stamp(source) !== job.stamp
      )
        throw new DriveError('source_changed')
    }
  }
  check()
  let claimed = false
  try {
    await files.trashPath({ workspacePath: job.root, targetPath: job.localPath }, () => {
      check()
      assertUnchanged()
      if (!w.current().verified || w.current().localTrash !== 'retained')
        throw new DriveError('stale')
      w.save({ state: 'trash_pending', localTrash: 'pending' })
      claimed = true
    })
    if (!claimed) throw new DriveError('unavailable')
  } catch (e) {
    if (!claimed) throw e
    const outcome = await pendingOutcome(job)
    w.save(
      outcome.localTrash === 'retained'
        ? {
            ...outcome,
            reason: 'trash_failed',
            message: '已上传，本地保留。可重新核验后再移入废纸篓',
          }
        : outcome,
    )
    return
  }
  const disk = await statfs(dirname(job.localPath), { bigint: true }).catch(() => undefined)
  w.save({
    state: 'done',
    localTrash: 'moved',
    observedFreeBytes: disk ? String(disk.bavail * disk.bsize) : undefined,
    message: '已移入本机废纸篓，仍可能占用磁盘空间',
  })
}
