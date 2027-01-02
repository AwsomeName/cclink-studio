import { sameWorkspaceIdentity, type WorkspaceRef } from './workspace-ref'

export const remoteViewOnly = '远程项目目前仅支持查看'
export const modelUnsupported = '当前连接不支持读取二进制模型，需远程协议支持'
interface ReadAccess {
  online: boolean
  canList: boolean
  canReadText: boolean
  reason?: string
}

// Opening and restoring remain available when disconnected. Only main can
// establish current file capabilities, so the view can explain and retry.
export function supportsRemoteView(id: string) {
  return id === 'frontend-hosting' || id === 'app-development' || id === 'product-design'
}

export function projectView(ref: WorkspaceRef, id: string, access?: ReadAccess) {
  const remote = ref.kind === 'remote'
  // The product-shape panel opens the design library. Its creation tab remains local.
  const view = id === 'product-shape' ? 'product-design' : id
  const supported = ref.kind === 'local' || (remote && supportsRemoteView(view))
  const reason = !supported
    ? '需要本地项目'
    : access && (!access.online || !access.canList || !access.canReadText)
      ? access.reason || '当前连接不支持列目录或读取文件'
      : undefined
  return { supported, reason, readOnly: remote }
}

export function matchesProjectView(
  ref: WorkspaceRef,
  tab: { type: string; workspaceRef?: WorkspaceRef },
) {
  return (
    !!tab.workspaceRef &&
    sameWorkspaceIdentity(ref, tab.workspaceRef) &&
    projectView(ref, tab.type).supported
  )
}
