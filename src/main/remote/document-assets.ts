import { parse } from 'parse5'
import { fileExtension, fileFormat, imageMimeTypeForExtension } from '../../shared/file-types'
import {
  remoteDocumentReference,
  resolveRemoteWorkspaceFilePath,
} from '../../shared/remote-file-path'
import type { RemoteProvider } from '../../shared/remote-protocol'
import { REMOTE_ERROR_CODE } from '../../shared/remote-error'
import type { RemoteWorkspaceRef } from '../../shared/workspace-ref'

const MB = 1024 * 1024
const MAX_ASSETS = 64
const MIMES: Record<string, string> = {
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
}
export interface DocumentAsset {
  type: string
  data: Uint8Array
}
const decoder = new TextDecoder('utf-8', { fatal: true })

function* dependencies(text: string, type: string): Generator<string> {
  if (type === 'text/css') {
    const references = /(?:url\(\s*|@import\s+)(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^"'\s()]+))/gi
    for (const item of text.matchAll(references)) yield item[1] ?? item[2] ?? item[3]
  } else if (type === 'text/javascript') {
    for (const item of text.matchAll(/\b(?:import\s*|from\s*)['"](\.{1,2}\/[^'"\n]+)['"]/g))
      yield item[1]
  } else if (type === 'text/html') {
    const nodes = [...parse(text).childNodes]
    while (nodes.length) {
      const node = nodes.pop()!
      if (!('childNodes' in node)) continue
      for (const child of node.childNodes) nodes.push(child)
      if (!('attrs' in node)) continue
      const attr = (name: string) => node.attrs.find((a) => a.name === name)?.value
      const src = attr('src')
      if (src && ['img', 'script', 'source'].includes(node.tagName)) yield src
      if (node.tagName === 'link' && attr('rel')?.toLowerCase() === 'stylesheet' && attr('href'))
        yield attr('href')!
      if (attr('style')) yield* dependencies(attr('style')!, 'text/css')
      if (node.tagName === 'style' || (node.tagName === 'script' && attr('type') === 'module')) {
        for (const child of node.childNodes)
          if ('value' in child)
            yield* dependencies(
              child.value,
              node.tagName === 'style' ? 'text/css' : 'text/javascript',
            )
      }
    }
  }
}

export function documentRoute(ref: RemoteWorkspaceRef, path: string) {
  const relative = path.slice(ref.path.replace(/[\\/]+$/, '').length).replace(/\\/g, '/')
  return relative.split('/').map(encodeURIComponent).join('/')
}

/** Build a closed snapshot. Guest requests can only look up these bytes; they never invoke a provider. */
export async function collectDocument(
  provider: RemoteProvider,
  ref: RemoteWorkspaceRef,
  path: string,
  text: string,
  active: () => boolean,
  previousAssets?: ReadonlyMap<string, DocumentAsset>,
) {
  if (
    fileFormat(path) !== 'html' ||
    resolveRemoteWorkspaceFilePath(ref, path) !== path ||
    !text.trim() ||
    text.includes('\0')
  )
    throw Error('文件不是完整的 HTML')
  let remaining = 24 * MB
  const missing = new Set<string>()
  const assets = new Map<string, DocumentAsset>()
  const seen = new Set([path])
  const started = Date.now()
  function check() {
    if (!active() || Date.now() - started > 20000) throw Error('预览已取消或超时')
  }
  async function read(target: string, type: string) {
    check()
    const size = Math.min(remaining, type.startsWith('text/') ? 2 * MB : 10 * MB)
    if (size <= 0) throw Error('资源超过上限')
    let data: Uint8Array | null
    if (provider.readDocumentAsset) data = await provider.readDocumentAsset(ref, target, size)
    else {
      if (!type.startsWith('text/') && type !== 'image/svg+xml') throw Error('设备仅支持文本')
      const res = await provider.readFile({ ref, path: target })
      if (!res.success && res.remoteError?.code === REMOTE_ERROR_CODE.FILE_NOT_FOUND) return null
      if (!res.success || !res.file?.complete) throw Error('文件未读完')
      data = Buffer.from(res.file.content)
    }
    check()
    if (data === null) return null
    if (data.byteLength > size) throw Error('资源超过上限')
    remaining -= data.byteLength
    return data
  }
  const bytes = await read(path, 'text/html')
  if (!bytes) throw Error('网页文件不存在')
  const root = decoder.decode(bytes)
  if (root !== text) throw Error('文件已变化，重新读取后再预览')
  async function collect(parent: string, body: string, type: string, depth: number) {
    for (const raw of dependencies(body, type)) {
      check()
      if (!raw || /^(?:data:|#)/i.test(raw)) continue
      if (seen.size > MAX_ASSETS || missing.size >= 12 || depth > 6) {
        missing.add('依赖过多或嵌套过深')
        return
      }
      const target = remoteDocumentReference(ref, parent, raw)
      const name = raw.split(/[?#]/)[0].slice(0, 100)
      if (!target) {
        missing.add('已阻止外部或越界引用')
        continue
      }
      if (seen.has(target)) continue
      seen.add(target)
      const ext = fileExtension(target)
      const mime = imageMimeTypeForExtension(ext) ?? MIMES[ext]
      if (!mime) {
        missing.add(name)
        continue
      }
      const route = documentRoute(ref, target)
      const data = await read(target, mime).catch((error: unknown) => {
        // A failed read cannot prove a previously loaded dependency disappeared.
        if (previousAssets?.has(route)) throw error
        return null
      })
      if (data === null) {
        missing.add(name)
        continue
      }
      let nested: string | undefined
      try {
        if (mime.startsWith('text/')) nested = decoder.decode(data)
      } catch {
        missing.add(name)
        continue
      }
      assets.set(route, { type: mime, data })
      if (nested) await collect(target, nested, mime, depth + 1)
    }
  }
  await collect(path, root, 'text/html', 0)
  check()
  return { assets, missing: [...missing], route: documentRoute(ref, path), root }
}
