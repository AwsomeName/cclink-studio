import type { ToolExecutionContext } from './types'
import type { TrustedRendererGuard } from '../ipc/trusted-renderer-guard'
import { hostingProjectAccess } from '../agent-core/tools/run-access'
export function hostingProject<T>(
  guard: TrustedRendererGuard,
  service: () => T | undefined,
  isProject: (root: string) => boolean,
  isOpen: (root: string) => boolean,
  label: string,
) {
  return function project(ctx?: ToolExecutionContext) {
    const access = hostingProjectAccess(ctx)
    if (!access)
      return {
        error: ctx?.forceVisibleBrowser
          ? '本轮已绑定浏览器，请在本地项目的「全部」会话中查询' + label
          : label + '需要本地项目交互会话',
      }
    const api = service()
    if (!api || !guard.workspaceActivation) return { error: 'Studio ' + label + '尚未就绪' }
    if (!isProject(access.root)) return { error: label + '需要普通本地项目，不支持固定空间' }
    if (access.full) {
      if (!isOpen(access.root)) return { error: '会话所属项目未打开，请重新打开原项目' }
    } else if (guard.workspaceActivation().workspacePath !== access.root) {
      return { error: '会话所属项目不在前台，请切回原项目' }
    }
    return { ...access, api }
  }
}
