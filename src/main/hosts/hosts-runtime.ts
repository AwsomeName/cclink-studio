import { HostFileTransferService } from './host-file-transfer-service'
import { app, powerSaveBlocker } from 'electron'
import { join } from 'node:path'
import { hostsIpc } from '../../shared/ipc/hosts'
import {
  registerTrustedIpcContract,
  TrustedIpcRegistrationScope,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import type { RuntimeService } from '../runtime/service-registry'
import { registerHostAgentExposure } from './host-agent-exposure'
import { HostService } from './host-service'

export function registerHostsIpc(
  service: HostService,
  guard: TrustedRendererGuard,
  delegation?: () => CclinkStudioRuntimeState['codexHostDelegation'],
): void {
  registerTrustedIpcContract(hostsIpc.revokeUsage, guard, (_event, id) => {
    const owner = delegation?.()
    if (!owner) throw Error('跨主机协作服务未就绪')
    return owner.revoke(id)
  })
  registerTrustedIpcContract(hostsIpc.list, guard, () => ({
    ...service.list(),
    codexHostUsage: delegation?.()?.usage() ?? [],
  }))
  registerTrustedIpcContract(hostsIpc.create, guard, (_event, input) => service.create(input))
  registerTrustedIpcContract(hostsIpc.update, guard, (_event, input) => service.update(input))
  registerTrustedIpcContract(hostsIpc.remove, guard, (_event, id) => service.remove(id))
  registerTrustedIpcContract(hostsIpc.setFlag, guard, (_event, input) => service.setFlag(input))
  registerTrustedIpcContract(hostsIpc.setCodexHostFlag, guard, (_event, input) =>
    service.setCodexHostFlag(input),
  )
  registerTrustedIpcContract(hostsIpc.probe, guard, (_event, input) => service.probe(input))
  registerTrustedIpcContract(hostsIpc.setupPasswordless, guard, (_event, input) =>
    service.setupPasswordless(input),
  )
  registerTrustedIpcContract(hostsIpc.scanSshConfig, guard, () => service.scanSshConfig())
  registerTrustedIpcContract(hostsIpc.importSshConfig, guard, (_event, aliases) =>
    service.importSshConfig(aliases),
  )
  registerTrustedIpcContract(hostsIpc.focus, guard, (_event, input) => service.setFocus(input))
}

/** Starts before terminals and Agents. An unreadable catalog degrades only the hosts page. */
export function createHostsRuntime(runtime: CclinkStudioRuntimeState): RuntimeService {
  let dispose: (() => Promise<void>) | undefined
  return {
    name: 'hosts',
    async start() {
      const trusted = runtime.trustedRendererGuard
      if (!trusted) return
      const service = new HostService({
        directory: join(app.getPath('userData'), 'hosts'),
        modal: () => !!runtime.modalCompute,
        kaggle: () => !!runtime.kaggleCompute,
        colab: () => !!runtime.colab,
        credentials: () => runtime.credentialService,
        codexHostMachines: () => runtime.codexHostRemoteProvider?.listMachines() ?? [],
        onAccessChanged: (id, caller) => runtime.codexHostDelegation?.accessChanged(id, caller),
        activeAndroidSerial: () => runtime.activeDeviceManager?.getSerial() ?? null,
      })
      await service.load()
      runtime.hostService = service
      const unregister = registerHostAgentExposure(service)
      const registrations = new TrustedIpcRegistrationScope()
      const transfers = new HostFileTransferService(
        join(app.getPath('userData'), 'hosts'),
        (id) => service.transferLaunch(id),
        () => {
          try {
            const token = powerSaveBlocker.start('prevent-app-suspension')
            return () => powerSaveBlocker.stop(token)
          } catch {
            return () => {}
          }
        },
      )
      await transfers.load()
      dispose = async () => {
        registrations.dispose()
        unregister()
        runtime.hostService = null
        await transfers.stop()
      }
      const guard = {
        assert: trusted.assert.bind(trusted),
        isTrusted: trusted.isTrusted.bind(trusted),
        ipcRegistrations: registrations,
      }
      registerTrustedIpcContract(hostsIpc.transfer, guard, (_event, q) => transfers.handle(q))
      registerHostsIpc(service, guard, () => runtime.codexHostDelegation)
    },
    async stop() {
      await dispose?.()
      dispose = undefined
    },
  }
}
