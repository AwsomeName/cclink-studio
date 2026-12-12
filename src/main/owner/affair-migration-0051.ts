import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import {
  cp,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  unlink,
} from 'node:fs/promises'
import { basename, join, relative } from 'node:path'
import { z } from 'zod'
import { AFFAIR_FOLDER, workspaceHome, type WorkspaceHome } from '../../shared/owner/affair'

/**
 * One-time move of affairs saved before ADR 0051 (`userData/owner-directories/<id>` bindings to
 * folders under 我的空间/Owner 事务 or a chosen save location) into `<project>/交办/` (§7).
 *
 * Every step can run again: an interrupted move resumes on the next start, a moved affair is
 * never moved twice, and a source folder is only removed after the copy was verified.
 */

const binding = z.object({ path: z.string(), ino: z.number(), dev: z.number() })
const storedHome = z.object({
  record: z.object({ id: z.string(), workspaceHome: workspaceHome.optional() }),
})
const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'
const uuid = z.string().uuid()

export interface MigrationEntry {
  id: string
  from: string
  to?: string
  result: 'moved' | 'failed'
  reason?: string
}

async function readSmall(path: string) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > 12 * 1024 * 1024) throw Error('文件类型或大小异常：' + path)
    return await handle.readFile('utf8')
  } finally {
    await handle.close()
  }
}

/** Relative path → sha256 of every regular file below `root`. Links are not followed. */
async function digests(root: string, dir = root, out = new Map<string, string>()) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) await digests(root, path, out)
    else if (entry.isFile())
      out.set(
        relative(root, path),
        createHash('sha256')
          .update(await readFile(path))
          .digest('hex'),
      )
    else throw Error('交办目录里有链接或特殊文件，未迁移：' + path)
  }
  return out
}

/** Moves a folder; across volumes it copies, verifies every file, then removes the source. */
async function moveFolder(from: string, to: string) {
  try {
    await rename(from, to)
    return
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e
  }
  const before = await digests(from)
  await cp(from, to, {
    recursive: true,
    errorOnExist: true,
    force: false,
    preserveTimestamps: true,
  })
  const after = await digests(to)
  if (before.size !== after.size || [...before].some(([name, hash]) => after.get(name) !== hash)) {
    await rm(to, { recursive: true, force: true })
    throw Error('复制后核对不一致，已保留原目录')
  }
  await rm(from, { recursive: true, force: true })
}

export async function migrateLegacyAffairs(deps: {
  /** `userData/owner-directories`: old bindings `<id>` and intents `<id>.pending.json`. */
  legacy: string
  /** The real path of the project an affair of this home belongs to. */
  projectRoot: (home: WorkspaceHome | undefined) => Promise<string>
  /** My Space; its emptied `Owner 事务` folder is removed afterwards. */
  personal: () => Promise<string>
  log?: (entry: MigrationEntry) => void
}): Promise<MigrationEntry[]> {
  const names = await readdir(deps.legacy).catch((e) => {
    if (missing(e)) return [] as string[]
    throw e
  })
  const ids = names.filter((name) => uuid.safeParse(name).success)
  if (!ids.length) return []
  const backup = deps.legacy + '.bak-pre-0051'
  if (!(await lstat(backup).catch(() => null)))
    await cp(deps.legacy, backup, { recursive: true, errorOnExist: true, force: false })
  const entries: MigrationEntry[] = []
  for (const id of ids) {
    const bindingFile = join(deps.legacy, id)
    let from = ''
    try {
      from = binding.parse(JSON.parse(await readSmall(bindingFile))).path
      const stat = await lstat(from)
      if (!stat.isDirectory()) throw Error('原交办目录不是文件夹')
      const journal = storedHome.parse(JSON.parse(await readSmall(join(from, '.owner.json'))))
      if (journal.record.id !== id) throw Error('交办记录与登记不符')
      const root = await deps.projectRoot(journal.record.workspaceHome)
      const base = join(root, AFFAIR_FOLDER)
      await mkdir(base, { recursive: true, mode: 0o700 })
      if ((await realpath(base)) !== base) throw Error('项目的交办目录位置已改变：' + base)
      let to = ''
      for (let n = 1; n <= 1000 && !to; n++) {
        const candidate = join(base, n === 1 ? basename(from) : basename(from) + ' (' + n + ')')
        if (!(await lstat(candidate).catch(() => null))) to = candidate
      }
      if (!to) throw Error('同名目录过多')
      await moveFolder(from, to)
      const moved = storedHome.parse(JSON.parse(await readSmall(join(to, '.owner.json'))))
      if (moved.record.id !== id) throw Error('迁移后核对交办记录失败')
      // An unfinished save travels with its affair and is retried there.
      const intent = join(deps.legacy, id + '.pending.json')
      if (await lstat(intent).catch(() => null)) {
        await cp(intent, join(to, '.owner.pending.json'), { errorOnExist: true, force: false })
        await unlink(intent)
      }
      await unlink(bindingFile)
      const entry: MigrationEntry = { id, from, to, result: 'moved' }
      entries.push(entry)
      deps.log?.(entry)
    } catch (e) {
      const entry: MigrationEntry = {
        id,
        from,
        result: 'failed',
        reason: e instanceof Error ? e.message : String(e),
      }
      entries.push(entry)
      deps.log?.(entry)
    }
  }
  const old = await deps
    .personal()
    .then((p) => join(p, 'Owner 事务'))
    .catch(() => undefined)
  if (old) {
    const left = await readdir(old).catch(() => null)
    if (left && left.every((name) => name === '.DS_Store')) {
      await rm(join(old, '.DS_Store'), { force: true })
      await rmdir(old).catch(() => {})
    }
  }
  return entries
}
