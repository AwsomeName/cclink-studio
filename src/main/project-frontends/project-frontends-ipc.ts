import { projectFrontendsIpc, frontendInput } from '../../shared/ipc/project-frontends'
import { bindIpcParser, ipcArgs } from '../../shared/ipc/contract'
import {
  registerTrustedIpcContract,
  captureForegroundWorkspace,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { ProjectFrontendsService } from './project-frontends-service'
const projectFrontendsIpcContracts = {
  request: bindIpcParser(
    projectFrontendsIpc.request,
    (args) => {
      if (args.length !== 2 || typeof args[0] !== 'string' || args[0].length > 4096)
        throw Error('workspace')
      return ipcArgs(args[0], frontendInput.parse(args[1]))
    },
    () => ({ error: '请核对相对路径、名称和网址，仅支持 HTML 或不含用户名密码的 HTTP(S) 地址' }),
  ),
}
export function registerProjectFrontendsIpc(
  guard: TrustedRendererGuard,
  service: ProjectFrontendsService,
  isProject: (root: string) => boolean,
) {
  registerTrustedIpcContract(
    projectFrontendsIpcContracts.request,
    guard,
    async (event, root, input) => {
      const current = captureForegroundWorkspace(guard, event)
      if (guard.workspaceActivation?.().workspacePath !== root || !isProject(root))
        return { error: '请先打开本地项目' }
      await guard.assertWorkspaceOrigin?.(root)
      return service.request(root, input, () => current() && isProject(root))
    },
  )
}
