import { discoverCdpPort } from '../cdp/cdp-port-discovery'
import { PlaywrightBridge } from '../playwright/playwright-bridge'
import { onDemandAutomation } from '../playwright/browser-automation-mode'
import { createViewConnector } from '../playwright/in-process-playwright'
import type { CclinkStudioRuntimeState } from './app-runtime'

/** Part of automation-runtime. The window owns native downloads regardless of CDP availability. */
export async function startBrowserAutomation(runtime: CclinkStudioRuntimeState): Promise<void> {
  if (runtime.capabilities.get('browser').state === 'failed' && !runtime.browserManager) return
  try {
    await runtime.browserDownloadStore?.load()
    if (onDemandAutomation) {
      if (!runtime.browserManager) throw new Error('浏览器窗口尚未就绪')
      // Validate the pinned private API without opening a transport or looking for a target.
      createViewConnector()
    }
    const cdpPort = onDemandAutomation ? null : await discoverCdpPort()
    const bridge = new PlaywrightBridge(
      runtime.browserDownloadStore,
      {
        beforeConnect: () => runtime.browserManager?.prepareBlankViewsForCdp(),
        ready: () => runtime.capabilities.ready('browser'),
        failed: (error) => runtime.capabilities.failed('browser', error),
      },
      (tabId) => runtime.browserTaskRuntime?.getActiveTaskForTab(tabId)?.status === 'running',
    )
    runtime.playwrightBridge = bridge
    if (cdpPort !== null) {
      console.log(`[CCLink Studio] CDP 端口: ${cdpPort}`)
      await bridge.connect(cdpPort)
      console.log('[CCLink Studio] Playwright 已连接')
    }
    runtime.browserManager?.attachPlaywright(bridge)
    runtime.capabilities.ready('browser')
  } catch (error) {
    await stopBrowserAutomation(runtime).catch(() => undefined)
    runtime.capabilities.failed('browser', error)
    console.error('[CCLink Studio] 浏览器自动化初始化失败:', error)
  }
}

export async function stopBrowserAutomation(runtime: CclinkStudioRuntimeState): Promise<void> {
  const bridge = runtime.playwrightBridge
  if (!bridge) return
  runtime.playwrightBridge = null
  try {
    runtime.browserManager?.detachPlaywright(bridge)
  } finally {
    await bridge.disconnect()
  }
}
