export { getTabTypeForFile } from '@shared/local-open'
export { isModelFileExtension } from '@shared/file-types'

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
