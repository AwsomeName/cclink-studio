import { beforeAll, describe, expect, it, vi } from 'vitest'

const exposeInMainWorld = vi.fn()
const ipcRenderer = {
  invoke: vi.fn(),
  send: vi.fn(),
  on: vi.fn(),
  removeListener: vi.fn(),
  removeAllListeners: vi.fn(),
}

// Electron's sandboxed preload cannot require Node path utilities, even transitively.
vi.mock('node:path', () => {
  throw new Error('Sandboxed preload imported node:path')
})

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld },
  ipcRenderer,
}))

describe('preload API surface', () => {
  beforeAll(async () => {
    await import('./index')
  })

  it('exposes the stable workbench capabilities without retired renderer channels', async () => {
    expect(exposeInMainWorld).toHaveBeenCalledOnce()
    const [name, api] = exposeInMainWorld.mock.calls[0] as [string, Record<string, unknown>]
    expect(name).toBe('cclinkStudio')
    expect(api).toEqual(
      expect.objectContaining({
        botSupervisor: expect.objectContaining({
          command: expect.any(Function),
          onChanged: expect.any(Function),
          merge: expect.any(Function),
        }),
        reportWorkbenchBounds: expect.any(Function),
        window: expect.any(Object),
        browser: expect.any(Object),
        android: expect.any(Object),
        dataSource: expect.any(Object),
        diagnostics: expect.any(Object),
        git: expect.objectContaining({
          getSnapshot: expect.any(Function),
          getDiff: expect.any(Function),
          commit: expect.any(Function),
          push: expect.any(Function),
        }),
        scheduledTasks: expect.any(Object),
        webAffairs: expect.any(Object),
        runtimeComponents: expect.objectContaining({
          getManagedClaudeStatus: expect.any(Function),
          checkManagedClaude: expect.any(Function),
          installManagedClaude: expect.any(Function),
          repairManagedClaude: expect.any(Function),
          uninstallManagedClaude: expect.any(Function),
          checkRuntimeResource: expect.any(Function),
          repairRuntimeResource: expect.any(Function),
          uninstallRuntimeResource: expect.any(Function),
        }),
      }),
    )
    expect(api).not.toHaveProperty('meshy')
    expect(api.agent).not.toHaveProperty('executeAction')
    expect(api.agent).not.toHaveProperty('verifyCapabilities')
    expect(api.agent).not.toHaveProperty('getPlaywrightStatus')

    expect(api.window).toEqual(
      expect.objectContaining({
        toggleFullscreen: expect.any(Function),
        requestClose: expect.any(Function),
        focusRenderer: expect.any(Function),
      }),
    )
    expect(api.android).not.toHaveProperty('shell')
    expect(api.android).not.toHaveProperty('pushFile')
    expect(api.android).not.toHaveProperty('uninstallPackage')
    expect(api.dataSource).not.toHaveProperty('updateSource')
    expect(api.dataSource).not.toHaveProperty('deleteSource')
    expect(api.dataSource).not.toHaveProperty('getRecord')
    expect(api.diagnostics).toEqual(
      expect.objectContaining({
        getMainLogSnapshot: expect.any(Function),
      }),
    )
    expect(api.scheduledTasks).toEqual(
      expect.objectContaining({
        list: expect.any(Function),
        save: expect.any(Function),
        setEnabled: expect.any(Function),
      }),
    )
  })
  it('returns the structured cross-project assignment failure through the exposed API', async () => {
    const api = exposeInMainWorld.mock.calls[0][1] as import('./index.d').CCLinkStudioAPI
    const failure = {
      code: 'CROSS_WORKSPACE_REASSIGN_FORBIDDEN',
      error: '请选择交办所在项目的 Bot',
    }
    ipcRenderer.invoke.mockResolvedValueOnce(failure)
    const affair = crypto.randomUUID()
    const owner = crypto.randomUUID()
    await expect(api.ownerDirectories.assign(affair, owner, 4)).resolves.toEqual(failure)
    expect(ipcRenderer.invoke).toHaveBeenCalledWith('owner-directory:assign', affair, owner, 4)
  })
})

it('exposes focusTabWindow only through the main preload', async () => {
  await import('./index')
  await import('./auxiliary')
  const main = exposeInMainWorld.mock.calls.find(([name]) => name === 'cclinkStudio')![1]
  const auxiliary = exposeInMainWorld.mock.calls.find(([name]) => name === 'cclinkAuxiliary')![1]
  expect(auxiliary).not.toHaveProperty('focusTabWindow')
  const input = { tabId: 'b', workspaceKey: '/test' }
  await main.workbenchWindow.focusTabWindow(input)
  expect(ipcRenderer.invoke).toHaveBeenCalledWith('workbenchWindow:focusTabWindow', input)
})
