import { constants } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, posix } from 'node:path'
import { z } from 'zod'
import { normalizeRoot, relativeInsideRoot } from '../codexhost/codexhost-path-fence'

export const folderSchema = z.object({ root: z.string(), identity: z.string() })
export type Folder = z.infer<typeof folderSchema>
const component = (name: string) =>
  name !== '.' && name !== '..' && name.length > 0 && !/[\\/\p{Cc}]/u.test(name)
const identity = (s: { dev: number; ino: number }) => s.dev + '-' + s.ino
const restricted = (path: string, userData: string) =>
  [
    userData,
    join(homedir(), '.codexhost'),
    join(homedir(), '.codex'),
    join(homedir(), '.ssh'),
  ].some((p) => relativeInsideRoot(p, path).ok)
export async function selectFolder(path: string, userData: string): Promise<Folder> {
  const root = await realpath(path)
  const stat = await lstat(root)
  if (
    !stat.isDirectory() ||
    root === '/' ||
    root === homedir() ||
    normalizeRoot(root) !== root ||
    restricted(root, userData)
  )
    throw new Error()
  const dir = await opendir(root)
  await dir.close()
  return { root, identity: identity(stat) }
}

export async function checked(folder: Folder, path: string, userData: string) {
  const root = await lstat(folder.root)
  if (
    !root.isDirectory() ||
    identity(root) !== folder.identity ||
    restricted(path, userData) ||
    normalizeRoot(path) !== path ||
    !relativeInsideRoot(folder.root, path).ok ||
    (await realpath(path)) !== path
  )
    throw new Error()
  const s = await lstat(path)
  if (!s.isDirectory() && (!s.isFile() || s.nlink !== 1)) throw new Error()
  return s
}
const fileSchema = z
  .object({
    method: z.enum([
      'workspaceFiles/list',
      'workspaceFiles/stat',
      'workspaceFiles/read',
      'bytes',
      'search',
    ]),
    scope: z.string().max(4096),
    path: z.string().max(4096),
    offset: z.number().int().nonnegative().safe().optional(),
    length: z
      .number()
      .int()
      .min(0)
      .max(1024 * 1024)
      .optional(),
    q: z.string().min(1).max(512).optional(),
  })
  .strict()

async function entries(folder: Folder, dir: string, userData: string, limit: number) {
  const stat = await checked(folder, dir, userData)
  if (!stat.isDirectory()) throw new Error()
  const list = []
  let truncated = false
  const handle = await opendir(dir)
  for await (const item of handle) {
    if (list.length >= limit) {
      truncated = true
      break
    }
    if (
      (item.isDirectory() || item.isFile()) &&
      component(item.name) &&
      !restricted(join(dir, item.name), userData)
    )
      list.push({ name: item.name, type: item.isDirectory() ? 'directory' : 'file' })
  }
  if (identity(await checked(folder, dir, userData)) !== identity(stat)) throw new Error()
  return { entries: list, truncated }
}
export async function serveFile(
  folder: Folder,
  input: unknown,
  userData: string,
  active: () => boolean,
) {
  const { method, path, scope, offset = 0, length, q } = fileSchema.parse(input)
  if (path !== '.' && !path.split('/').every(component)) throw new Error()
  if (!(await checked(folder, scope, userData)).isDirectory()) throw new Error()
  const absolutePath = posix.join(scope, path)
  if (method === 'workspaceFiles/list')
    return { path, ...(await entries(folder, absolutePath, userData, 3000)) }
  if (method === 'search' && q) {
    const queue = [scope],
      paths: string[] = []
    let budget = 5000
    for (
      let i = 0;
      i < queue.length && i < 256 && paths.length < 150 && budget > 0 && active();
      i++
    ) {
      const dir = queue[i]!
      const items = await entries(folder, dir, userData, budget).catch(() => null)
      for (const item of items?.entries ?? []) {
        budget--
        const child = join(dir, item.name)
        if (item.type === 'directory' && item.name !== '.git') queue.push(child)
        if (item.name.toLowerCase().includes(q.toLowerCase()))
          paths.push(posix.relative(scope, child))
        if (paths.length >= 150) break
      }
    }
    return { paths }
  }
  const s = await checked(folder, absolutePath, userData)
  if (!s.isFile()) throw new Error()
  const version = identity(s) + '-' + s.ctimeMs + '-' + s.size
  const meta = { absolutePath, bytes: s.size, version }
  if (method === 'workspaceFiles/stat') return meta
  const count = method === 'bytes' ? length : s.size
  if (count === undefined || count > 2097152 || offset + count > s.size || !active())
    throw new Error()
  const handle = await open(
    absolutePath,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    if (
      identity(await handle.stat()) !== identity(s) ||
      identity(await checked(folder, absolutePath, userData)) !== identity(s)
    )
      throw new Error()
    const data = Buffer.alloc(count)
    const { bytesRead } = await handle.read(data, 0, count, offset)
    const after = await checked(folder, absolutePath, userData)
    if (
      bytesRead !== count ||
      identity(after) !== identity(s) ||
      after.ctimeMs !== s.ctimeMs ||
      !active()
    )
      throw new Error()
    return {
      ...meta,
      offset,
      eof: offset + count === s.size,
      ...(method === 'bytes' ? { data: data.toString('base64') } : { text: data.toString('utf8') }),
    }
  } finally {
    await handle.close()
  }
}
