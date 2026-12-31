import { workspaceRefKey } from '@shared/workspace-ref'
import { isHostAttachment } from './payload'
import { openRemoteFile } from '../cclink-remote/remote-file-navigation'
import { productObjectKey } from '@shared/app-development'
import { locateProductTarget } from '../app-development/product-locate'
import type { ActivityPanel, AgentMountedResource } from '../../types'
import { useFsStore } from '../../stores/fs-store'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useUIStore } from '../../stores/ui-store'
import { useToastStore } from '../../components/common/Toast'
import { openFileRangeResource } from '../markdown/markdown-navigation'
import { revealInFileTree } from '../workspace-open/diary-files'

/**
 * Clicking a mounted resource chip shows where that resource lives: files and folders are revealed
 * in the left file tree, other kinds open their own left panel. Only presents existing state.
 */
export function openMountedResource(resource: AgentMountedResource): void {
  const { ref } = resource
  const active = useWorkspaceStore.getState().activeWorkspaceRef
  if (ref.workspaceKey !== undefined && ref.workspaceKey !== workspaceRefKey(active)) {
    useToastStore.getState().show('此选区属于其他工作空间', 'warning')
    return
  }
  if (active.kind === 'remote' && ['file', 'file-range', 'folder'].includes(resource.kind)) {
    if (isHostAttachment(resource, active.transport)) {
      useToastStore.getState().show('附件副本保存在远程主机：' + ref.path, 'info')
      return
    }
    if (ref.workspaceKey === workspaceRefKey(active) && ref.path)
      openRemoteFile(active, ref.path, ref.startLine)
    return
  }
  if ((resource.kind === 'terminal' || resource.kind === 'browser') && ref.tabId) {
    activateExistingTab(ref.tabId)
    return
  }
  switch (resource.kind) {
    case 'product-node': {
      const workspace = useWorkspaceStore.getState().activeWorkspaceRef
      if (workspace.kind !== 'local' || workspace.path !== resource.ref.workspaceKey) {
        useToastStore.getState().show('请先切回产品引用所属的本地项目', 'info')
        return
      }
      const node = resource.ref.productNode
      if (
        !node ||
        !locateProductTarget(productObjectKey(node.productId, { ...node, id: node.nodeId }))
      )
        useToastStore.getState().show('产品对象已失联，请重新挂载', 'info')
      return
    }
    case 'owner-affair':
      return
    case 'file-range':
      openFileRangeResource(resource)
      return
    case 'file':
    case 'folder':
      revealPathInFilesPanel(resource.ref.path)
      return
    case 'project':
      useUIStore.getState().showPanel('files')
      return
    case 'android':
    case 'tab':
      if (resource.ref.tabId) activateExistingTab(resource.ref.tabId)
      return
    default: {
      const panel = panelForKind(resource.kind)
      if (panel) useUIStore.getState().showPanel(panel)
    }
  }
}

function revealPathInFilesPanel(path: string | undefined): void {
  if (!path) return
  // Unsaved drafts have no place in the tree; their tab is where they live.
  if (path.startsWith('virtual:')) {
    activateExistingTab(path.slice('virtual:'.length))
    return
  }
  const workspacePath = useFsStore.getState().workspacePath
  if (!workspacePath || (path !== workspacePath && !path.startsWith(workspacePath + '/'))) {
    useToastStore.getState().show('这个资源不在当前项目里，无法在左侧定位', 'info')
    return
  }
  useUIStore.getState().showPanel('files')
  if (path === workspacePath) return
  void revealInFileTree(path).catch(() => {
    useToastStore.getState().show('没能在文件树中定位这个资源', 'error')
  })
}

function activateExistingTab(tabId: string): void {
  const tabs = useTabStore.getState()
  if (tabs.tabs.some((tab) => tab.id === tabId)) tabs.activateTab(tabId)
}

function panelForKind(kind: AgentMountedResource['kind']): ActivityPanel | null {
  switch (kind) {
    case 'data-source':
    case 'saved-query':
    case 'data-query':
    case 'data-record':
      return 'data-sources'
    case 'browser':
      return 'browser'
    case 'terminal':
      return 'terminal'
    default:
      return null
  }
}
