import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  registered: [] as string[],
  meshyFails: false,
  onDemand: false,
  connector: vi.fn(),
  connect: vi.fn(),
  disconnect: vi.fn(),
  discoverCdpPort: vi.fn<() => Promise<number>>(),
  start: vi.fn<() => Promise<number>>(),
  registerEditorIpc: vi.fn(),
}))

vi.mock('../playwright/browser-automation-mode', () => ({
  get onDemandAutomation() {
    return mocks.onDemand
  },
}))
vi.mock('../playwright/in-process-playwright', () => ({ createViewConnector: mocks.connector }))
vi.mock('../cdp/cdp-port-discovery', () => ({
  discoverCdpPort: mocks.discoverCdpPort,
}))
vi.mock('../playwright/playwright-bridge', () => ({
  PlaywrightBridge: class PlaywrightBridge {
    onDemand = mocks.onDemand
    availableOnDemand = mocks.onDemand
    connect = mocks.connect
    disconnect = mocks.disconnect
  },
}))
vi.mock('../ipc/editor-ipc', () => ({ registerEditorIpc: mocks.registerEditorIpc }))
vi.mock('../mcp/tool-host', () => ({
  McpToolHost: class McpToolHost {
    registerModule(module: { name: string }): void {
      mocks.registered.push(module.name)
    }
    setModuleEnabled(): boolean {
      return true
    }
    start(): Promise<number> {
      return mocks.start()
    }
  },
}))
vi.mock('../mcp/modules/browser', () => ({
  BrowserToolModule: class BrowserToolModule {
    name = 'browser'
  },
}))
vi.mock('../mcp/modules/editor', () => ({
  EditorToolModule: class EditorToolModule {
    name = 'editor'
  },
}))
vi.mock('../mcp/modules/meshy', () => ({
  MeshyToolModule: class MeshyToolModule {
    name = 'meshy'
    constructor() {
      if (mocks.meshyFails) throw new Error('meshy constructor failed')
    }
  },
}))
vi.mock('../mcp/modules/image-generation', () => ({
  ImageGenerationToolModule: class ImageGenerationToolModule {
    name = 'image-generation'
  },
}))
vi.mock('../mcp/modules/hardware', () => ({
  HardwareToolModule: class HardwareToolModule {
    name = 'hardware'
  },
}))
vi.mock('../mcp/modules/cad', () => ({
  CadToolModule: class CadToolModule {
    name = 'cad'
  },
}))
vi.mock('../mcp/modules/data-source', () => ({
  DataSourceToolModule: class DataSourceToolModule {
    name = 'data-source'
  },
}))
vi.mock('../mcp/modules/android', () => ({
  AndroidToolModule: class AndroidToolModule {
    name = 'android'
  },
}))
vi.mock('../mcp/modules/agent-device', () => ({
  AgentDeviceToolModule: class AgentDeviceToolModule {
    name = 'agent-device'
  },
}))
vi.mock('../mcp/modules/scheduled-task', () => ({
  ScheduledTaskToolModule: class ScheduledTaskToolModule {
    name = 'scheduled-task'
  },
}))
vi.mock('../android/agent-device-manager', () => ({
  AgentDeviceManager: class AgentDeviceManager {
    async init(): Promise<void> {}
    isAvailable(): boolean {
      return false
    }
    destroy(): void {}
  },
}))

import { createRuntimeState } from './app-runtime'
import { bootstrapAutomationRuntime } from './automation-runtime'
import { stopBrowserAutomation } from './browser-automation'
import { configureAppCommandLine } from './app-lifecycle'

describe('bootstrapAutomationRuntime', () => {
  beforeEach(() => {
    mocks.registered.length = 0
    mocks.meshyFails = false
    mocks.onDemand = false
    mocks.connector.mockReset()
    mocks.connect.mockReset()
    mocks.disconnect.mockReset()
    mocks.discoverCdpPort.mockReset().mockRejectedValue(new Error('CDP unavailable'))
    mocks.start.mockReset().mockResolvedValue(43123)
    mocks.registerEditorIpc.mockClear()
  })

  it('keeps port startup, connection and registration in the ordinary build', async () => {
    const appendSwitch = vi.fn()
    configureAppCommandLine({ commandLine: { appendSwitch } } as never)
    expect(appendSwitch).toHaveBeenCalledWith('remote-debugging-port', '0')
    const runtime = createAutomationRuntime()
    const manager = { attachPlaywright: vi.fn(), detachPlaywright: vi.fn() }
    runtime.browserManager = manager as never
    mocks.discoverCdpPort.mockResolvedValue(12345)
    await bootstrapAutomationRuntime(runtime)
    expect(mocks.connect).toHaveBeenCalledWith(12345)
    expect(mocks.connector).not.toHaveBeenCalled()
    expect(manager.attachPlaywright).toHaveBeenCalledWith(runtime.playwrightBridge)
    expect(mocks.registered).toContain('browser')
    await stopBrowserAutomation(runtime)
    expect(manager.detachPlaywright).toHaveBeenCalledOnce()
    expect(mocks.disconnect).toHaveBeenCalledOnce()
  })

  it('registers the browser module while idle without discovery or a connection', async () => {
    mocks.onDemand = true
    const commandLine = { appendSwitch: vi.fn(), removeSwitch: vi.fn() }
    configureAppCommandLine({ commandLine } as never)
    expect(commandLine.removeSwitch).toHaveBeenCalledWith('remote-debugging-port')
    expect(commandLine.removeSwitch).toHaveBeenCalledWith('remote-debugging-pipe')
    expect(commandLine.appendSwitch.mock.calls.map(([name]) => name)).toEqual(['enable-features'])
    const runtime = createAutomationRuntime()
    const load = vi.fn()
    runtime.browserDownloadStore = { load } as never
    const manager = { attachPlaywright: vi.fn(), detachPlaywright: vi.fn() }
    runtime.browserManager = manager as never
    await bootstrapAutomationRuntime(runtime)
    expect(load).toHaveBeenCalledOnce()
    expect(mocks.connector).toHaveBeenCalledOnce()
    expect(mocks.discoverCdpPort).not.toHaveBeenCalled()
    expect(mocks.connect).not.toHaveBeenCalled()
    expect(mocks.registered.filter((name) => name === 'browser')).toHaveLength(1)
    expect(runtime.capabilities.get('browser').state).toBe('ready')
    await stopBrowserAutomation(runtime)
    await stopBrowserAutomation(runtime)
    expect(manager.detachPlaywright).toHaveBeenCalledOnce()
    expect(mocks.disconnect).toHaveBeenCalledOnce()
    expect(runtime.playwrightBridge).toBeNull()
  })

  it('keeps downloads and other tools when the private API check fails, without falling back', async () => {
    mocks.onDemand = true
    mocks.connector.mockImplementation(() => {
      throw new Error('incompatible')
    })
    const runtime = createAutomationRuntime()
    const load = vi.fn()
    runtime.browserDownloadStore = { load } as never
    runtime.browserManager = { attachPlaywright: vi.fn() } as never
    await bootstrapAutomationRuntime(runtime)
    expect(runtime.capabilities.get('browser')).toMatchObject({
      state: 'failed',
      reason: 'incompatible',
    })
    expect(runtime.capabilities.get('mcp').state).toBe('ready')
    expect(runtime.capabilities.get('editor').state).toBe('ready')
    expect(load).toHaveBeenCalledOnce()
    expect(runtime.playwrightBridge).toBeNull()
    expect(mocks.registered).not.toContain('browser')
    expect(mocks.discoverCdpPort).not.toHaveBeenCalled()
    expect(mocks.connect).not.toHaveBeenCalled()
  })

  it('keeps MCP and Editor ready when Playwright initialization fails', async () => {
    const runtime = createAutomationRuntime()
    const bindAuthorization = vi.fn()
    runtime.cclinkRemoteService = { setToolAuthorizationHost: bindAuthorization } as never

    await expect(bootstrapAutomationRuntime(runtime)).resolves.toBeUndefined()
    expect(bindAuthorization).toHaveBeenCalledWith(runtime.toolHost)

    expect(runtime.capabilities.get('browser')).toMatchObject({
      state: 'failed',
      reason: 'CDP unavailable',
    })
    expect(runtime.capabilities.get('editor').state).toBe('ready')
    expect(runtime.capabilities.get('mcp').state).toBe('ready')
    expect(mocks.registered).toContain('editor')
    expect(mocks.registered).not.toContain('browser')
  })

  it('registers the read-only global web account catalog when the service is available', async () => {
    const runtime = createAutomationRuntime()
    runtime.webResourceService = { getSnapshot: vi.fn() } as never

    await bootstrapAutomationRuntime(runtime)

    expect(mocks.registered).toContain('web-resources')
  })

  it('continues registering later modules when one optional module fails', async () => {
    mocks.meshyFails = true
    const runtime = createAutomationRuntime()

    await bootstrapAutomationRuntime(runtime)

    expect(runtime.capabilities.get('meshy')).toMatchObject({
      state: 'failed',
      reason: 'meshy constructor failed',
    })
    expect(runtime.capabilities.get('data-source').state).toBe('ready')
    expect(runtime.capabilities.get('cad').state).toBe('ready')
    expect(runtime.capabilities.get('hardware').state).toBe('ready')
    expect(mocks.registered).toEqual(
      expect.arrayContaining([
        'editor',
        'scheduled-task',
        'hardware',
        'cad',
        'data-source',
        'android',
        'agent-device',
      ]),
    )
    expect(runtime.capabilities.get('mcp').state).toBe('ready')
  })

  it('preserves an earlier main-service failure instead of replacing its reason', async () => {
    const runtime = createAutomationRuntime()
    runtime.capabilities.failed('meshy', new Error('credential store unavailable'))

    await bootstrapAutomationRuntime(runtime)

    expect(mocks.registered).not.toContain('meshy')
    expect(runtime.capabilities.get('meshy')).toMatchObject({
      state: 'failed',
      reason: 'credential store unavailable',
    })
    expect(runtime.capabilities.get('hardware').state).toBe('ready')
    expect(runtime.capabilities.get('mcp').state).toBe('ready')
  })

  it('does not overwrite an earlier Browser window failure with CDP state', async () => {
    const runtime = createAutomationRuntime()
    runtime.capabilities.failed('browser', new Error('browser manager unavailable'))

    await bootstrapAutomationRuntime(runtime)

    expect(mocks.discoverCdpPort).not.toHaveBeenCalled()
    expect(runtime.playwrightBridge).toBeNull()
    expect(runtime.capabilities.get('browser')).toMatchObject({
      state: 'failed',
      reason: 'browser manager unavailable',
    })
    expect(runtime.capabilities.get('mcp').state).toBe('ready')
  })
})

function createAutomationRuntime() {
  const runtime = createRuntimeState(true)
  runtime.mainWindow = {} as never
  runtime.permissionManager = {} as never
  runtime.fileService = {} as never
  runtime.trustedRendererGuard = {} as never
  runtime.meshyService = {} as never
  runtime.markdownIllustrationService = {} as never
  runtime.hardwareService = {} as never
  runtime.cadConversionService = {} as never
  runtime.cadModificationService = { destroy: vi.fn() } as never
  runtime.dataSourceService = {} as never
  runtime.adbBridge = {} as never
  runtime.scrcpyBridge = {} as never
  runtime.activeDeviceManager = {} as never
  runtime.settingsService = { getAll: () => ({ disabledAgentToolModules: [] }) } as never
  runtime.scheduledTaskService = {} as never
  return runtime
}
