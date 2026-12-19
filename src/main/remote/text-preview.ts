import type { RemoteTextProjection } from '../../shared/remote-protocol'
import type { RemoteWorkspaceRef } from '../../shared/workspace-ref'
import { fileExtension, fileFormat } from '../../shared/file-types'
import { detectImagePreview } from '../fs/image-preview'
import { parseGerberLayerGeometry } from '../hardware/gerber-geometry'
import { inlineGltfAssets } from './gltf-assets'

export function gerberPreview(path: string, entry: string, content: string) {
  return {
    kind: 'gerber' as const,
    geometry: parseGerberLayerGeometry({ packagePath: path, entry, content, truncated: false }),
  }
}

// Text-only providers have no byte or dependency channel. Never turn a partial
// response into a drawing, or reconstruct arbitrary binary formats from text.
export async function projectRemoteText(
  ref: RemoteWorkspaceRef,
  path: string,
  text: string,
): Promise<RemoteTextProjection | undefined> {
  const ext = fileExtension(path)
  const name = path.split(/[\\/]/).pop()!
  if (!text || text.includes('\0') || Buffer.byteLength(text) > 2 * 1024 * 1024) return
  if (ext === '.svg') return detectImagePreview(path, name, Buffer.from(text)) ?? undefined
  if (fileFormat(path) === 'gerber') return gerberPreview(path, name, text)
  if (ext === '.gltf') {
    const data = await inlineGltfAssets(ref, path, Buffer.from(text))
    return { kind: 'model', extension: ext, content: data.toString('base64') }
  }
  if (
    (ext === '.stl' && /^\s*solid\b/i.test(text)) ||
    (ext === '.fbx' && /^\s*;\s*FBX/i.test(text))
  ) {
    return { kind: 'model', extension: ext, content: Buffer.from(text).toString('base64') }
  }
}
