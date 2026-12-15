import { useFsStore } from '../stores/fs-store'
import { resolveFileTreeCreationParent } from './workspace-tree'

/**
 * 未命名草稿首次保存时的默认位置：文件树最后选中的文件夹（选中文件则取同级），否则项目根目录。
 * 没有打开本地项目时只给文件名，目录交给系统决定。
 */
export function resolveDraftSavePath(fileName: string): string {
  const { workspacePath, tree, selectedPath, lastSelectedPath } = useFsStore.getState()
  if (!workspacePath) return fileName
  const directory = resolveFileTreeCreationParent(
    workspacePath,
    tree,
    selectedPath ?? lastSelectedPath,
  )
  return `${directory.replace(/\/+$/, '')}/${fileName}`
}
