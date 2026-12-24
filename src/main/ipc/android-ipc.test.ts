import { beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { WebAffair } from '../../shared/web-affairs/web-affair-types'
import { registerAndroidIpc } from './android-ipc'

const mockIpcMain = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  listeners: new Map<string, (...args: any[]) => any>(),
  handle: vi.fn((channel: string, handler: (...args: any[]) => any) => {
    mockIpcMain.handlers.set(channel, handler)
  }),
  on: vi.fn((channel: string, listener: (...args: any[]) => any) => {
    mockIpcMain.listeners.set(channel, listener)
  }),
}))

vi.mock('electron', () => ({ ipcMain: mockIpcMain }))

describe('registerAndroidIpc', () => {
  beforeEach(() => {
    mockIpcMain.handlers.clear()
    mockIpcMain.listeners.clear()
  })

  it('only records a transfer after the bound physical device receives every material', async () => {
    const workspacePath = await mkdtemp(join(tmpdir(), 'phone-ipc-'))
    try {
      const runtime = createRuntime()
      const sender = { id: 12 }
      const input = { workspacePath, serial: 'phone-A', affairId: randomUUID() }
      const recordTransfer = vi.fn(async () => {})
      const materials = await Promise.all(
        ['draft.md', 'card.png'].map(async (name) => {
          const path = join(workspacePath, name)
          await writeFile(path, name)
          const info = await stat(path)
          return {
            path,
            name,
            state: 'available',
            size: info.size,
            modifiedAt: info.mtime.toISOString(),
          }
        }),
      )
      const affair = {
        id: input.affairId,
        phoneDelivery: { serial: input.serial },
        materials,
        status: 'active',
        flow: { nodes: [{ status: 'ready' }] },
      } as unknown as WebAffair
      const prepare = vi.fn(async () => ({ affair, recordTransfer }))
      const canActivateWorkspace = vi.fn(() => false)
      let fail = true
      const send = vi.fn(async (_serial: string, args: string[]) => {
        if (fail && args[0] === 'push' && args[1].endsWith('png')) throw Error('设备离线')
      })
      registerAndroidIpc(
        { ...runtime.adbBridge, execAdbWithSerial: send } as never,
        runtime.mainWindow as never,
        runtime.scrcpyBridge as never,
        runtime.activeDeviceManager as never,
        runtime.physicalDeviceManager as never,
        createGuard(sender) as never,
        { canActivateWorkspace } as never,
        prepare,
      )
      const push = mockIpcMain.handlers.get('android:pushPhoneDelivery')!
      expect(() => push({ sender: 'other' }, input)).toThrow('untrusted')
      await expect(push({ sender }, input)).rejects.toThrow('工作空间')
      await expect(push({ sender }, { ...input, remotePath: 'other' })).rejects.toThrow()
      expect(prepare).not.toHaveBeenCalled()
      canActivateWorkspace.mockReturnValue(true)
      const device = { serial: input.serial, state: 'device', isEmulator: false }
      runtime.physicalDeviceManager.listPhysicalDevices.mockResolvedValue([
        { ...device, isEmulator: true },
      ])
      await expect(push({ sender }, input)).rejects.toThrow('真机')
      expect(send).not.toHaveBeenCalled()
      runtime.physicalDeviceManager.listPhysicalDevices.mockResolvedValue([device])
      await expect(push({ sender }, input)).rejects.toThrow('设备离线')
      expect(recordTransfer).not.toHaveBeenCalled()
      fail = false
      const first = push({ sender }, input)
      await expect(push({ sender }, input)).rejects.toThrow('正在传送')
      expect((await first).files).toHaveLength(2)
      expect(send.mock.calls.every(([serial]) => serial === input.serial)).toBe(true)
      expect(recordTransfer).toHaveBeenCalledExactlyOnceWith(2)
    } finally {
      await rm(workspacePath, { recursive: true, force: true })
    }
  })

  it('rejects an untrusted sender before an APK install', () => {
    const runtime = createRuntime()
    register(runtime)

    expect(() =>
      mockIpcMain.handlers.get('android:installApk')?.({ sender: 'other' }, '/tmp/application.apk'),
    ).toThrow('untrusted')
    expect(runtime.adbBridge.installApk).not.toHaveBeenCalled()
  })

  it('rejects a relative or non-APK install path', async () => {
    const runtime = createRuntime()
    register(runtime)

    await expect(
      mockIpcMain.handlers.get('android:installApk')?.({ sender: 'trusted' }, '../payload.sh'),
    ).rejects.toThrow()
    expect(runtime.adbBridge.installApk).not.toHaveBeenCalled()
  })

  it('rejects a renderer APK path when its picker capability is missing', async () => {
    const runtime = createRuntime()
    const sender = { id: 21 }
    const fileService = {
      withAccess: (_context: unknown, operation: () => unknown) => operation(),
      assertReadableFile: vi.fn().mockRejectedValue(new Error('OUTSIDE_WORKSPACE')),
    }
    registerAndroidIpc(
      runtime.adbBridge as never,
      runtime.mainWindow as never,
      runtime.scrcpyBridge as never,
      runtime.activeDeviceManager as never,
      runtime.physicalDeviceManager as never,
      createGuard(sender) as never,
      fileService as never,
    )

    await expect(
      mockIpcMain.handlers.get('android:installApk')?.({ sender }, '/outside/application.apk'),
    ).rejects.toThrow('OUTSIDE_WORKSPACE')
    expect(runtime.adbBridge.installApk).not.toHaveBeenCalled()
  })

  it('drops malformed and untrusted touch events', () => {
    const runtime = createRuntime()
    register(runtime)
    const listener = mockIpcMain.listeners.get('scrcpy:touch')

    listener?.({ sender: 'other' }, { action: 0, x: 1, y: 1, pressure: 1 })
    listener?.({ sender: 'trusted' }, { action: 9, x: 1, y: 1, pressure: 1 })
    expect(runtime.scrcpyBridge.injectTouch).not.toHaveBeenCalled()

    listener?.({ sender: 'trusted' }, { action: 0, x: 1, y: 1, pressure: 1 })
    expect(runtime.scrcpyBridge.injectTouch).toHaveBeenCalledWith(0, 1, 1, 1)
  })
})

function createRuntime() {
  return {
    adbBridge: {
      installApk: vi.fn(),
      getDeviceId: vi.fn(),
    },
    mainWindow: {
      isDestroyed: vi.fn(() => false),
      webContents: { send: vi.fn() },
    },
    scrcpyBridge: {
      injectTouch: vi.fn(async () => undefined),
      connect: vi.fn(),
      disconnect: vi.fn(),
    },
    activeDeviceManager: { getSerial: vi.fn() },
    physicalDeviceManager: { listPhysicalDevices: vi.fn(), connect: vi.fn(), disconnect: vi.fn() },
  }
}

function register(runtime: ReturnType<typeof createRuntime>): void {
  registerAndroidIpc(
    runtime.adbBridge as never,
    runtime.mainWindow as never,
    runtime.scrcpyBridge as never,
    runtime.activeDeviceManager as never,
    runtime.physicalDeviceManager as never,
    createGuard('trusted') as never,
  )
}

function createGuard(trustedSender: unknown) {
  return {
    assert: (event: { sender: unknown }) => {
      if (event.sender !== trustedSender) throw new Error('untrusted')
    },
    isTrusted: (event: { sender: unknown }) => event.sender === trustedSender,
  }
}
