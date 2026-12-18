import { IconChevronDown, IconChevronRight, IconFolder } from '../common/Icons'
import { getModelFileIcon, isModelFileExtension } from '../../utils/model-files'
import { isGerberFileExtension } from '../../utils/hardware-files'

/** 文件扩展名 → 图标映射 */
const FILE_ICONS: Record<string, string> = {
  '.md': '📝',
  '.txt': '📄',
  '.tsx': '⚛️',
  '.ts': '⚛️',
  '.js': '📜',
  '.css': '🎨',
  '.json': '📋',
  '.html': '🌐',
  '.htm': '🌐',
  '.py': '🐍',
  '.pdf': '📕',
  '.doc': '📘',
  '.docx': '📘',
  '.xls': '📊',
  '.xlsx': '📊',
  '.ppt': '📽️',
  '.pptx': '📽️',
  '.odt': '📘',
  '.ods': '📊',
  '.odp': '📽️',
  '.pages': '📘',
  '.numbers': '📊',
  '.key': '📽️',
  '.png': '🖼️',
  '.jpg': '🖼️',
  '.jpeg': '🖼️',
  '.webp': '🖼️',
  '.bmp': '🖼️',
  '.svg': '🖼️',
  '.mp4': '🎬',
  '.mov': '🎬',
  '.webm': '🎬',
  '.m4v': '🎬',
  '.mp3': '🎵',
  '.wav': '🎵',
  '.m4a': '🎵',
  '.aac': '🎵',
  '.flac': '🎵',
  '.ogg': '🎵',
  '.opus': '🎵',
  '.zip': '🗜️',
  '.tar': '🗜️',
  '.gz': '🗜️',
  '.tgz': '🗜️',
  '.7z': '🗜️',
  '.rar': '🗜️',
}

type TreeEntry = { type: 'directory' | 'file'; name: string; extension?: string }

export function getFileIcon(node: TreeEntry): string {
  if (node.type === 'directory') return ''
  const dot = node.name.lastIndexOf('.')
  const extension = node.extension ?? (dot > 0 ? node.name.slice(dot).toLowerCase() : '')
  if (isGerberFileExtension(extension)) return '🧩'
  if (isModelFileExtension(extension)) return getModelFileIcon(extension)
  return FILE_ICONS[extension] ?? '📄'
}

export function FileTreeIcons({ node, expanded }: { node: TreeEntry; expanded?: boolean }) {
  const directory = node.type === 'directory'
  return (
    <>
      <span className="file-tree-arrow" aria-hidden="true">
        {directory && (expanded ? <IconChevronDown size={10} /> : <IconChevronRight size={10} />)}
      </span>
      <span className="file-tree-icon" aria-hidden="true">
        {directory ? (
          <IconFolder size={14} />
        ) : (
          <span style={{ fontSize: 14 }}>{getFileIcon(node)}</span>
        )}
      </span>
    </>
  )
}
