import type { TabType } from '../types'
import { fileFormat } from '@shared/file-types'
export { isModelFileExtension } from '@shared/file-types'

export function getTabTypeForFile(extension?: string): TabType {
  switch (fileFormat(extension ?? '')) {
    case 'model':
      return 'model'
    case 'markdown':
    case 'text':
    case 'html':
    case 'gerber':
      return 'editor'
    default:
      return 'file-preview'
  }
}

export function getModelFileIcon(extension?: string): string {
  switch ((extension ?? '').toLowerCase()) {
    case '.fbx':
      return '🧊'
    case '.glb':
    case '.gltf':
      return '⬢'
    case '.stl':
      return '△'
    case '.3mf':
      return '▣'
    case '.step':
    case '.stp':
      return '⚙'
    default:
      return '📦'
  }
}
