import { extname, isAbsolute } from 'node:path'
import type { AltiumProjectPreview } from '../../shared/altium-preview'

function isDrawing(path: string) {
  return ['.schdoc', '.pcbdoc'].includes(extname(path).toLowerCase())
}

/** Only the source can verify an item's actual path and read grant. */
export async function projectDocuments(
  references: string[],
  verify: (relative: string) => Promise<string>,
) {
  const documents: AltiumProjectPreview['documents'] = []
  for (const name of references) {
    const normalized = name.replace(/\\/g, '/')
    if (
      !normalized ||
      normalized.includes('\0') ||
      isAbsolute(normalized) ||
      /^[a-z]:/i.test(normalized)
    ) {
      documents.push({
        name,
        status: 'unavailable',
        reason: '不自动打开绝对路径或无效工程引用',
      })
      continue
    }
    try {
      // Check both the requested type and the resolved (possibly symlinked) target.
      const target = isDrawing(normalized) ? await verify(normalized) : null
      if (!target || !isDrawing(target)) {
        documents.push({ name, status: 'unsupported', reason: '当前只预览原理图和 PCB 图纸' })
      } else {
        documents.push({ name, path: target, status: 'ready' })
      }
    } catch {
      documents.push({
        name,
        status: 'unavailable',
        reason: '文件缺失或不在当前工作区授权范围内',
      })
    }
  }
  return documents
}
