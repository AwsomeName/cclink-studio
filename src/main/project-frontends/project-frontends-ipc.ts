import { z } from 'zod'
import { projectRefSchema } from '../../shared/ipc/remote-workspace-ref-schema'
import { projectFrontendsIpc, frontendInput } from '../../shared/ipc/project-frontends'
import { bindIpcParser } from '../../shared/ipc/contract'
import {
  registerTrustedIpcContract,
  captureForegroundWorkspace,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { ProjectFrontendsService } from './project-frontends-service'
const projectFrontendsIpcContracts = {
  request: bindIpcParser(
    projectFrontendsIpc.request,
    (args) =>
      z.tuple([z.strictObject({ workspaceRef: projectRefSchema }), frontendInput]).parse(args),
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
    async (event, { workspaceRef: ref }, input) => {
      const current = captureForegroundWorkspace(guard, event)
      const valid = () => current(ref) && (ref.kind === 'remote' || isProject(ref.path))
      if (!valid()) return { error: '请先打开项目' }
      return service.request(ref, input, valid)
    },
  )
}
