import { app } from 'electron'
import { join } from 'node:path'
import { cclinkAgentHostIpcContracts } from '../../shared/ipc/cclink-agent-host-contract'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import { MANAGED_CLAUDE_SDK_VERSION } from '../runtime-components/claude-runtime-catalog'
import { CclinkAgentHostService } from './cclink-agent-host-service'
import { AgentPackageStore } from './cclink-agent-package'

export function createCclinkAgentHostService(): CclinkAgentHostService {
  const root = join(app.getPath('userData'), 'agent-host')
  const appPath = app.getAppPath()
  // Native files are unpacked next to app.asar; reading them there keeps their signature intact.
  const unpacked = appPath.replace(/app\.asar$/, 'app.asar.unpacked')
  return new CclinkAgentHostService({
    root,
    supported: process.platform === 'darwin',
    store: new AgentPackageStore(join(root, 'versions')),
    shimSource: join(__dirname, 'agent-host-shim.cjs'),
    components: {
      nodePtyRoot: join(unpacked, 'node_modules', 'node-pty'),
      claudeAgentSdkRoot: join(
        app.getPath('userData'),
        'runtime-components',
        'claude-sdk',
        MANAGED_CLAUDE_SDK_VERSION,
      ),
      fileHelper: app.isPackaged
        ? join(process.resourcesPath, 'agent-host', 'chatcc-file-atomic')
        : join(appPath, 'out', 'agent-host', 'chatcc-file-atomic'),
    },
  })
}

export function registerCclinkAgentHostIpc(
  service: CclinkAgentHostService,
  guard: TrustedRendererGuard,
): void {
  registerTrustedIpcContract(cclinkAgentHostIpcContracts.getStatus, guard, () =>
    service.getStatus(),
  )
  registerTrustedIpcContract(cclinkAgentHostIpcContracts.enable, guard, () => service.enable())
  registerTrustedIpcContract(cclinkAgentHostIpcContracts.disable, guard, () => service.disable())
  registerTrustedIpcContract(cclinkAgentHostIpcContracts.pair, guard, (_event, setupCode) =>
    service.pair(setupCode),
  )
  registerTrustedIpcContract(cclinkAgentHostIpcContracts.checkForUpdate, guard, () =>
    service.checkForUpdate(),
  )
  registerTrustedIpcContract(cclinkAgentHostIpcContracts.restart, guard, () => service.restart())
  registerTrustedIpcContract(cclinkAgentHostIpcContracts.identify, guard, () => service.identify())
  registerTrustedIpcContract(cclinkAgentHostIpcContracts.resetPairing, guard, () =>
    service.resetPairing(),
  )
}
