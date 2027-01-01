import { checkDownload, locateTarget } from './download-target'
import { randomUUID, createHash } from 'node:crypto'
import { inventory } from './inventory'
import { archiveAvailable } from './archive'
import { realpath, lstat } from 'node:fs/promises'
import { dirname, basename, resolve, relative, isAbsolute, sep } from 'node:path'
import { driveFolder, type TransferInput } from '../../shared/cloud-storage'
import type { FileAccessContext, FileService } from '../fs/file-service'
import { workspaceDirectoryIdentity } from '../workspace/workspace-output'
import type { StorageScope } from './service'
import type { TransferQueue } from './transfer-queue'
import type { Connection } from './google/connection'
import type { StorageStore } from './store'
import { DriveError } from './errors'
import { exportsFolder, match, uploadName } from './conflicts'
import type { Job } from './job'
import { inspect, stamp } from './upload'

export type Plan = { job: Job; apply: () => Promise<Job> }
export async function source(
  files: FileService | undefined,
  access: FileAccessContext,
  root: string,
  path: string,
  signal?: AbortSignal,
) {
  if (!files) throw new DriveError('unavailable')
  try {
    await files.assertMachineBrowsable?.(path)
    const s = await lstat(path, { bigint: true })
    await files.withAccess(access, async () => {
      const rel = relative(root, path)
      if (
        access.rendererId !== undefined &&
        (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel))
      )
        files.assertPickedFiles(root, [path])
      if (s.isDirectory()) await files.assertReadableDirectory(path)
      else await files.assertReadableFile(path)
    })
    if (s.isDirectory()) {
      const tree = await inventory(path, files, signal)
      return { size: tree.size, stamp: stamp(s), inventory: tree.inventory }
    }
    return { ...(await inspect(path)), inventory: undefined }
  } catch (e) {
    if (e instanceof DriveError) throw e
    throw new DriveError('source_changed')
  }
}
export async function prepareTransfer(
  queue: TransferQueue,
  db: StorageStore,
  auth: Connection,
  files: FileService | undefined,
  bindingRevision: number,
  input: TransferInput,
  scope: StorageScope,
  access: FileAccessContext,
  check: () => void,
  signal?: AbortSignal,
): Promise<Plan> {
  check()
  const account = db.profile().accountKey
  if (!account || !auth.status().authorized) throw new DriveError('not_connected')
  if (input.action === 'control') {
    const job = queue.lookup(input.taskId)
    return {
      job,
      apply: async () => {
        check()
        return queue.control(job, input.operation, check, signal)
      },
    }
  }
  const { root, directory } = scope
  const execution = scope.execution ?? root
  const checkout = workspaceDirectoryIdentity(execution, { allowAlias: true })
  if (!checkout) throw new DriveError('workspace')
  const origin = access.rendererId === undefined ? 'agent' : 'ui'
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([root, directory, execution, checkout, account, input]))
    .digest('hex')
  const replay = queue.replay(input.requestId, fingerprint)
  if (replay)
    return {
      job: replay,
      apply: async () => {
        check()
        return queue.lookup(replay.taskId)
      },
    }
  if (input.action === 'download') {
    const remote = await auth.use((p) => p.stat(input.fileId), signal)
    checkDownload(remote)
    if (input.version && input.version !== remote.version) throw new DriveError('conflict')
    const name = input.saveAs ?? remote.name
    const destination = input.destination ?? '.'
    const physical = await realpath(execution)
    const target = await locateTarget(files, access, physical, destination, name)
    check()
    const now = Date.now()
    const job: Job = {
      taskId: randomUUID(),
      requestId: input.requestId,
      fingerprint,
      account,
      root,
      directory,
      execution,
      checkout,
      origin,
      bindingRevision,
      revision: auth.revision,
      direction: 'download',
      name,
      ...target,
      fileId: remote.id,
      folderId: remote.parents?.[0] ?? 'root',
      version: remote.version,
      size: Number(remote.size),
      stamp: '',
      md5: remote.md5Checksum,
      sha256: remote.sha256Checksum,
      policy: 'skip',
      attempt: 0,
      retries: 0,
      offset: 0,
      state: 'queued',
      created: now,
      updated: now,
      verified: false,
      committed: false,
    }
    return {
      job,
      apply: async () => {
        check()
        checkDownload(await auth.use((p) => p.stat(input.fileId), signal), job)
        const current = await locateTarget(files, access, physical, destination, name)
        if (current.parentStamp !== job.parentStamp || current.ancestor !== job.ancestor)
          throw new DriveError('volume_changed')
        check()
        return queue.admit(job, check)
      },
    }
  }
  const selected = resolve(execution, input.filePath)
  const path = resolve(
    await realpath(dirname(selected)).catch(() => {
      throw new DriveError('source_changed')
    }),
    basename(selected),
  )
  const local = await source(files, access, root, path, signal)
  if ('sourceStamp' in input && input.sourceStamp !== (local.inventory ?? local.stamp))
    throw new DriveError('source_changed')
  const policy = input.policy ?? 'update'
  const folderMode = local.inventory ? (input.folderMode ?? 'archive') : undefined
  if (folderMode === 'archive' && !(await archiveAvailable))
    throw new DriveError('archive_unavailable')
  const name = uploadName(path, policy === 'copy') + (folderMode === 'archive' ? '.tar.zst' : '')
  const parent = input.folderId ?? db.binding(root, directory, account)
  if (!parent) throw new DriveError('unbound')
  if ('expectedBinding' in input && !input.folderId && parent !== input.expectedBinding)
    throw new DriveError('stale')
  const { folder, found } = await auth.use(async (p) => {
    check()
    const destination = await p.stat(parent)
    if (destination.mimeType !== driveFolder) throw new DriveError('conflict')
    const folder = input.folderId ? destination.id : await exportsFolder(p, destination.id)
    return {
      folder,
      found: folder ? await match(p, folder, name, policy, folderMode === 'tree') : undefined,
    }
  }, signal)
  check()
  const now = Date.now()
  const job: Job = {
    taskId: randomUUID(),
    requestId: input.requestId,
    fingerprint,
    account,
    root,
    directory,
    execution,
    checkout,
    origin,
    bindingRevision,
    revision: auth.revision,
    localPath: path,
    direction: 'upload',
    moveToTrash: input.moveToTrash,
    localTrash: 'retained',
    ...local,
    folderMode,
    name,
    folderId: folder ?? parent,
    fileId: found?.file?.id,
    previous: found?.file?.version ?? (found?.file && folderMode === 'tree' ? 'folder' : undefined),
    policy,
    attempt: 0,
    retries: 0,
    offset: 0,
    state: found?.skip ? 'skipped' : 'queued',
    created: now,
    updated: now,
    verified: false,
    committed: false,
  }
  return {
    job,
    apply: async () => {
      check()
      const actual = await source(files, access, root, path, signal)
      if (actual.stamp !== job.stamp || actual.inventory !== job.inventory)
        throw new DriveError('source_changed')
      check()
      if (!folder)
        job.folderId = await auth.use(async (p) => {
          check()
          return (await exportsFolder(p, parent, true))!
        }, signal)
      check()
      return queue.enqueue(job)
    },
  }
}
