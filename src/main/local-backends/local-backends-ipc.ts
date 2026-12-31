import { bindIpcParser, ipcArgs } from '../../shared/ipc/contract'
import {
  localBackendsIpc,
  localWorkspaceInput,
  companyProductInput,
  type LocalResult,
} from '../../shared/ipc/local-backends'
import {
  registerTrustedIpcContract,
  captureForegroundWorkspace,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import { captureProjectScope } from '../workspace/project-scope'
import type { LocalBackendService } from './service'
const localBackendsIpcContracts = {
  workspace: bindIpcParser(
    localBackendsIpc.workspace,
    (args) => {
      if (args.length !== 2 || typeof args[0] !== 'string' || !args[0] || args[0].length > 4096)
        throw Error('workspace')
      return ipcArgs(args[0], localWorkspaceInput.or(companyProductInput).parse(args[1]))
    },
    (): LocalResult => ({
      ok: false,
      code: 'input',
      error: '请检查 Node 路径、参数、端口和相对目录',
    }),
  ),
}
export function registerLocalBackendsIpc(
  guard: TrustedRendererGuard,
  service: LocalBackendService,
  isProject: (root: string) => boolean,
  chooseDirectory: () => Promise<string | undefined>,
) {
  registerTrustedIpcContract(localBackendsIpcContracts.workspace, guard, (event, root, input) => {
    const scope = captureProjectScope(
      guard,
      root,
      isProject,
      captureForegroundWorkspace(guard, event),
    )
    if (!scope)
      return { ok: false as const, code: 'workspace', error: '请切回已授权的本地工程或我的公司' }
    return service.workspace(scope, input, false, undefined, chooseDirectory)
  })
}
