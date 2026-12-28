import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, posix, relative, sep } from 'node:path'
import {
  remoteDocumentReference,
  resolveRemoteWorkspaceFilePath,
} from '../../shared/remote-file-path'
import { finalDraftBody } from '../../shared/article-publishing/final-draft'
import { isManuscript } from '../../shared/article-publishing/submission'
import { assetNameSchema } from '../../shared/promotion-assets'
import { writingFiles } from '../../shared/promotion-writing'
import { remoteFiles } from '../../shared/promotion-remote'
import type { RemoteWorkspaceRef } from '../../shared/workspace-ref'
import type { RemoteProvider } from '../../shared/remote-protocol'
import { collectImageReferences } from '../article-publishing/image-references'
import { checkedManuscriptFile } from '../article-publishing/manuscript'
import { MAX_IMAGE_BYTES, SUPPORTED_IMAGE_TYPES } from '../article-publishing/publishing-media'
import { resolveSafeSubdir, withFeatureLock } from '../fs/product-fs-guard'

export const publicationsDir = 'CCLink 远程投稿'
const maxTotal = 64 * 1024 * 1024
export const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
function version(files: Map<string, Uint8Array>) {
  return sha(JSON.stringify(Array.from(files, ([path, data]) => [path, sha(data)])))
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
    if (refs.size > 64) throw Error('配图超过 64 张')
  }
  return refs
}
export async function binary(
  provider: Pick<RemoteProvider, 'readDocumentAsset'>,
  ref: RemoteWorkspaceRef,
  path: string,
  limit: number,
) {
  if (!provider.readDocumentAsset)
    throw Error('该远程连接不支持读取二进制素材，不能核对配图或素材版本')
  const data = await provider.readDocumentAsset(ref, path, limit)
  if (!data?.byteLength) throw Error('远程素材缺失或为空：' + path)
  if (data.byteLength > limit) throw Error('远程素材超过读取上限：' + path)
  return data
}
export async function collectPublication(
  provider: Pick<RemoteProvider, 'readFile' | 'listFileTree' | 'readDocumentAsset'>,
  ref: RemoteWorkspaceRef,
  path: string,
  check: () => void,
) {
  const reader = remoteFiles(ref, provider, check)
  const selected = resolveRemoteWorkspaceFilePath(ref, path)
  if (!selected || path.split(/[\\/]/).includes('..')) throw Error('请选择远程项目内的稿件')
  let source = selected.slice(ref.path.replace(/[\\/]+$/, '').length + 1).replaceAll('\\', '/')
  if (reader.absolute(source) !== selected) throw Error('稿件路径不匹配')
  if (!isManuscript(source)) {
    const entries = (await reader.list(source)).filter(
      (e) => e.type === 'file' && e.name !== writingFiles.outline && isManuscript(e.name),
    )
    if (entries.length !== 1) throw Error('请指定一篇 Markdown 或仅包含一篇正文的文件夹')
    source += '/' + entries[0].name
  }
  const read = async () => {
    const text = await reader.read(source)
    const files = new Map<string, Uint8Array>([[source, Buffer.from(text)]])
    let remaining = maxTotal - Buffer.byteLength(text)
    if (!text.trim() || Buffer.byteLength(text) > 10 * 1024 * 1024)
      throw Error('远程稿件为空或超过 10 MB')
    for (const name of dependencies(source, text)) {
      check()
      const bytes = await binary(
        provider,
        ref,
        reader.absolute(name),
        Math.min(MAX_IMAGE_BYTES, remaining),
      )
      check()
      files.set(name, bytes)
      remaining -= bytes.byteLength
    }
    return files
  }
  const files = await read()
  const hash = version(files)
  if (version(await read()) !== hash) throw Error('远程稿件或图片已更新，请重新核对')
  return { files, source, version: hash }
}

export async function verifyFrozenPublication(root: string, markdown: string) {
  if (basename(dirname(root)) !== publicationsDir || !/^[a-f0-9]{64}$/.test(basename(root))) return
  if ((await realpath(root)) !== root) throw Error('快照目录已变化')
  const [folder, ...parts] = relative(root, markdown).split(sep)
  if (!/^快照-[a-f0-9]{64}$/.test(folder)) throw Error('请选择原项目中的远程快照')
  const source = parts.join('/')
  const dir = join(root, folder)
  const load = async (name: string, limit: number) => {
    const file = await checkedManuscriptFile(root, join(dir, name))
    if (file.size > limit) throw Error('快照文件过大')
    return readFile(file.path)
  }
  const body = await load(source, 10 * 1024 * 1024)
  const files = new Map<string, Uint8Array>([[source, body]])
  for (const name of dependencies(source, body.toString('utf8')))
    files.set(name, await load(name, MAX_IMAGE_BYTES))
  if ('快照-' + version(files) !== folder) throw Error('本机快照已变化，请回到远程项目重新选择原稿')
  return { source, version: folder.slice('快照-'.length) }
}

export async function freezePublication(
  root: string,
  data: Awaited<ReturnType<typeof collectPublication>>,
  check: () => void,
) {
  const folder = '快照-' + data.version
  const markdown = join(root, folder, data.source)
  return withFeatureLock(markdown, async () => {
    check()
    if ((await realpath(root)) !== root) throw Error('快照目录已变化')
    if (!(await resolveSafeSubdir(root, [folder], false))) {
      const temp = await mkdtemp(join(root, '.incoming-'))
      try {
        for (const [name, bytes] of data.files) {
          check()
          const path = join(temp, ...name.split('/'))
          await mkdir(dirname(path), { recursive: true, mode: 0o700 })
          await writeFile(path, bytes, { flag: 'wx', mode: 0o400 })
        }
        check()
        if ((await realpath(root)) !== root) throw Error('快照目录已变化')
        await rename(temp, join(root, folder))
      } finally {
        await rm(temp, { recursive: true, force: true })
      }
    }
    await verifyFrozenPublication(root, markdown)
    check()
    return posix.dirname(data.source) === '.' ? markdown : dirname(markdown)
  })
}
