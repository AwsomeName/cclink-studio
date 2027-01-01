import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { dirname, join, posix } from 'node:path'
import {
  CAPABILITY_LIMITS as limits,
  capabilityId,
  capabilityManifest,
  capabilityMime,
  definitionFileLimit,
  isCapabilityDataPath,
} from '../../shared/custom-capability/capability-schema'
import { CapabilityError } from '../../shared/custom-capability/capability-bridge'
import {
  fileHash as sha256,
  type ProjectFileSource,
  type GroupFile,
} from '../fs/project-file-source'
import { fence, privateDirectoryFiles } from '../fs/local-project-files'
import { check } from '../../shared/project-remote-read'
export { fence, readRegular } from '../fs/local-project-files'
export { sha256 }
export const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'
export const definitionParent = (root: string) => join(root, '.cclink-studio', 'capabilities')
export const definitionPath = (root: string, id: string) =>
  join(definitionParent(root), capabilityId.parse(id))

export function utf8(bytes: Buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new CapabilityError('invalid', '文件需要使用 UTF-8')
  }
}
export type DefinitionFiles = ReadonlyMap<string, Buffer>
export function fingerprint(files: DefinitionFiles) {
  const entries = [...files.keys()].sort().map((path) => {
    const bytes = files.get(path)!
    return [path, bytes.length, sha256(bytes)] as const
  })
  return {
    hash: sha256(JSON.stringify(entries)),
    digests: Object.fromEntries(entries.map(([path, , hash]) => [path, hash])),
  }
}
export type DefinitionBytes = ReturnType<typeof fingerprint> & { files: DefinitionFiles }

export async function readCapabilityGroup(
  source: ProjectFileSource,
  base: string,
  signal: AbortSignal,
  canReadBinary: boolean,
) {
  const guard = () => {
    check(signal)
    source.project.assertCurrent()
  }
  const result = await source.readGroup(
    async (batch) => {
      const summary: unknown[] = []
      const files: GroupFile[] = []
      const binary: string[] = []
      let total = 0
      const walk = async (dir: string) => {
        const entries = await source.list(dir ? posix.join(base, dir) : base, batch)
        guard()
        for (const n of entries) {
          if (n.linked) throw new CapabilityError('denied')
          const path = posix.join(dir, n.name)
          const full = posix.join(base, path)
          if (n.name === '.DS_Store' && n.type === 'file') {
            // Preserve the local hard-link check even for ignored metadata.
            if (n.directoryVersion !== undefined) await source.stat(full, batch)
            guard()
            continue
          }
          if (!isCapabilityDataPath(path))
            throw new CapabilityError('invalid', '定义含隐藏或非法路径')
          summary.push([path, n.type, n.size, n.lastModified, n.directoryVersion])
          if (summary.length > limits.files * 2) throw new CapabilityError('too-large')
          if (n.type === 'directory') {
            await walk(path)
            guard()
            continue
          }
          const mime = capabilityMime(path)
          if (!mime) throw new CapabilityError('invalid', '不支持的定义文件类型：' + path)
          if (!canReadBinary && /^(image\/(?!svg)|font\/)/.test(mime)) binary.push(path)
          total += n.size ?? 0
          const maxBytes = definitionFileLimit(path)
          if ((n.size ?? 0) > maxBytes || files.length >= limits.files || total > limits.totalBytes)
            throw new CapabilityError('too-large')
          files.push({ path: full, maxBytes, size: n.size })
        }
      }
      await walk('')
      guard()
      if (binary.length)
        throw new CapabilityError('invalid', '当前连接不支持读取二进制资源：' + binary.join('、'))
      return { files, revision: JSON.stringify(summary) }
    },
    limits.totalBytes,
    signal,
  )
  guard()
  const files = new Map<string, Buffer>()
  for (const [path, bytes] of result) files.set(base ? path.slice(base.length + 1) : path, bytes)
  return { files, ...fingerprint(files) }
}

export async function readDefinitionBytes(
  dir: string,
  source?: ProjectFileSource,
  base = '',
  signal = new AbortController().signal,
) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await readCapabilityGroup(
        source ?? (await privateDirectoryFiles(dir)),
        base,
        signal,
        true,
      )
    } catch (e) {
      check(signal)
      if (missing(e) && (e as NodeJS.ErrnoException).path === dir)
        throw new CapabilityError('not-found')
      if (!(e instanceof CapabilityError && e.code === 'conflict') && !missing(e)) throw e
    }
  }
  throw new CapabilityError('conflict', 'changing')
}

export function parseManifest(content: string, id: string) {
  let json
  try {
    json = JSON.parse(content)
  } catch {
    throw new CapabilityError('invalid', '清单无法读取')
  }
  if (json?.schemaVersion !== undefined && json.schemaVersion !== 1)
    throw new CapabilityError('invalid', '需要更新 Studio')
  const result = capabilityManifest.safeParse(json)
  if (!result.success || result.data.id !== id)
    throw new CapabilityError('invalid', '清单无效或 ID 与目录不符')
  return result.data
}
export function parseDefinition(bytes: DefinitionBytes, id: string) {
  return { ...bytes, ...parseDefinitionContents(bytes.files, id) }
}
export function parseDefinitionContents(files: DefinitionFiles, id: string) {
  function text(name: string) {
    const file = files.get(name)
    const value = file && utf8(file)
    if (!value?.trim()) throw new CapabilityError('invalid', name + ' 缺失或为空')
    return value
  }
  const manifest = parseManifest(text('capability.json'), id)
  const instructions = text('instructions.md')
  text('main.html')
  if (files.has('sidebar.html')) text('sidebar.html')
  const hasSidebar = manifest.hasSidebar && files.has('sidebar.html')
  return {
    manifest,
    instructions,
    hasSidebar,
    sidebarFallback: manifest.hasSidebar && !hasSidebar ? '缺少 sidebar.html' : undefined,
  }
}
export type Definition = ReturnType<typeof parseDefinition>
export async function readDefinition(dir: string, id: string) {
  return parseDefinition(await readDefinitionBytes(dir), id)
}
export async function writeFiles(dir: string, files: DefinitionFiles) {
  for (const [path, data] of files) {
    if (!capabilityMime(path)) throw new CapabilityError('invalid')
    const full = join(dir, path)
    await fence(full)
    await mkdir(dirname(full), { recursive: true })
    await writeFile(full, data, { flag: 'wx', mode: 0o600 })
  }
}

// Only a device-local record authorizes cleanup. A project can contain arbitrary
// dot directories, including ones that look like Studio staging directories.
const pendingSwap = z.strictObject({
  id: capabilityId,
  token: z.uuid(),
  previous: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  next: z.string().regex(/^[0-9a-f]{64}$/),
})
function paths(root: string, swap: z.infer<typeof pendingSwap>) {
  const parent = definitionParent(root)
  return {
    target: definitionPath(root, swap.id),
    staged: join(parent, (swap.previous === null ? '.create-' : '.restore-') + swap.token),
    backup: join(parent, '.previous-' + swap.token),
  }
}
async function exists(path: string) {
  return lstat(path).catch((error) => {
    if (!missing(error)) throw error
    return undefined
  })
}
export async function recoverDefinition(root: string, journal: string) {
  const raw = await readFile(journal, 'utf8').catch((error) => {
    if (!missing(error)) throw error
  })
  if (!raw) return
  const swap = pendingSwap.parse(JSON.parse(raw))
  const { target, backup, staged } = paths(root, swap)
  await fence(definitionParent(root))
  if (swap.previous && (await exists(backup))?.isDirectory()) {
    // Never delete data changed by another process while Studio was down.
    if (!(await exists(target))) await rename(backup, target)
    else {
      const original = await readDefinitionBytes(backup).catch(() => undefined)
      const published = await readDefinitionBytes(target).catch(() => undefined)
      if (original?.hash === swap.previous && published?.hash === swap.next)
        await rm(backup, { recursive: true })
      else console.warn('[CustomCapability] 目录在换入期间发生变化，保留原目录', swap.id)
    }
  }
  if ((await exists(staged))?.isDirectory()) await rm(staged, { recursive: true })
  await rm(journal)
}

// Serialize readers around the two same-parent renames. The journal also
// covers process termination between moving the old tree and publishing.
export async function replaceDefinition(
  root: string,
  id: string,
  files: DefinitionFiles,
  expectedHash: string | null,
  assertCurrent: () => void,
  journal: string,
) {
  const swap = { id, token: randomUUID(), previous: expectedHash, next: fingerprint(files).hash }
  const { target, backup, staged } = paths(root, swap)
  const parent = dirname(target)
  await fence(parent)
  await mkdir(parent, { recursive: true })
  await mkdir(dirname(journal), { recursive: true, mode: 0o700 })
  const temp = journal + '.' + swap.token
  await writeFile(temp, JSON.stringify(swap), { flag: 'wx', mode: 0o600 })
  await rename(temp, journal)
  await mkdir(staged, { mode: 0o700 })
  try {
    await writeFiles(staged, files)
    const result = await readDefinition(staged, id)
    if (result.hash !== swap.next) throw new CapabilityError('conflict')
    if (expectedHash === null) {
      if (await exists(target)) throw new CapabilityError('conflict')
    } else {
      if ((await readDefinitionBytes(target)).hash !== expectedHash)
        throw new CapabilityError('conflict')
      assertCurrent()
      await rename(target, backup)
    }
    try {
      assertCurrent()
      await rename(staged, target)
    } catch (error) {
      if (expectedHash !== null) await rename(backup, target)
      throw error
    }
    return result
  } finally {
    await recoverDefinition(root, journal)
  }
}
