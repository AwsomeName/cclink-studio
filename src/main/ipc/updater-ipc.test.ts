import type { BrowserWindow } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { updateIpc, updateIpcEvents, type UpdateSnapshot } from '../../shared/update'
import type { UpdateService } from '../update/update-service'
import type { TrustedRendererGuard } from './trusted-renderer-guard'
import { registerUpdaterIpc } from './updater-ipc'

const { handle } = vi.hoisted(() => ({ handle: vi.fn() }))
vi.mock('electron', () => ({ ipcMain: { handle, on: vi.fn(), removeHandler: vi.fn() } }))

const ready = {
  schemaVersion: 1,
  phase: 'idle',
  currentVersion: '0.3.47',
  track: 'stable',
  operationId: null,
  availableRelease: null,
  progress: null,
  lastCheckedAt: null,
  ignoredVersion: null,
  error: null,
} as UpdateSnapshot

describe('registerUpdaterIpc', () => {
  it('publishes the current snapshot for a renderer that asked before registration', () => {
    const send = vi.fn(() => {
      // The renderer may ask again right away, so the handler must already exist.
      expect(handle.mock.calls.map(([channel]) => channel)).toContain(updateIpc.getSnapshot.channel)
    })
    const unsubscribe = vi.fn()
    const subscribe = vi.fn((_listener: (snapshot: UpdateSnapshot) => void) => unsubscribe)
    const dispose = registerUpdaterIpc(
      { getSnapshot: () => ready, subscribe } as unknown as UpdateService,
      {
        isDestroyed: () => false,
        webContents: { isDestroyed: () => false, send },
      } as unknown as BrowserWindow,
      { assert: vi.fn(), isTrusted: () => true } as unknown as TrustedRendererGuard,
    )
    expect(send).toHaveBeenCalledExactlyOnceWith(updateIpcEvents.snapshotChanged, {
      snapshot: ready,
    })
    subscribe.mock.calls[0][0]({ ...ready, phase: 'disabled' })
    expect(send).toHaveBeenCalledTimes(2)
    dispose()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })
})
