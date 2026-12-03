/**
 * 网络路线编排：设置 → （可选）内置内核 → NetworkProxyController。
 * NetworkProxyController 仍是唯一把路线投影到 Session / 子进程环境的地方；
 * ProxyCoreService 只负责内核进程。这里不持有任何状态，只决定调用顺序。
 */

import type { NetworkProxyStatus } from '../../shared/ipc/settings'
import { networkProxyController, type NetworkProxySettings } from './network-proxy'
import type { ProxyCoreService } from './proxy-core-service'

let proxyCore: ProxyCoreService | null = null

export function installProxyCoreService(service: ProxyCoreService | null): void {
  proxyCore = service
}

export function getProxyCoreService(): ProxyCoreService | null {
  return proxyCore
}

export async function applyNetworkRouting(
  settings: NetworkProxySettings,
  options: { waitForCore?: boolean } = {},
): Promise<NetworkProxyStatus> {
  if (settings.networkProxyMode !== 'core') {
    await proxyCore?.stop()
    return networkProxyController.apply(settings)
  }
  if (!proxyCore) return networkProxyController.apply(settings, { coreUrl: null })
  // 先把 Studio 路线指向内核端口（内核未就绪时请求失败，不会漏成直连），再启动内核。
  const port = await proxyCore.preparePort()
  const status = await networkProxyController.apply(settings, {
    coreUrl: `http://127.0.0.1:${port}`,
  })
  const started = proxyCore.start()
  if (options.waitForCore === false) {
    void started.catch((error) => console.error('[ProxyCore] 启动失败:', error))
    return status
  }
  await started
  return networkProxyController.getStatus()
}
