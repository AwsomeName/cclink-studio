import { fileExtension, fileFormat } from '@shared/file-types'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { RemoteStatus, RemoteFilePreview } from '@shared/remote-protocol'
import type { AltiumRenderOptions } from '@shared/altium-preview'

type RemoteDocument =
  | Extract<RemoteFilePreview, { kind: 'text' }>
  | { kind: 'preview'; result: Exclude<RemoteFilePreview, { kind: 'text' }>; release?: () => void }

export function remoteFileSource(ref: RemoteWorkspaceRef, status: RemoteStatus) {
  const caps = status.capabilities.file
  const api = window.cclinkStudio.remote
  const preview = async (path: string, options?: AltiumRenderOptions) => {
    const response = await api.preview({ ref, path, options })
    if (!response.success) throw Error(response.error.message)
    return response.value
  }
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
    download: caps.download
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
    async image(path: string) {
      if (!caps.preview && fileExtension(path) !== '.svg')
        throw Error('当前连接只能读取文本，无法加载图片')
      if (fileFormat(path) !== 'image') throw Error('不支持的图片格式')
      const value = await preview(path)
      const result = value.kind === 'text' && value.complete ? value.rendered : value
      if (!result || result.kind !== 'image')
        throw Error(result?.kind === 'unsupported' ? result.reason : '无法读取图片')
      return 'data:' + result.mimeType + ';base64,' + result.content
    },
  }
}
export type RemoteFileSource = ReturnType<typeof remoteFileSource>
