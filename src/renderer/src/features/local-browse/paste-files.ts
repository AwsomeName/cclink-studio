import { MAX_PASTE_FILES as MAX_ITEMS } from '@shared/local-open'
import { AGENT_IMAGE_ACCEPT } from '../agent-conversations/image-attachments'

const IMAGE_TYPES = new Set(AGENT_IMAGE_ACCEPT.split(','))
const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp)$/i

// An inaccessible clipboard file can still advertise Files and a plain-text
// fallback. Never turn that fallback into a path or text sent to a conversation.
export function hasClipboardFiles(data: DataTransfer): boolean {
  return data.files.length > 0 || !!data.types?.includes('Files')
}

export function classifyPaste(
  files: readonly File[],
  getPath: (file: File) => string,
): { files: File[]; paths: string[]; errors: string[] } {
  const result: { files: File[]; paths: string[]; errors: string[] } = {
    files: [],
    paths: [],
    errors: [],
  }
  if (files.length > MAX_ITEMS) {
    result.errors.push(`一次最多处理 ${MAX_ITEMS} 项，当前为 ${files.length} 项，已全部拒绝。`)
    return result
  }
  const seen = new Set<string>()
  for (const file of files) {
    const isImage = file.type
      ? IMAGE_TYPES.has(file.type.toLowerCase())
      : IMAGE_EXTENSION.test(file.name)
    const label = file.name || '未命名文件'
    let path = ''
    try {
      path = getPath(file)
    } catch {
      if (!isImage) {
        result.errors.push(`无法添加“${label}”：读取文件路径失败。`)
        continue
      }
    }
    if (!isImage && !path.startsWith('/')) {
      result.errors.push(`无法添加“${label}”：未取得有效的绝对路径。`)
      continue
    }
    if (path) {
      if (seen.has(path)) continue
      seen.add(path)
    }
    if (isImage) result.files.push(file)
    else result.paths.push(path)
  }
  return result
}
