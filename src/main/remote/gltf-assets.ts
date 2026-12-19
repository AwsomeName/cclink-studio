import type { RemoteWorkspaceRef } from '../../shared/workspace-ref'
import { remoteDocumentReference } from '../../shared/remote-file-path'
import { fileExtension, imageMimeTypeForExtension } from '../../shared/file-types'

/** Resolve external glTF buffers/textures before handing a self-contained file to Three.js. */
export async function inlineGltfAssets(
  ref: RemoteWorkspaceRef,
  path: string,
  bytes: Buffer,
  read?: (target: string, limit: number) => Promise<Buffer>,
) {
  const model = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  const cached = new Map<string, string>()
  let remaining = 24 * 1024 * 1024
  for (const key of ['buffers', 'images']) {
    const items = model[key] ?? []
    if (!Array.isArray(items) || items.length > 4096) throw Error()
    for (const item of items) {
      const uri = item.uri
      if (uri === undefined || /^data:/i.test(uri)) continue
      if (!read || typeof uri !== 'string') throw Error()
      const target = remoteDocumentReference(ref, path, uri)
      if (!target) throw Error()
      const ext = fileExtension(target)
      const mime =
        key === 'images'
          ? imageMimeTypeForExtension(ext)
          : ext === '.bin'
            ? 'application/octet-stream'
            : null
      if (!mime || mime === 'image/svg+xml') throw Error()
      let data = cached.get(target)
      if (!data) {
        if (cached.size >= 32 || remaining <= 0) throw Error()
        const file = await read(target, remaining)
        if (!file.length || file.length > remaining) throw Error()
        data = 'data:' + mime + ';base64,' + file.toString('base64')
        cached.set(target, data)
      }
      remaining -= Math.ceil(data.length * 0.75)
      if (remaining < 0) throw Error()
      item.uri = data
    }
  }
  return Buffer.from(JSON.stringify(model))
}
