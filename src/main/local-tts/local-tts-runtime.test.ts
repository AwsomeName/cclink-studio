import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import { createLocalTtsRuntime } from './local-tts-runtime'
import { localTtsIpcEvents } from '../../shared/local-tts'
import { createTrustedRendererRegistry } from '../ipc/trusted-renderer-guard'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn(), removeHandler: vi.fn() } }))

it('pushes payload-free native and resource changes only to the trusted main frame', async () => {
  vi.useFakeTimers()
  const url = 'http://localhost:5173/'
  const send = vi.fn()
  const wc = Object.assign(new EventEmitter(), {
    id: 1,
    mainFrame: { url },
    isDestroyed: () => false,
    send,
  })
  let resource!: (id: string, progress: boolean) => void
  let select!: (tab: string, text: string) => void
  const remove = vi.fn()
  const trusted = createTrustedRendererRegistry()
  const runtime = {
    trustedRendererGuard: trusted,
    mainWindow: { webContents: wc, isDestroyed: () => false },
    runtimeComponentManager: {
      onRuntimeResourceChanged: (fn: typeof resource) => {
        resource = fn
        return remove
      },
      listRuntimeResources: () => [],
    },
    browserManager: {
      onMainWorkspaceChanged: () => vi.fn(),
      setSpeechSelectionHandler: (fn: typeof select) => {
        select = fn
        return vi.fn()
      },
      getHostWorkspaceKey: () => null,
      getViewWorkspaceKey: () => null,
      getViewOwnerWindowId: () => 'main',
      getActiveViewId: () => 'tab',
      getTitle: () => 'title',
    },
  } as unknown as CclinkStudioRuntimeState
  const service = createLocalTtsRuntime(runtime)
  try {
    await service.start!()
    expect(send).not.toHaveBeenCalled()
    const unregister = trusted.register({
      windowId: 'main',
      role: 'main',
      webContents: runtime.mainWindow!.webContents,
      rendererEntryUrl: url,
    })
    select('tab', '选区')
    await vi.advanceTimersByTimeAsync(0)
    expect(send.mock.calls).toEqual([[localTtsIpcEvents.changed], [localTtsIpcEvents.changed]])
    send.mockClear()
    const id = 'kokoro-tts-model'
    resource('another', false)
    for (let i = 0; i < 100; i++) resource(id, true)
    await vi.advanceTimersByTimeAsync(249)
    expect(send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(send).toHaveBeenCalledOnce()
    resource(id, true)
    resource(id, false)
    expect(send).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
    wc.mainFrame.url = 'https://example.org/'
    resource(id, false)
    expect(send).toHaveBeenCalledTimes(2)
    unregister()
    wc.mainFrame.url = url
    const auxiliary = trusted.register({
      windowId: 'aux',
      role: 'auxiliary',
      webContents: runtime.mainWindow!.webContents,
      rendererEntryUrl: url,
    })
    resource(id, false)
    expect(send).toHaveBeenCalledTimes(2)
    auxiliary()
    resource(id, true)
    wc.emit('did-start-navigation')
    expect(vi.getTimerCount()).toBe(0)
    resource(id, true)
  } finally {
    await service.stop!()
    const timers = vi.getTimerCount()
    vi.useRealTimers()
    expect(timers).toBe(0)
  }
  expect(remove).toHaveBeenCalledOnce()
  expect(wc.listenerCount('did-start-navigation')).toBe(0)
})
