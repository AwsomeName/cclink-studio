import type { TrustedRendererGuard } from '../ipc/trusted-renderer-guard'
import { registerTrustedIpcContract } from '../ipc/trusted-renderer-guard'
import { settingsIpcContracts as settingsIpc } from '../../shared/ipc/settings-contract'
import {
  detectLocalProxy,
  networkProxyController,
  testNetworkProxyReachability,
  type NetworkProxySettings,
} from './network-proxy'
import { getProxyCoreService } from './network-routing'

export function registerNetworkProxyIpc(
  trustedRendererGuard: TrustedRendererGuard,
  getSettings: () => NetworkProxySettings,
): void {
  registerTrustedIpcContract(settingsIpc.getNetworkProxyStatus, trustedRendererGuard, () =>
    networkProxyController.getStatus(),
  )
  registerTrustedIpcContract(settingsIpc.detectLocalProxy, trustedRendererGuard, () =>
    detectLocalProxy(),
  )
  registerTrustedIpcContract(settingsIpc.testNetworkProxy, trustedRendererGuard, async () => ({
    status: networkProxyController.getStatus(),
    entries: await testNetworkProxyReachability(),
  }))

  const unavailable = async () => ({
    available: false,
    installedVersion: null,
    runningVersion: null,
    phase: 'stopped' as const,
    subscriptionHost: null,
    mixedPort: null,
    nodeCount: 0,
    selected: null,
    restarts: 0,
    error: '内置内核服务未初始化',
  })
  const core = () => getProxyCoreService()
  const status = async () => (await core()?.getStatus()) ?? unavailable()
  const restartIfCoreMode = async () => {
    if (getSettings().networkProxyMode === 'core') await core()?.start()
  }

  registerTrustedIpcContract(settingsIpc.getProxyCoreStatus, trustedRendererGuard, status)
  registerTrustedIpcContract(
    settingsIpc.saveProxyCoreSubscription,
    trustedRendererGuard,
    async (_event, url) => {
      const service = core()
      if (!service) return { success: false, error: '内置内核服务未初始化', status: await status() }
      const saved = await service.saveSubscription(url)
      if (saved.success) await restartIfCoreMode()
      return { ...saved, status: await status() }
    },
  )
  registerTrustedIpcContract(
    settingsIpc.clearProxyCoreSubscription,
    trustedRendererGuard,
    async () => {
      await core()?.clearSubscription()
      await core()?.stop()
      return { success: true, status: await status() }
    },
  )
  registerTrustedIpcContract(settingsIpc.restartProxyCore, trustedRendererGuard, async () => {
    const service = core()
    if (!service) return { success: false, error: '内置内核服务未初始化', status: await status() }
    if (getSettings().networkProxyMode !== 'core') {
      return { success: false, error: '请先把代理模式切到“内置内核”并应用', status: await status() }
    }
    const next = await service.start()
    return {
      success: next.phase === 'running',
      ...(next.error ? { error: next.error } : {}),
      status: next,
    }
  })
  registerTrustedIpcContract(settingsIpc.listProxyCoreNodes, trustedRendererGuard, async () => {
    try {
      const result = (await core()?.listNodes()) ?? { selected: null, nodes: [] }
      return { success: true, ...result }
    } catch (error) {
      return { success: false, error: String(error), selected: null, nodes: [] }
    }
  })
  registerTrustedIpcContract(
    settingsIpc.selectProxyCoreNode,
    trustedRendererGuard,
    async (_event, name) => {
      try {
        await core()?.selectNode(name)
        const result = (await core()?.listNodes()) ?? { selected: null, nodes: [] }
        return { success: true, ...result }
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
          selected: null,
          nodes: [],
        }
      }
    },
  )
}
