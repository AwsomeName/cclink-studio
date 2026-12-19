import { detectImagePreview } from './image-preview'
import {
  fileExtension,
  type fileFormat,
  isAppleIWorkFileExtension,
  isNativeMediaPreviewFileExtension,
  isVideoFileExtension,
  mediaMimeTypeForExtension,
} from '../../shared/file-types'
import { ALTIUM_MAX_FILE_BYTES, type AltiumRenderOptions } from '../../shared/altium-preview'
import type { RemoteFilePreview } from '../../shared/remote-protocol'
import { renderAltiumPreview } from '../altium/altium-preview'
import { projectDocuments } from '../altium/project-documents'
import { previewOffice } from './office-preview'
import type { FsRenderResult } from '../../shared/ipc/fs'

function pdfPreview(
  path: string,
  fileName: string,
  buffer: Buffer,
): Extract<FsRenderResult, { kind: 'pdf' }> {
  return {
    kind: 'pdf',
    content: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength),
    encoding: 'binary',
    mimeType: 'application/pdf',
    fileName,
    path,
  }
}

type PreviewInput = {
  path: string
  fileName: string
  format: ReturnType<typeof fileFormat>
  options?: AltiumRenderOptions
  readBytes: (limit?: number) => Promise<Buffer>
  verifyReference: (name: string) => Promise<string>
  revalidate: () => void | Promise<unknown>
}
type LocalInput = PreviewInput & { kind: 'local'; size: () => Promise<number> }
type RemoteInput = PreviewInput & {
  kind: 'remote'
  bytes: number
  openStream: (mime: string) => { id: string; url: string } | string
  convertOffice: (limit: number) => Promise<Buffer | string>
}

const MiB = 1024 * 1024
function isPdf(data: Buffer) {
  return data.subarray(0, 5).equals(Buffer.from('%PDF-'))
}

export function unsupportedPreview(path: string, fileName: string, reason: string, bytes?: number) {
  return {
    kind: 'unsupported' as const,
    path,
    fileName,
    reason: bytes === undefined ? reason : reason + ' · ' + bytes.toLocaleString() + ' 字节',
  }
}

// Only the source can authorize reads, resolve sibling paths or issue a stream handle.
export function renderSharedPreview(source: LocalInput): Promise<FsRenderResult | null>
export function renderSharedPreview(source: RemoteInput): Promise<RemoteFilePreview | null>
export async function renderSharedPreview(
  source: LocalInput | RemoteInput,
): Promise<FsRenderResult | RemoteFilePreview | null> {
  const { path, fileName, format, readBytes } = source
  const unsupported = (reason: string) =>
    unsupportedPreview(path, fileName, reason, source.kind === 'remote' ? source.bytes : undefined)
  switch (format) {
    case 'unsupported': {
      const ext = fileExtension(fileName)
      if (isAppleIWorkFileExtension(ext))
        return unsupported(
          source.kind === 'remote'
            ? '暂不支持 iWork 预览，请下载后使用系统应用打开。'
            : 'Apple iWork 文件当前不内置解析器。请用系统应用打开，或导出为 docx/xlsx/pptx 后再预览。',
        )
      if (source.kind === 'remote') return unsupported('压缩包不做内置预览，请下载到本机后解压。')
      return unsupported(
        ext === '.zip'
          ? 'zip 文件不做内置预览。请在文件树中右键选择“解压到同名文件夹”。'
          : '该压缩格式本轮不做内置预览。可用系统应用打开，或转换为 zip 后使用右键解压。',
      )
    }
    case 'image': {
      if (source.kind === 'remote' && source.bytes > 10 * MiB) return unsupported('图片超过 10 MiB')
      return (
        detectImagePreview(path, fileName, await readBytes()) ?? unsupported('无法识别图片格式')
      )
    }
    case 'pdf': {
      if (source.kind === 'remote' && source.bytes > 32 * MiB) return unsupported('PDF 超过 32 MiB')
      const data = await readBytes()
      return isPdf(data) ? pdfPreview(path, fileName, data) : unsupported('无法识别 PDF')
    }
    case 'office': {
      const limit = 10 * MiB
      if (source.kind === 'remote' && source.bytes > limit)
        return unsupported('Office 文件超过 10 MiB')
      const result = await previewOffice(path, fileName, source)
      await source.revalidate()
      if (source.kind === 'local')
        return (
          result ??
          unsupported(
            '该 Office/OpenDocument 文件暂不做内置预览。docx/pptx/xlsx 已支持只读内容预览，旧版 doc/xls/ppt 请另存为新格式或用系统应用打开。',
          )
        )
      if (result && result.kind !== 'unsupported') return result
      const pdf = await source.convertOffice(limit)
      await source.revalidate()
      if (typeof pdf === 'string') return unsupported(pdf)
      return pdf.length <= limit && isPdf(pdf)
        ? pdfPreview(path, fileName, pdf)
        : unsupported('无法核验 PDF 或源文件已变化')
    }
    case 'altium': {
      if (source.kind === 'remote' && source.bytes > ALTIUM_MAX_FILE_BYTES)
        return unsupported('Altium 文件超过 32 MiB')
      const data = await readBytes(ALTIUM_MAX_FILE_BYTES)
      let drawing
      try {
        drawing = await renderAltiumPreview({
          bytes: data,
          path,
          fileName,
          options: source.options,
        })
      } catch (error) {
        if (source.kind === 'local') throw error
        await source.revalidate()
        return unsupported('图纸无法解析或超过解析资源上限')
      }
      await source.revalidate()
      if (drawing.kind !== 'project-references') return drawing
      if (source.kind === 'remote' && drawing.references.length > 64)
        return unsupported('工程引用超过 64 项，请下载工程查看')
      const documents = await projectDocuments(drawing.references, source.verifyReference)
      await source.revalidate()
      return { kind: 'altium-project', path, fileName, documents }
    }
    case 'media': {
      const ext = fileExtension(fileName)
      const mimeType = mediaMimeTypeForExtension(ext)
      const mediaKind = isVideoFileExtension(ext) ? 'video' : 'audio'
      const native = isNativeMediaPreviewFileExtension(ext)
      if (source.kind === 'remote') {
        if (!native || !mimeType) return unsupported('该媒体格式暂不支持内嵌预览')
        const handle = source.openStream(mimeType)
        return typeof handle === 'string'
          ? unsupported(handle)
          : { kind: 'stream', mediaKind, ...handle }
      }
      const videoTooLarge = mediaKind === 'video' && (await source.size()) > 300 * MiB
      const playable = native && !videoTooLarge
      return {
        kind: 'media',
        path,
        fileName,
        mimeType,
        mediaKind,
        playable,
        ...(playable
          ? { content: (await readBytes()).toString('base64'), encoding: 'base64' as const }
          : {
              reason: videoTooLarge
                ? '视频超过 300MB，本地内嵌预览暂不加载。可用系统播放器打开，或后续改为流式预览。'
                : '该媒体格式未纳入本轮内嵌预览。可用系统播放器打开，或转码为 mp4/mov/webm/m4v 后预览。',
            }),
      }
    }
    default:
      return null
  }
}
