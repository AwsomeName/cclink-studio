import { basename, dirname, join } from 'node:path'
import { driveFolder, type CloudFile } from '../../shared/cloud-storage'
import type { FileService } from '../fs/file-service'
import { stage, verifyArchive } from './archive'
import { match } from './conflicts'
import { siblings } from './directories'
import type { DiskBudget } from './disk-budget'
import { DriveError } from './errors'
import { inventory, identity, guardTree, metadataRisk, type Entry } from './inventory'
import type { Job, Worker } from './job'
import type { UploadSessions } from './sessions'
import type { StorageStore } from './store'
import { inspect, upload } from './upload'
import { confirmRemote, finishUpload, type SavedCheck } from './verification'

async function folder(
  w: Worker,
  parent: string,
  name: string,
  known?: string,
  create = false,
): Promise<CloudFile> {
  const matches = await w.use((p) => siblings(p, parent, name))
  if (matches.length > 1) throw new DriveError('conflict', matches.slice(0, 100))
  let id = matches[0]?.id
  if (!id && !known && create) {
    id = (await w.use((p) => p.createFolder(parent, name))).id
    return await folder(w, parent, name, id)
  }
  if (!id || (known && known !== id)) throw new DriveError('conflict')
  const f = await w.use((p) => p.stat(id))
  if (f.name !== name || f.mimeType !== driveFolder || !f.parents?.includes(parent) || f.trashed)
    throw new DriveError('conflict')
  return f
}

async function tree(
  w: Worker,
  entries: Entry[],
  db: StorageStore,
  sessions: UploadSessions,
  verifyOnly = false,
) {
  const j = w.current()
  const dirs = new Map<string, string>()
  let confirmed = 0,
    verified = 0,
    skipped = 0
  for (const [index, e] of entries.entries()) {
    w.current()
    const parent = index ? dirs.get(dirname(e.path) === '.' ? '' : dirname(e.path))! : j.folderId
    const name = index ? basename(e.path) : j.name
    const item = db.item(j.taskId, index)
    const counts = () => ({
      total: entries.length,
      verified,
      skipped,
      failed: 0,
      current: e.path || j.name,
    })
    if (e.directory) {
      const pinned = item.remote ?? (index ? undefined : j.fileId)
      if (verifyOnly && !pinned) throw new DriveError('uncertain')
      if (!index && !pinned && (await w.use((p) => siblings(p, parent, name))).length)
        throw new DriveError('conflict')
      const f = await folder(w, parent, name, pinned, !verifyOnly)
      w.current()
      dirs.set(e.path, f.id)
      if (!verifyOnly) {
        db.saveItem(j.taskId, index, f.id)
        verified++
        w.save({ items: counts(), ...(!index ? { fileId: f.id, version: f.version } : {}) })
      }
      continue
    }
    let child = item.child
    if (verifyOnly) {
      if (!child || child.folderId !== parent || child.name !== name)
        throw new DriveError('uncertain')
      await confirmRemote(w, child)
      continue
    }
    if (!child) {
      const found = await w.use((p) => match(p, parent, name, j.policy))
      w.current()
      child = {
        ...j,
        inventory: undefined,
        folderMode: undefined,
        items: undefined,
        moveToTrash: false,
        localPath: join(j.localPath, e.path),
        folderId: parent,
        name,
        stamp: e.stamp,
        size: e.size,
        offset: 0,
        md5: undefined,
        fileId: found?.file?.id,
        previous: found?.file?.version,
        version: undefined,
        credentialRef: undefined,
        committed: false,
        verified: false,
        state: found?.skip ? 'skipped' : 'queued',
      }
      db.saveItem(j.taskId, index, child.fileId, child)
    }
    if (
      child.stamp !== e.stamp ||
      child.localPath !== join(j.localPath, e.path) ||
      child.folderId !== parent ||
      child.name !== name ||
      child.taskId !== j.taskId
    )
      throw new DriveError('source_changed')
    if (child.state === 'skipped') {
      skipped++
      w.save({ items: counts() })
      continue
    }
    if (!child.verified) {
      // One child at a time. The single live credential belongs to the parent task,
      // and the persisted item index prevents reusing a previous child's URI.
      let current: Job = {
        ...child,
        credentialRef: j.childIndex === index ? w.current().credentialRef : undefined,
      }
      const worker: Worker = {
        ...w,
        current: () => {
          w.current()
          return current
        },
        save: (patch) => {
          w.current()
          current = { ...current, ...patch }
          db.saveItem(j.taskId, index, current.fileId, { ...current, credentialRef: undefined })
          w.save({
            state: 'running',
            items: counts(),
            childIndex: index,
            offset: confirmed + current.offset,
            credentialRef: current.credentialRef,
          })
          return current
        },
      }
      try {
        await upload(worker, sessions)
      } catch (e) {
        if (e instanceof DriveError && e.code === 'quota') worker.save({ committing: false })
        w.save({ items: { ...counts(), failed: 1 } })
        throw e
      }
      child = current
    }
    verified++
    confirmed += child.size
    w.save({ items: counts(), offset: confirmed })
  }
  if (!verifyOnly) {
    w.save({ items: { total: entries.length, verified, skipped, failed: 0 }, state: 'verifying' })
    if (skipped) throw new DriveError('uncertain')
  }
}

export async function transferFolder(
  w: Worker,
  db: StorageStore,
  sessions: UploadSessions,
  budget: DiskBudget,
  files: FileService,
  saved: SavedCheck | undefined,
  check: () => void,
) {
  const j = w.current()
  const read = async () => {
    const snapshot = await inventory(j.localPath, files, w.signal, true)
    if (snapshot.inventory !== j.inventory) throw new DriveError('source_changed')
    return snapshot.entries
  }
  const entries = await read()
  w.current()
  db.registerItems(
    j.taskId,
    entries.map((e) => JSON.stringify(e)),
  )
  w.save({ items: { total: entries.length, verified: 0, skipped: 0, failed: 0 } })
  let path: string | undefined
  if (j.folderMode === 'archive') {
    path = await stage(w, entries, db.directory, budget)
    const project = (job: Job) => ({ ...job, localPath: path!, stamp: job.stageStamp! })
    await upload(
      { ...w, current: () => project(w.current()), save: (p) => project(w.save(p)) },
      sessions,
    )
  } else await tree(w, entries, db, sessions)
  let metadata = false
  const validate = async () => {
    if (path) {
      await verifyArchive(path, j.localPath, entries, w.signal)
      if ((await inspect(path)).stamp !== w.current().stageStamp)
        throw new DriveError('archive_invalid')
    }
    if (identity(await read(), true) !== identity(entries, true))
      throw new DriveError('source_changed')
    metadata = await metadataRisk(j.localPath, entries, w.signal)
    if (j.moveToTrash && !metadata) {
      for (const e of entries)
        if (!e.directory && !(await saved?.(join(j.localPath, e.path))))
          throw new DriveError('dirty')
    }
    if (path) await confirmRemote(w, w.current())
    else await tree(w, entries, db, sessions, true)
    return () => guardTree(j.localPath, entries)
  }
  const guard = await validate()
  w.save({
    state: 'verifying',
    verified: true,
    verifiedAt: Date.now(),
    committed: true,
    items: { total: entries.length, verified: entries.length, failed: 0, skipped: 0 },
  })
  if (metadata) {
    w.save({ state: 'done', reason: 'metadata', message: new DriveError('metadata').message })
    return
  }
  await finishUpload(w, files, saved, check, async () => guard)
}
