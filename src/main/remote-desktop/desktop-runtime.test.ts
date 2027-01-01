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
vi.mock('../fs/file-clipboard', () => ({ pasteboardRevision: async () => 1 }))
const writeText = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({
  clipboard: { availableFormats: () => [], writeText },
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
    socket.write('RFB 003.889\n')
    return socket
  },
}))
const runtime = {
  trustedRendererGuard: { assert: vi.fn(), isTrusted: () => true },
  mainWindow: { webContents: Object.assign(new EventEmitter(), { id: 1, isFocused: () => true }) },
  workbenchTabModel: { getProjection: vi.fn() },
  workspaceStateService: {
    getActiveLocalWorkspace: vi.fn(),
    getFixedSpaces: () => ({ hosts: { workspacePath: '/hosts' }, hub: { workspacePath: '/hub' } }),
  },
}
function invoke(method: string, value: unknown, sender = 1) {
  return handlers.get('remoteDesktop:' + method)!({ sender: { id: sender } }, value)
}
let service: ReturnType<typeof createDesktopRuntime>
beforeEach(async () => {
  runtime.workbenchTabModel.getProjection.mockReset()
  Object.assign(runtime, {
    hostService: null,
    codexHostConnections: null,
    cclinkRemoteService: null,
  })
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
      await invoke('open', {
        hostKey: 'cclink:forged',
        workspaceKey,
        sessionId,
        tabId,
        ownerKey: null,
        deviceId: device.id,
      }),
    ).toMatchObject({ ok: true })
    expect(
      await handlers.get('remoteDesktop:setActive')!({ sender: { id: 1 } }, sessionId, true),
    ).toBe(false)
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
        hostKeys: [key],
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
    hostService: {
      list: () => ({ hosts: [{ id: 's', address: '10.1.2.3', links: { codexhost: 'a' } }] }),
    },
    cclinkRemoteService: { cachedHostname: () => 'mini.local' },
  })
  expect(await invoke('hostTarget', 'codexhost:a')).toMatchObject({ candidates: ['10.1.2.3'] })
  expect(await invoke('hostTarget', 'cclink:b')).toMatchObject({ candidates: ['mini.local'] })
})

it('checks host workspace, sender, all cached host sources and device before opening a scoped session', async () => {
  const device = (await invoke('saveDevice', {
    id: null,
    name: 'test',
    host: 'test.local',
    port: 5900,
  })) as { id: string }
  const input = {
    workspaceKey: '/hosts',
    tabId: 'h',
    ownerKey: null,
    sessionId: crypto.randomUUID(),
    deviceId: device.id,
    hostKey: 'ssh:s',
  }
  const rejected = { ok: false, reason: 'tab-mismatch' }
  expect(await invoke('open', input)).toEqual(rejected)
  Object.assign(runtime, {
    hostService: {
      list: () => ({
        hosts: [{ id: 's', links: { codexhost: 'a', cclink: 'b' }, address: 'ssh.example.org' }],
      }),
    },
    codexHostConnections: {
      listPersisted: () => [{ id: 'a' }],
      addresses: () => [{ kind: 'lan', address: 'http://10.0.1.2:80' }],
    },
    cclinkRemoteService: {
      hasCachedServer: (id: string) => id === 'b',
      cachedHostname: () => 'cc.local',
    },
  })
  expect(await invoke('open', input, 2)).toEqual(rejected)
  for (const hostKey of ['ssh:x', 'cclink:x', 'codexhost:x', undefined])
    expect(await invoke('open', { ...input, hostKey })).toEqual(rejected)
  for (const workspaceKey of ['/other', null, 'codexhost://a/b'])
    expect(await invoke('open', { ...input, workspaceKey })).toEqual(rejected)
  expect(await invoke('open', { ...input, deviceId: crypto.randomUUID() })).toEqual({
    ok: false,
    reason: 'device-missing',
  })
  const hostKeys = ['codexhost:a', 'cclink:b', 'ssh:s']
  for (const hostKey of hostKeys) {
    const sessionId = crypto.randomUUID()
    expect(await invoke('open', { ...input, sessionId, hostKey })).toMatchObject({ ok: true })
    expect(await invoke('bindHost', sessionId)).toBe(false)
    await invoke('read', sessionId)
    expect(await invoke('bindHost', sessionId, 2)).toBe(false)
    expect(await invoke('bindHost', sessionId)).toBe(true)
    expect(await invoke('hostTarget', hostKey)).toEqual({
      device,
      hostKeys,
      candidates: ['10.0.1.2', 'cc.local', 'ssh.example.org'],
      reason: null,
    })
    await invoke('close', sessionId)
  }
})

it('only accepts host clipboard gestures for the reporting sender and active Tab', async () => {
  Object.assign(runtime, { hostService: { list: () => ({ hosts: [{ id: 's', links: {} }] }) } })
  const device = (await invoke('saveDevice', {
    id: null,
    name: 'test',
    host: 'test.local',
    port: 5900,
  })) as { id: string }
  const sessionId = crypto.randomUUID()
  const call = (method: string, ...args: unknown[]) =>
    handlers.get('remoteDesktop:' + method)!({ sender: { id: 1 } }, sessionId, ...args)
  const gesture = (code: string) =>
    runtime.mainWindow.webContents.emit(
      'before-input-event',
      {},
      { type: 'keyDown', code, meta: true },
    )
  expect(
    await invoke('open', {
      workspaceKey: '/hosts',
      tabId: 'h',
      ownerKey: null,
      sessionId,
      deviceId: device.id,
      hostKey: 'ssh:s',
    }),
  ).toMatchObject({ ok: true })
  await invoke('read', sessionId)
  expect(
    await handlers.get('remoteDesktop:setActive')!({ sender: { id: 2 } }, sessionId, true),
  ).toBe(false)
  gesture('KeyV')
  expect(await call('pasteImage', true)).toBe('cancelled')
  gesture('KeyC')
  expect(await call('copyText', 1, null)).toBe(false)
  expect(await call('setActive', true)).toBe(true)
  gesture('KeyV')
  expect(await call('pasteImage', true)).toBe('no-image')
  gesture('KeyC')
  expect(await call('copyText', 2, null)).toBe(true)
  await call('setActive', false)
  expect(await call('copyText', 2, 'stale')).toBe(false)
  await call('setActive', true)
  gesture('KeyC')
  expect(await call('copyText', 3, null)).toBe(true)
  expect(await call('copyText', 3, 'ok')).toBe(true)
  expect(writeText).toHaveBeenCalledExactlyOnceWith('ok')
  expect(runtime.workbenchTabModel.getProjection).not.toHaveBeenCalled()
})

it.each(['hosts', 'hub'])(
  'isolates unbound VNC in the registered %s space',
  async (manualSpace) => {
    const device = (await invoke('saveDevice', {
      id: null,
      name: 'Mac',
      host: 'mac.local',
      port: 5900,
    })) as { id: string }
    const sessionId = crypto.randomUUID()
    const input = {
      manualSpace,
      workspaceKey: '/' + manualSpace,
      ownerKey: null,
      sessionId,
      tabId: 'manual',
      deviceId: device.id,
    }
    const denied = { ok: false, reason: 'tab-mismatch' }
    const active = runtime.workspaceStateService.getActiveLocalWorkspace
    active.mockReturnValue({ workspacePath: '/other' })
    expect(await invoke('open', input)).toEqual(denied)
    active.mockReturnValue({ workspacePath: input.workspaceKey })
    expect(await invoke('open', input, 2)).toEqual(denied)
    expect(await invoke('open', { ...input, workspaceKey: '/other' })).toEqual(denied)
    expect(await invoke('open', { ...input, hostKey: 'ssh:s' })).toEqual(denied)
    expect(await invoke('open', input)).toMatchObject({ ok: true })
    await invoke('read', sessionId)
    expect(await invoke('bindHost', sessionId)).toBe(false)
    expect(
      await handlers.get('remoteDesktop:setActive')!({ sender: { id: 1 } }, sessionId, true),
    ).toBe(true)
  },
)

it('rejects host binding from a verified standalone project VNC tab', async () => {
  const device = (await invoke('saveDevice', {
    id: null,
    name: 'other',
    host: 'other.local',
    port: 5900,
  })) as { id: string }
  const sessionId = crypto.randomUUID()
  runtime.workbenchTabModel.getProjection.mockResolvedValue({
    activeTabId: 'manual',
    tabs: [{ id: 'manual', type: 'remote-desktop', desktopTarget: { deviceId: device.id } }],
  })
  expect(
    await invoke('open', {
      workspaceKey: 'codexhost://mac/project',
      ownerKey: null,
      sessionId,
      tabId: 'manual',
      deviceId: device.id,
    }),
  ).toMatchObject({ ok: true })
  await invoke('read', sessionId)
  expect(await invoke('bindHost', sessionId)).toBe(false)
  expect(await invoke('hostTarget', 'codexhost:mac')).toMatchObject({ device: null })
})
