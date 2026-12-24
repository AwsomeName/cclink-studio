import { fileExtension, fileFormat } from '@shared/file-types'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { RemoteStatus, RemoteFilePreview } from '@shared/remote-protocol'
import type { AltiumRenderOptions } from '@shared/altium-preview'

type RemoteDocument =
  | Extract<RemoteFilePreview, { kind: 'text' }>
  | { kind: 'preview'; result: Exclude<RemoteFilePreview, { kind: 'text' }>; release?: () => void }

async function previewRemoteFile(
  ref: RemoteWorkspaceRef,
  path: string,
  options?: AltiumRenderOptions,
) {
  const response = await window.cclinkStudio.remote.preview({ ref, path, options })
  if (!response.success) throw Error(response.error.message)
  return response.value
}

export async function loadRemoteImage(ref: RemoteWorkspaceRef, canPreview: boolean, path: string) {
  if (!canPreview && fileExtension(path) !== '.svg')
    throw Error('当前连接只能读取文本，无法加载图片')
  if (fileFormat(path) !== 'image') throw Error('不支持的图片格式')
  const value = await previewRemoteFile(ref, path)
  const result = value.kind === 'text' && value.complete ? value.rendered : value
  if (!result || result.kind !== 'image')
    throw Error(result?.kind === 'unsupported' ? result.reason : '无法读取图片')
  return 'data:' + result.mimeType + ';base64,' + result.content
}

function sameBytes(a: ArrayBufferView, b: ArrayBufferView) {
  if (a.byteLength !== b.byteLength) return false
  const left = new Uint8Array(a.buffer, a.byteOffset, a.byteLength)
  const right = new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
  for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return false
  return true
}

// Compare IPC data without rebuilding large drawing or spreadsheet arrays on each reset.
function samePreviewData(previous: unknown, next: unknown): boolean {
  if (Object.is(previous, next)) return true
  if (!previous || !next || typeof previous !== 'object' || typeof next !== 'object') return false
  if (previous.constructor !== next.constructor) return false
  if (ArrayBuffer.isView(previous) && ArrayBuffer.isView(next)) return sameBytes(previous, next)
  if (Array.isArray(previous) && Array.isArray(next)) {
    if (previous.length !== next.length) return false
    for (let i = 0; i < next.length; i++) if (!samePreviewData(previous[i], next[i])) return false
    return true
  }
  if (next.constructor !== Object) return false
  const before = previous as Record<string, unknown>
  const after = next as Record<string, unknown>
  const keys = Object.keys(after)
  return (
    keys.length === Object.keys(before).length &&
    keys.every((key) => Object.hasOwn(before, key) && samePreviewData(before[key], after[key]))
  )
}

export function keepUnchanged<T>(previous: T, next: T): T {
  return samePreviewData(previous, next) ? previous : next
}

export function remoteFileSource(ref: RemoteWorkspaceRef, status: RemoteStatus) {
  const caps = status.capabilities.file
  const api = window.cclinkStudio.remote
  const preview = (path: string, options?: AltiumRenderOptions) =>
    previewRemoteFile(ref, path, options)
  async function read(path: string): Promise<RemoteDocument> {
    if (status.state !== 'online' || !caps.read)
      throw Error(status.remoteError?.message || '远程文件服务不可用，请检查连接后重试')
    const result = await preview(path)
    if (result.kind === 'text') return result
    return {
      kind: 'preview',
      result,
      release:
        result.kind === 'stream'
          ? () => void api.closeMedia({ ref, id: result.id }).catch(() => {})
          : undefined,
    }
  }
  return {
    read,
    download:
      caps.read && caps.download
        ? async (path: string) => {
            const response = await api.download({ ref, path })
            if (!response.success) throw Error(response.error.message)
          }
        : undefined,
    async drawing(path: string, options: AltiumRenderOptions) {
      const result = await preview(path, options)
      if (result.kind !== 'altium-drawing') throw Error('图纸已变化，请重新读取')
      return result
    },
  }
}
export type RemoteFileSource = ReturnType<typeof remoteFileSource>
