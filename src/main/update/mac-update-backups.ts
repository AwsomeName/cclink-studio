import { execFile } from 'node:child_process'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { installationFs as fs } from './installation-fs'
import { compareStableVersions } from './version'

const run = promisify(execFile)

export async function readPrivateJson(path: string): Promise<Record<string, unknown>> {
  const info = await fs.lstat(path)
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    info.size > 16_384 ||
    info.mode & 0o077 ||
    info.uid !== process.getuid?.()
  )
    throw new Error('Invalid installation record')
  return JSON.parse(await fs.readFile(path, 'utf8')) as Record<string, unknown>
}

interface BackupOptions {
  currentAppBundlePath: string
  currentVersion: string
  cacheRoot: string
}

interface Backup {
  candidate: string
  version: string
  targetVersion: string
  cancelled: boolean
}

async function privateDirectory(path: string): Promise<boolean> {
  const info = await fs.lstat(path)
  return (
    info.isDirectory() &&
    !(info.mode & 0o077) &&
    info.uid === process.getuid?.() &&
    (await fs.realpath(path)) === path
  )
}

function workerExited(pid: unknown): boolean {
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 1) return false
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

async function readBackup(
  options: BackupOptions,
  team: string,
  nonce: string,
): Promise<Backup | null> {
  const root = join(options.cacheRoot, 'installations', nonce)
  const stage = join(dirname(options.currentAppBundlePath), `.cclink-update-${nonce}`)
  // Never derive a deletion path from a receipt or scan the Applications directory.
  const candidate = join(stage, 'candidate.app')
  if (
    !(await privateDirectory(stage)) ||
    !(await privateDirectory(root)) ||
    !(await fs.lstat(candidate)).isDirectory()
  )
    return null
  const record = (name: string) => readPrivateJson(join(root, name))
  const transaction = await record('transaction.json')
  const { currentVersion, targetVersion } = transaction
  if (
    transaction.nonce !== nonce ||
    transaction.teamId !== team ||
    transaction.targetPath !== options.currentAppBundlePath ||
    transaction.candidatePath !== candidate ||
    typeof currentVersion !== 'string' ||
    typeof targetVersion !== 'string' ||
    compareStableVersions(currentVersion, targetVersion) >= 0 ||
    compareStableVersions(targetVersion, options.currentVersion) > 0
  )
    return null

  const files = await fs.readdir(root)
  if (files.includes('cancel.json')) {
    // The worker may exit on cancellation before writing a result. Never touch a committed swap.
    if (
      files.some((name) =>
        ['commit.json', 'swapped.json', 'launched.json', 'started.json'].includes(name),
      ) ||
      (await record('cancel.json')).nonce !== nonce ||
      (files.includes('result.json') && (await record('result.json')).status !== 'cancelled') ||
      !workerExited((await record('worker.json')).pid)
    )
      return null
    return { candidate, version: targetVersion, targetVersion, cancelled: true }
  }
  const result = await record('result.json')
  if (result.status !== 'succeeded') return null
  const launched = await record('launched.json')
  const started = await record('started.json')
  if (
    (await record('commit.json')).nonce !== nonce ||
    (await record('swapped.json')).nonce !== nonce ||
    launched.nonce !== nonce ||
    started.nonce !== nonce ||
    started.version !== targetVersion ||
    typeof launched.pid !== 'number' ||
    launched.pid <= 1 ||
    launched.pid !== started.pid
  )
    return null
  return { candidate, version: currentVersion, targetVersion, cancelled: false }
}

async function verifyBackup(
  { candidate, version }: Backup,
  team: string,
  signal?: AbortSignal,
): Promise<void> {
  const before = await fs.lstat(candidate)
  if (!before.isDirectory() || (await fs.realpath(candidate)) !== candidate)
    throw new Error('Invalid backup path')
  await run(
    '/usr/bin/codesign',
    [
      '--verify',
      '--strict',
      '-R',
      `=anchor apple generic and identifier "com.cclink.studio" and certificate leaf[subject.OU] = "${team}" and info[CFBundleShortVersionString] = "${version}"`,
      candidate,
    ],
    { timeout: 30_000, signal },
  )
  const after = await fs.lstat(candidate)
  if (
    after.dev !== before.dev ||
    after.ino !== before.ino ||
    !(await privateDirectory(dirname(candidate)))
  )
    throw new Error('Backup changed during verification')
}

export async function cleanupMacUpdateBackups(
  options: BackupOptions,
  team: string,
  signal?: AbortSignal,
): Promise<void> {
  const root = join(options.cacheRoot, 'installations')
  if (
    !/^[A-Z0-9]{10}$/.test(team) ||
    (await fs.realpath(options.currentAppBundlePath)) !== options.currentAppBundlePath
  )
    return
  const entries = await fs.readdir(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const backups: Backup[] = []
  for (const nonce of entries) {
    if (signal?.aborted) return
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(nonce))
      continue
    const backup = await readBackup(options, team, nonce).catch(() => null)
    if (backup) backups.push(backup)
  }
  // Only a confirmed upgrade to the running version can supersede an older rollback copy.
  const retained = backups.filter((b) => !b.cancelled && b.targetVersion === options.currentVersion)
  if (retained.length !== 1 || backups.length < 2) return
  await verifyBackup(retained[0], team, signal)
  for (const backup of backups) {
    if (signal?.aborted) return
    if (!backup.cancelled && compareStableVersions(backup.targetVersion, retained[0].version) > 0)
      continue
    try {
      await verifyBackup(backup, team, signal)
      // Finish a deletion already in progress, but never start another during shutdown.
      if (signal?.aborted) return
      const stage = dirname(backup.candidate)
      await fs.rm(backup.candidate, { recursive: true })
      // Do not recursively remove unrelated files or the private transaction evidence.
      if ((await fs.readdir(stage)).length === 0) await fs.rmdir(stage)
    } catch {
      if (signal?.aborted) return
      console.warn('[UpdateService] 未能安全清理旧更新副本', backup.version)
    }
  }
}
