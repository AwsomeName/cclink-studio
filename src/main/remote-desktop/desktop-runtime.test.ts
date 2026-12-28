import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import { createDesktopRuntime } from './desktop-runtime'

let dir: string
const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>()
vi.mock('electron', () => ({
  app: { getPath: () => dir },
  ipcMain: {
    handle: (key: string, value: () => Promise<unknown>) => handlers.set(key, value),
    removeHandler: (key: string) => handlers.delete(key),
  },
}))
vi.mock('node:net', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:net')>()),
  createConnection: () => {
    const socket = Object.assign(new PassThrough(), { setNoDelay: vi.fn(), setTimeout: vi.fn() })
    socket.write('RFB 003.008\n')
    return socket
  },
}))
const runtime = {
  trustedRendererGuard: { assert: vi.fn(), isTrusted: () => true },
  mainWindow: { webContents: new EventEmitter() },
  workbenchTabModel: { getProjection: vi.fn() },
}
function invoke(method: string, value: unknown, sender = 1) {
  return handlers.get('remoteDesktop:' + method)!({ sender: { id: sender } }, value)
}
let service: ReturnType<typeof createDesktopRuntime>
beforeEach(async () => {
  service = createDesktopRuntime(runtime as unknown as CclinkStudioRuntimeState)
  dir = await mkdtemp(join(tmpdir(), 'desktop-ipc-'))
  await service.start!()
})
afterEach(async () => {
  await service.stop!()
  await rm(dir, { recursive: true, force: true })
})
it('requires a verified session, its sender and a remote workspace, deriving both binding fields from the session', async () => {
  const device = (await invoke('saveDevice', {
    id: null,
    name: 'Mac',
    host: 'mac.local',
    port: 5900,
  })) as { id: string }
  for (const workspaceKey of ['/local', 'codexhost://mac%3Aa/project']) {
    const tabId = crypto.randomUUID()
    const sessionId = crypto.randomUUID()
    runtime.workbenchTabModel.getProjection.mockResolvedValue({
      activeTabId: tabId,
      tabs: [
        {
          id: tabId,
          type: 'remote-desktop',
          desktopTarget: { deviceId: device.id, hostKey: 'cclink:forged' },
        },
      ],
    })
    expect(
      await invoke('open', { workspaceKey, sessionId, tabId, ownerKey: null, deviceId: device.id }),
    ).toMatchObject({ ok: true })
    expect(await invoke('bindHost', sessionId)).toBe(false)
    await invoke('read', sessionId)
    expect(await invoke('bindHost', sessionId, 2)).toBe(false)
    expect(await invoke('bindHost', sessionId)).toBe(workspaceKey !== '/local')
  }
  expect(await invoke('hostTarget', 'codexhost:mac:a')).toMatchObject({ device })
  expect(await invoke('hostTarget', 'cclink:forged')).toMatchObject({ device: null })
})
it('uses independent cached sources including when services are absent or throw', async () => {
  const unavailable = () => {
    throw new Error('offline')
  }
  const check = async () => {
    for (const key of ['cclink:b', 'codexhost:a'])
      expect(await invoke('hostTarget', key)).toEqual({
        device: null,
        candidates: [],
        reason: 'unknown',
      })
  }
  await check()
  Object.assign(runtime, {
    codexHostConnections: { addresses: unavailable, listPersisted: unavailable },
    hostService: { list: unavailable },
    cclinkRemoteService: { cachedHostname: unavailable },
  })
  await check()
  Object.assign(runtime, {
    hostService: { list: () => ({ hosts: [{ address: '10.1.2.3', links: { codexhost: 'a' } }] }) },
    cclinkRemoteService: { cachedHostname: () => 'mini.local' },
  })
  expect(await invoke('hostTarget', 'codexhost:a')).toMatchObject({ candidates: ['10.1.2.3'] })
  expect(await invoke('hostTarget', 'cclink:b')).toMatchObject({ candidates: ['mini.local'] })
})
