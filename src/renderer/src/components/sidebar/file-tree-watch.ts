import type { FsWatchDirEvent } from '@shared/ipc/fs'
import { findFileTreeNode, type FileTreeNode } from '../../utils/workspace-tree'

/**
 * 把递归文件监听事件收敛成需要重读的目录。
 * 项目现场和 Git 自身会高频写入，但它们不属于文件树的用户内容变化。
 */
export function getFileTreeRefreshDirectory(
  workspacePath: string,
  event: FsWatchDirEvent,
): string | null {
  const filePath = event.filePath
  if (filePath !== workspacePath && !filePath.startsWith(workspacePath + '/')) return null

  const relativePath = filePath.slice(workspacePath.length).replace(/^\/+/, '')
  if (
    relativePath === '.git' ||
    relativePath.startsWith('.git/') ||
    relativePath === '.cclink-studio/project.json' ||
    relativePath.startsWith('.cclink-studio/project.json.') ||
    relativePath === '.cclink-studio/state' ||
    relativePath.startsWith('.cclink-studio/state/')
  ) {
    return null
  }

  const separatorIndex = filePath.lastIndexOf('/')
  const parentPath = separatorIndex > 0 ? filePath.slice(0, separatorIndex) : workspacePath
  return parentPath.startsWith(workspacePath) ? parentPath : workspacePath
}

/**
 * 只重读文件树里已经加载过子节点的目录。
 * Agent 跑测试时会在从未展开的目录里成批创建再删除临时目录；为这些目录逐个读盘既
 * 不改变可见内容，又会在目录已删除时打出成百上千条失败。未加载的目录展开时会自己读取。
 */
export function isLoadedFileTreeDirectory(
  workspacePath: string,
  tree: FileTreeNode[],
  directory: string,
): boolean {
  if (directory === workspacePath) return true
  return findFileTreeNode(tree, directory)?.children !== undefined
}
