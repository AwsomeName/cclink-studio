import { createHash } from 'node:crypto'
import { mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, posix, relative, sep } from 'node:path'
import {
  remoteDocumentReference,
  resolveRemoteWorkspaceFilePath,
} from '../../shared/remote-file-path'
import { finalDraftBody } from '../../shared/article-publishing/final-draft'
import { isManuscript } from '../../shared/article-publishing/submission'
import { assetNameSchema } from '../../shared/promotion-assets'
import { PHONE_DELIVERY_MAX_BYTES } from '../../shared/ipc/android-phone-apps'
import { writingFiles } from '../../shared/promotion-writing'
import { remoteFiles } from '../../shared/promotion-remote'
import type { RemoteWorkspaceRef } from '../../shared/workspace-ref'
import type { RemoteProvider } from '../../shared/remote-protocol'
import { collectImageReferences } from '../article-publishing/image-references'
import { checkedManuscriptFile, inspectManuscript } from '../article-publishing/manuscript'
import { MAX_IMAGE_BYTES, SUPPORTED_IMAGE_TYPES } from '../article-publishing/publishing-media'
import { readRegularTextStrict, resolveSafeSubdir, withFeatureLock } from '../fs/product-fs-guard'

export const publicationsDir = 'CCLink 远程投稿'
const maxTotal = 64 * 1024 * 1024
export const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
const folderIndex = '.manuscript.json'
type Provider = Pick<RemoteProvider, 'readFile' | 'listFileTree' | 'readDocumentAsset'>

function compareFiles(expected: Map<string, string>, actual: Map<string, string>, origin: string) {
  for (const [name, hash] of expected) {
    if (!actual.has(name)) throw Error(origin + '文件缺失：' + name)
    if (actual.get(name) !== hash) throw Error(origin + '文件已更新，内容发生变化：' + name)
  }
  for (const name of actual.keys())
    if (!expected.has(name)) throw Error(origin + '目录已变化，新增文件：' + name)
}

function dependencies(source: string, text: string) {
  const refs = new Set<string>()
  for (const { destination } of collectImageReferences(finalDraftBody(text))) {
    const path = remoteDocumentReference({ path: '/project' }, '/project/' + source, destination)
    if (!path) throw Error('配图必须位于远程项目内：' + destination)
    const name = path.slice('/project/'.length)
    if (!name.split('/').every((part) => assetNameSchema.safeParse(part).success))
      throw Error('配图路径无效')
    if (!SUPPORTED_IMAGE_TYPES.has(extname(name).toLowerCase()) && !/\.gif$/i.test(name))
      throw Error('不支持的图片格式：' + name)
    refs.add(name)
    if (refs.size > 64) throw Error('配图超过 64 张：' + name)
  }
  return refs
}
export async function binary(
  provider: Pick<RemoteProvider, 'readDocumentAsset'>,
  ref: RemoteWorkspaceRef,
  path: string,
  limit: number,
  allowEmpty = false,
) {
  if (!provider.readDocumentAsset) throw Error('该远程连接不支持读取二进制素材：' + path)
  const data = await provider.readDocumentAsset(ref, path, limit).catch((error: unknown) => {
    throw Error(path + '：' + (error instanceof Error ? error.message : String(error)))
  })
  if (!data || (!allowEmpty && !data.byteLength)) throw Error('远程素材缺失或为空：' + path)
  if (data.byteLength > limit) throw Error('远程素材超过读取上限：' + path)
  return data
}

// Mirror inspectManuscript's root-body and traversal rules on the provider's visible tree.
// Read the raw children here: remoteFiles.list silently filters non-portable names.
async function folderFiles(
  provider: Provider,
  ref: RemoteWorkspaceRef,
  folder: string,
  check: () => void,
  original?: string,
) {
  const reader = remoteFiles(ref, provider, check)
  const files = new Map<string, number | undefined>()
  const bodies: string[] = []
  let count = 0
  async function visit(dir: string, depth: number) {
    if (depth > 8) throw Error('稿件目录超过 8 层：' + dir)
    check()
    const path = reader.absolute(dir)
    const result = await provider.listFileTree({ ref, path, depth: 1 })
    check()
    const tree = result.tree
    if (!result.success || tree?.path !== path || tree.type !== 'directory' || !tree.children)
      throw Error(
        '远程目录读取不完整：' + dir + ' ' + (result.remoteError?.message ?? result.error ?? ''),
      )
    const seen = new Set<string>()
    for (const entry of tree.children) {
      const name = dir + '/' + entry.name
      if (++count > 500) throw Error('稿件目录超过 500 项：' + name)
      if (entry.name.startsWith('.')) continue
      if (
        !assetNameSchema.safeParse(entry.name).success ||
        seen.has(entry.name) ||
        entry.path !== reader.absolute(name)
      )
        throw Error('远程文件路径无效或重复：' + name)
      seen.add(entry.name)
      if (entry.type === 'directory') await visit(name, depth + 1)
      else if (entry.type === 'file') {
        files.set(name, entry.size)
        if (depth === 0 && entry.name !== writingFiles.outline && isManuscript(entry.name))
          bodies.push(name)
      } else throw Error('稿件内不能包含链接或特殊文件：' + name)
    }
  }
  await visit(folder, 0)
  if (original && !bodies.includes(original)) throw Error('远程正文缺失或已改名：' + original)
  if (bodies.length !== 1)
    throw Error('请指定一篇 Markdown 或仅包含一篇正文的文件夹：' + (bodies.join('、') || folder))
  return { source: bodies[0], files }
}

export async function collectPublication(
  provider: Provider,
  ref: RemoteWorkspaceRef,
  path: string,
  check: () => void,
  temp?: string,
  original?: string,
) {
  const reader = remoteFiles(ref, provider, check)
  const selected = resolveRemoteWorkspaceFilePath(ref, path)
  if (!selected || path.split(/[\\/]/).includes('..')) throw Error('请选择远程项目内的稿件')
  const selection = selected.slice(ref.path.replace(/[\\/]+$/, '').length + 1).replaceAll('\\', '/')
  if (reader.absolute(selection) !== selected) throw Error('稿件路径不匹配')
  const folder = !isManuscript(selection)
  const includeFolder = folder && ref.transport === 'codexhost'
  const maximum = includeFolder ? PHONE_DELIVERY_MAX_BYTES : maxTotal
  const read = async (output?: string, previous?: string) => {
    const { source, files } = folder
      ? await folderFiles(provider, ref, selection, check, previous)
      : { source: selection, files: new Map<string, number | undefined>() }
    if (folder && !includeFolder) {
      for (const name of files.keys()) {
        if (name !== source && name !== selection + '/' + writingFiles.outline)
          throw Error('当前 CCLink 连接仅支持纯文字稿件，无法读取素材：' + name)
      }
      files.clear()
    }
    const text = await reader.read(source).catch((error: Error) => {
      throw Error(source + '：' + error.message)
    })
    if (!text.trim() || Buffer.byteLength(text) > 10 * 1024 * 1024)
      throw Error('远程稿件为空或超过 10 MB：' + source)
    const bodySize = files.get(source)
    if (includeFolder && bodySize !== undefined && bodySize !== Buffer.byteLength(text))
      throw Error('远程正文大小已变化：' + source)
    const refs = dependencies(source, text)
    files.delete(source)
    for (const name of refs) if (!files.has(name)) files.set(name, undefined)
    const hashes = new Map<string, string>()
    async function record(name: string, bytes: Uint8Array) {
      check()
      hashes.set(name, sha(bytes))
      if (!output) return
      const parts = name.split('/')
      const file = parts.pop()!
      const parent = await resolveSafeSubdir(output, parts, true)
      if (!parent) throw Error('快照目录已变化')
      await writeFile(join(parent, file), bytes, { flag: 'wx', mode: 0o400 })
    }
    await record(source, Buffer.from(text))
    let remaining = maximum - Buffer.byteLength(text)
    for (const [name, expected] of files) {
      check()
      const limit = refs.has(name) ? Math.min(remaining, MAX_IMAGE_BYTES) : remaining
      if (expected !== undefined) {
        if (!Number.isSafeInteger(expected) || expected < 0)
          throw Error('远程文件大小无效：' + name)
        if (expected > limit) {
          const reason =
            limit === remaining ? '稿件合计超过 ' + maximum / 1048576 + ' MB' : '引用图片超过 20 MB'
          throw Error(`${name}（${expected} 字节）：${reason}`)
        }
      }
      const data = await binary(provider, ref, reader.absolute(name), limit, !refs.has(name))
      if (expected !== undefined && data.byteLength !== expected)
        throw Error('远程素材大小已变化：' + name)
      await record(name, data)
      remaining -= data.byteLength
    }
    check()
    return { source, hashes }
  }
  // Only the first pass writes files. Neither pass retains binary data between files.
  const { source, hashes } = await read(temp, original)
  const second = await read(undefined, source)
  compareFiles(hashes, second.hashes, '远程')
  const index = includeFolder
    ? JSON.stringify({
        source,
        files: [...hashes.keys()].sort().map((name) => [name, hashes.get(name)]),
      })
    : null
  // Preserve the original body + reference order for old snapshots and single Markdown.
  const version = sha(index ?? JSON.stringify([...hashes]))
  if (temp && index) await writeFile(join(temp, folderIndex), index, { flag: 'wx', mode: 0o400 })
  return { source, version, hashes }
}

async function folderHashes(root: string, source: string, version: string) {
  if (
    !/^[a-f0-9]{64}$/.test(version) ||
    !isManuscript(source) ||
    !source.split('/').every((part) => assetNameSchema.safeParse(part).success)
  )
    throw Error('远程快照路径无效')
  const index = await readRegularTextStrict(root, ['快照-' + version], folderIndex)
  if (index === null) return null
  if (sha(index) !== version) throw Error('本机快照清单已变化：' + source)
  const manifest = JSON.parse(index)
  if (manifest.source !== source) throw Error('本机快照正文不匹配：' + source)
  return new Map<string, string>(manifest.files)
}

export async function verifyFrozenPublication(root: string, markdown: string) {
  if (basename(dirname(root)) !== publicationsDir || !/^[a-f0-9]{64}$/.test(basename(root))) return
  if ((await realpath(root)) !== root) throw Error('快照目录已变化')
  const [folder, ...parts] = relative(root, markdown).split(sep)
  if (!/^快照-[a-f0-9]{64}$/.test(folder)) throw Error('请选择原项目中的远程快照')
  const source = parts.join('/')
  const version = folder.slice('快照-'.length)
  const expected = await folderHashes(root, source, version)
  const dir = join(root, folder)
  let remaining = expected ? PHONE_DELIVERY_MAX_BYTES : maxTotal
  const load = async (name: string, limit: number) => {
    const file = await checkedManuscriptFile(root, join(dir, name)).catch((error: Error) => {
      throw Error(name + '：' + error.message)
    })
    if (file.size > Math.min(remaining, limit)) throw Error('快照文件超过上限：' + name)
    const bytes = await readFile(file.path)
    if (bytes.length !== file.size) throw Error('快照文件大小已变化：' + name)
    remaining -= bytes.length
    return bytes
  }
  const body = await load(source, 10 * 1024 * 1024)
  const hashes = new Map([[source, sha(body)]])
  const refs = dependencies(source, body.toString('utf8'))
  const names = new Set(refs)
  if (expected) {
    // Only the file list is needed. Platform and workspace ID affect the submission key alone.
    const manuscript = await inspectManuscript(root, 'snapshot', dirname(markdown), 'wechat')
    for (const file of manuscript.files)
      if (file.path !== markdown) names.add(relative(dir, file.path).split(sep).join('/'))
  }
  for (const name of names)
    hashes.set(name, sha(await load(name, refs.has(name) ? MAX_IMAGE_BYTES : remaining)))
  if (expected) compareFiles(expected, hashes, '本机快照')
  else if (sha(JSON.stringify([...hashes])) !== version)
    throw Error('本机快照已变化，请回到远程项目重新选择原稿')
  return { source, version }
}

export async function recheckPublication(
  root: string,
  provider: Provider,
  ref: RemoteWorkspaceRef,
  source: string,
  version: string,
  check: () => void,
) {
  const expected = await folderHashes(root, source, version)
  const latest = await collectPublication(
    provider,
    ref,
    expected ? posix.dirname(source) : source,
    check,
    undefined,
    source,
  )
  check()
  if (expected) compareFiles(expected, latest.hashes, '远程')
  if (latest.version !== version)
    throw Error('远程稿件或图片已更新，原快照已保留。请回到远程项目重新选择并核对。')
  const markdown = join(root, '快照-' + version, source)
  await verifyFrozenPublication(root, markdown)
  check()
  return { source, version, target: posix.dirname(source) === '.' ? markdown : dirname(markdown) }
}

export async function freezePublication(
  root: string,
  provider: Provider,
  ref: RemoteWorkspaceRef,
  path: string,
  check: () => void,
) {
  check()
  if ((await realpath(root)) !== root) throw Error('快照目录已变化')
  const temp = await mkdtemp(join(root, '.incoming-'))
  try {
    const { source, version } = await collectPublication(provider, ref, path, check, temp)
    const folder = '快照-' + version
    const markdown = join(root, folder, source)
    return await withFeatureLock(markdown, async () => {
      check()
      if ((await realpath(root)) !== root) throw Error('快照目录已变化')
      if (!(await resolveSafeSubdir(root, [folder], false))) await rename(temp, join(root, folder))
      await verifyFrozenPublication(root, markdown)
      check()
      return {
        source,
        version,
        target: posix.dirname(source) === '.' ? markdown : dirname(markdown),
      }
    })
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
