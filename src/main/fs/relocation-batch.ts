import { constants } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readdir, rename, rmdir, stat, type FileHandle } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { isMarkdownDocumentPath, markdownAssetDirectoryName } from '../../shared/markdown-document'
import type { FsFileRelocationMove as Move } from '../../shared/ipc/fs'
import type { FileRelocationJournal } from './file-relocation-journal'

export interface PlannedMove extends Move {
  kind: 'directory' | 'file' | 'symlink'
  companionMoves?: Move[]
}
type Validate = (path: string, entry: boolean) => Promise<string>
export interface BatchHooks {
  operationId?: string
  prepare(moves: Move[]): Promise<void>
  signal?: AbortSignal
}
export interface RelocationEdits {
  move(source: string, target: string): Promise<void>
  rewrite(path: string, original: Buffer, replacement: string): Promise<void>
}

async function info(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return null
  }
}

async function renameToAbsentTarget(source: string, target: string) {
  // As in FileService.move, another process can create the target in the millisecond-scale
  // TOCTOU window between the final lstat and rename. This check also catches dangling symlinks.
  if (await info(target)) throw Object.assign(new Error('EEXIST: ' + target), { code: 'EEXIST' })
  await rename(source, target)
}

const pathKey = (path: string) =>
  ['darwin', 'win32'].includes(process.platform) ? path.normalize('NFC').toLowerCase() : path
const inside = (path: string, root: string) =>
  path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)

const nested = (a: string, b: string) => a !== b && (inside(a, b) || inside(b, a))

/** `root` resolves relative paths; `scope` is how far the batch may reach (ADR 0060). */
async function check(
  root: string,
  scope: string,
  path: string,
  entry: boolean,
  validate: Validate,
) {
  const absolute = resolve(root, path)
  if (!inside(absolute, scope)) throw new Error('OUTSIDE_WORKSPACE: ' + path)
  if (absolute === root) throw new Error('EINVAL: 不能搬移工作空间根目录')
  const canonical = await validate(absolute, entry)
  return { path: absolute, key: pathKey(canonical) }
}

async function planDirectory(
  path: string,
  root: string,
  scope: string,
  validate: Validate,
  missing: Set<string>,
) {
  if (path === root || path === scope || missing.has(path)) return
  await check(root, scope, path, false, validate)
  const existing = await info(path)
  if (existing) {
    if (!(await stat(path)).isDirectory()) throw new Error('ENOTDIR: ' + path)
    return
  }
  await planDirectory(dirname(path), root, scope, validate, missing)
  missing.add(path)
}

async function createDirectories(
  paths: Set<string>,
  created: string[],
  undo: (() => Promise<void>)[],
  validate: Validate,
  signal?: AbortSignal,
) {
  for (const path of paths) {
    signal?.throwIfAborted()
    const canonical = await validate(path, false)
    try {
      await mkdir(canonical)
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code === 'EEXIST' &&
        (await stat(await validate(path, false))).isDirectory()
      )
        continue
      throw error
    }
    const identity = await lstat(canonical)
    created.push(path)
    undo.push(async () => {
      const currentPath = await validate(path, true)
      const current = await lstat(currentPath)
      if (!current.isDirectory() || current.dev !== identity.dev || current.ino !== identity.ino)
        throw new Error('目录在搬移期间被替换: ' + path)
      await rmdir(currentPath)
    })
  }
}

async function undoAll(actions: (() => Promise<void>)[]) {
  const failures: string[] = []
  for (const action of actions.reverse()) {
    try {
      await action()
    } catch (error) {
      failures.push(String(error))
    }
  }
  return failures
}

export async function mkdirBatch(
  root: string,
  paths: string[],
  validate: Validate,
  signal?: AbortSignal,
  scope = root,
) {
  const missing = new Set<string>()
  const alreadyExisted = new Set<string>()
  const created: string[] = []
  const undo: (() => Promise<void>)[] = []
  for (const input of paths) {
    const path = resolve(root, input)
    if (path !== root) await planDirectory(path, root, scope, validate, missing)
    if (!missing.has(path)) alreadyExisted.add(path)
  }
  try {
    await createDirectories(missing, created, undo, validate, signal)
    signal?.throwIfAborted()
    return { success: true, created, alreadyExisted: [...alreadyExisted] }
  } catch (error) {
    const failures = await undoAll(undo)
    if (failures.length)
      throw new Error('MOVE_PARTIAL_ROLLBACK_FAILED: ' + failures.join(', '), { cause: error })
    throw error
  }
}

async function caseRename(source: string, target: string) {
  if (
    dirname(source) !== dirname(target) ||
    source === target ||
    source.toLowerCase() !== target.toLowerCase()
  )
    return false
  const [a, b] = await Promise.all([lstat(source), info(target)])
  if (!b || a.dev !== b.dev || a.ino !== b.ino) return false
  const names = await readdir(dirname(source))
  return !names.includes(basename(target)) && names.includes(basename(source))
}

async function planMoves(
  root: string,
  scope: string,
  moves: Move[],
  createParents: boolean,
  validate: Validate,
) {
  const missing = new Set<string>()
  const planned: PlannedMove[] = []
  const unchanged: string[] = []
  const identities = new Map<string, { dev: number; ino: number }>()
  const endpoints: { source: string; target: string }[] = []
  const conflicts = new Set<string>()
  async function reserve(move: Move, companion = false) {
    const source = await check(root, scope, move.sourcePath, true, validate)
    const target = await check(root, scope, move.targetPath, true, validate)
    const details = await lstat(source.path)
    if (!details.isFile() && !details.isDirectory() && !details.isSymbolicLink())
      throw new Error('EINVAL: 不支持移动特殊设备或管道')
    identities.set(source.path, details)
    const same = source.path === target.path
    if (!same && (await info(target.path)) && !(await caseRename(source.path, target.path)))
      conflicts.add(target.path)
    for (const other of endpoints) {
      if (target.key === other.target) conflicts.add(target.path)
      if (inside(source.key, other.source) || inside(other.source, source.key))
        throw new Error(
          'EINVAL: 重复来源或嵌套来源；移动 Markdown 会自动随迁配套 .assets，请勿重复列出',
        )
      if (
        nested(source.key, other.target) ||
        nested(target.key, other.source) ||
        nested(target.key, other.target)
      )
        throw new Error('EINVAL: 批次路径相互嵌套')
    }
    endpoints.push({ source: source.key, target: target.key })
    if (
      !same &&
      details.isDirectory() &&
      target.key !== source.key &&
      inside(target.key, source.key)
    )
      throw new Error('EINVAL: 不能把目录移入自身')
    if (companion && !details.isDirectory()) throw new Error('EINVAL: 配套资源路径必须是普通目录')
    await planDirectory(dirname(target.path), root, scope, validate, missing)
    return {
      sourcePath: source.path,
      targetPath: target.path,
      kind: details.isSymbolicLink()
        ? ('symlink' as const)
        : details.isDirectory()
          ? ('directory' as const)
          : ('file' as const),
    }
  }
  for (const move of moves) {
    const item: PlannedMove = await reserve(move)
    if (item.sourcePath === item.targetPath) {
      unchanged.push(item.sourcePath)
      continue
    }
    if (
      item.kind === 'file' &&
      isMarkdownDocumentPath(item.sourcePath) &&
      isMarkdownDocumentPath(item.targetPath)
    ) {
      const sourcePath = join(dirname(item.sourcePath), markdownAssetDirectoryName(item.sourcePath))
      const targetPath = join(dirname(item.targetPath), markdownAssetDirectoryName(item.targetPath))
      if (await info(sourcePath)) {
        if (sourcePath !== targetPath) {
          await reserve({ sourcePath, targetPath }, true)
          item.companionMoves = [{ sourcePath, targetPath }]
        } else conflicts.add(targetPath)
      } else if (await info(targetPath)) conflicts.add(targetPath)
    }
    planned.push(item)
  }
  if (conflicts.size)
    throw new Error('EEXIST: ' + [...conflicts].join(', ') + '；目标必须包含最终文件名')
  if (!createParents && missing.size) throw new Error('ENOENT: ' + [...missing][0])
  return { missing, planned, unchanged, identities }
}

export async function relocateBatch(input: {
  root: string
  scope?: string
  moves: Move[]
  createParents: boolean
  validate: Validate
  journal: FileRelocationJournal
  hooks: BatchHooks
  relocateMarkdown(move: PlannedMove, edits: RelocationEdits): Promise<unknown>
}) {
  const { root, validate, hooks, journal } = input
  const { planned, missing, unchanged, identities } = await planMoves(
    root,
    input.scope ?? root,
    input.moves,
    input.createParents,
    validate,
  )
  const operationId = hooks.operationId ?? randomUUID()
  const createdDirs: string[] = []
  const result = { success: true, operationId, moved: planned, unchanged, createdDirs }
  if (!planned.length) return result
  const moves = planned.flatMap(({ sourcePath, targetPath, companionMoves }) => [
    { sourcePath, targetPath },
    ...(companionMoves ?? []),
  ])
  await hooks.prepare(planned)
  hooks.signal?.throwIfAborted()
  await journal.begin(
    {
      operationId,
      workspacePath: root,
      ...(input.scope && input.scope !== root ? { machineAccess: true as const } : {}),
      moves,
    },
    true,
  )
  const undo: (() => Promise<void>)[] = []
  async function step(source: string, target: string) {
    const from = await validate(source, true)
    const to = await validate(target, true)
    const identity = await lstat(from)
    const expected = identities.get(source)
    if (expected && (identity.dev !== expected.dev || identity.ino !== expected.ino))
      throw new Error('EDITOR_DISK_CHANGED: ' + source)
    await renameToAbsentTarget(from, to)
    undo.push(async () => {
      const current = await lstat(await validate(target, true))
      if (current.dev !== identity.dev || current.ino !== identity.ino)
        throw new Error('源条目已变化: ' + target)
      await renameToAbsentTarget(await validate(target, true), await validate(source, true))
    })
  }
  const edits: RelocationEdits = {
    async move(source, target) {
      if (await caseRename(source, target)) {
        const temporary = join(dirname(source), '.relocation-' + randomUUID())
        await step(source, temporary)
        await step(temporary, target)
      } else await step(source, target)
    },
    async rewrite(path, original, replacement) {
      // Verify the actual inode and its bytes before updating references or undoing them.
      const file = await open(await validate(path, true), constants.O_RDWR | constants.O_NOFOLLOW)
      try {
        const details = await file.stat()
        if (!details.isFile() || details.nlink !== 1 || !(await file.readFile()).equals(original))
          throw new Error('EDITOR_DISK_CHANGED: ' + path)
        const bytes = Buffer.from(replacement)
        let finished = false
        undo.push(async () => {
          const handle = await open(
            await validate(path, true),
            constants.O_RDWR | constants.O_NOFOLLOW,
          )
          try {
            const actual = await handle.stat()
            if (
              actual.ino !== details.ino ||
              actual.dev !== details.dev ||
              (finished && !(await handle.readFile()).equals(bytes))
            )
              throw new Error('EDITOR_DISK_CHANGED: ' + path)
            await writeBytes(handle, original)
          } finally {
            await handle.close()
          }
        })
        await writeBytes(file, bytes)
        finished = true
      } finally {
        await file.close()
      }
    },
  }
  try {
    await createDirectories(missing, createdDirs, undo, validate, hooks.signal)
    for (const item of planned) {
      hooks.signal?.throwIfAborted()
      if (
        item.kind === 'file' &&
        isMarkdownDocumentPath(item.sourcePath) &&
        isMarkdownDocumentPath(item.targetPath)
      )
        await input.relocateMarkdown(item, edits)
      else await edits.move(item.sourcePath, item.targetPath)
    }
    hooks.signal?.throwIfAborted()
    await journal.markCommitted(operationId, root, moves)
    return result
  } catch (error) {
    const successfulSteps = undo.length
    const failures = await undoAll(undo)
    console.warn('[FileRelocation] rollback', {
      operationId,
      requestedCount: input.moves.length,
      createdDirCount: createdDirs.length,
      rolledBackCount: successfulSteps - failures.length,
      errorCode:
        (error as NodeJS.ErrnoException)?.code ??
        (hooks.signal?.aborted ? 'ABORTED' : 'MOVE_FAILED'),
    })
    if (failures.length) {
      await journal
        .markConflict(operationId, root)
        .catch((journalError) => failures.push('journal: ' + String(journalError)))
      const existsAfterRollback = (path: string) =>
        info(path).then(
          (value) => Boolean(value),
          () => 'unknown' as const,
        )
      const locations = await Promise.all(
        moves.map(async (move) => ({
          ...move,
          sourceExists: await existsAfterRollback(move.sourcePath),
          targetExists: await existsAfterRollback(move.targetPath),
        })),
      )
      throw new Error(
        'MOVE_PARTIAL_ROLLBACK_FAILED: ' + JSON.stringify({ operationId, locations, failures }),
        { cause: error },
      )
    }
    const journalWarning = await journal.remove(operationId, root).then(
      () => '',
      (cleanup) => '；journal: ' + String(cleanup),
    )
    throw new Error(`MOVE_ROLLED_BACK: ${operationId} ${String(error)}${journalWarning}`, {
      cause: error,
    })
  } finally {
    journal.release(operationId)
  }
}

async function writeBytes(file: FileHandle, bytes: Buffer) {
  let offset = 0
  while (offset < bytes.length) {
    const { bytesWritten } = await file.write(bytes, offset, bytes.length - offset, offset)
    if (!bytesWritten) throw new Error('EIO: 写入中断')
    offset += bytesWritten
  }
  await file.truncate(bytes.length)
}
