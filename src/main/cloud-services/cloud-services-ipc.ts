import { workspaceDirectoryIdentity } from '../workspace/workspace-output'
import {
  cloudSettingsInput,
  cloudWorkspaceInput,
  cloudServicesIpc,
  type CloudResult,
} from '../../shared/ipc/cloud-services'
import { bindIpcParser, ipcArgs } from '../../shared/ipc/contract'
import {
  registerTrustedIpcContract,
  captureForegroundWorkspace,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { CloudService } from './service'

const invalid = (): CloudResult => ({
  ok: false,
  code: 'input',
  error: '请检查账户 ID、Token、名称和部署配置的格式',
})
const cloudServicesIpcContracts = {
  settings: bindIpcParser(
    cloudServicesIpc.settings,
    (args) => {
      if (args.length !== 1) throw Error('settings')
      return ipcArgs(cloudSettingsInput.parse(args[0]))
    },
    invalid,
  ),
  workspace: bindIpcParser(
    cloudServicesIpc.workspace,
    (args) => {
      if (args.length !== 2 || typeof args[0] !== 'string' || !args[0] || args[0].length > 4096)
        throw Error('workspace')
      return ipcArgs(args[0], cloudWorkspaceInput.parse(args[1]))
    },
    invalid,
  ),
}

export function registerCloudServicesIpc(
  guard: TrustedRendererGuard,
  service: CloudService,
  isProject: (root: string) => boolean,
) {
  registerTrustedIpcContract(cloudServicesIpcContracts.settings, guard, (_event, input) =>
    service.settings(input),
  )
  registerTrustedIpcContract(cloudServicesIpcContracts.workspace, guard, (event, root, input) => {
    const generation = guard.workspaceActivation?.().generation
    const directory = workspaceDirectoryIdentity(root)
    if (!directory || generation === undefined || !isProject(root))
      return { ok: false as const, code: 'workspace', error: '请打开本地项目后再使用云服务' }
    const current = captureForegroundWorkspace(guard, event)
    return service.workspace(
      {
        root,
        generation,
        directory,
        current: () =>
          current() && isProject(root) && workspaceDirectoryIdentity(root) === directory,
        checkOrigin: async () => {
          await guard.assertWorkspaceOrigin?.(root)
        },
      },
      input,
    )
  })
}
