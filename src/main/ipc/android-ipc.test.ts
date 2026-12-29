import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { WebAffair } from '../../shared/web-affairs/web-affair-types'
import { KnownAndroidStore } from '../android/known-android-store'
import { PhoneBindingStore } from '../android/phone-binding-store'
import { registerAndroidIpc, type PhoneDeliveryHost } from './android-ipc'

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

const CSDN = 'net.csdn.csdnplus'
const ACCOUNT = randomUUID()
const OTHER_ACCOUNT = randomUUID()
const SERIAL = 'phone-A'

/** 模拟 adb：按命令内容返回设备输出，记录每次调用的 serial 与参数。 */
function fakeAdb(options: {
  sizes?: Map<string, number>
  packages?: string
  installed?: boolean
  foreground?: string
  locked?: boolean
  pushError?: string
}) {
  return vi.fn(async (_serial: string, args: string[]) => {
    const command = args.join(' ')
    const out = (stdout: string) => ({ stdout, stderr: '' })
    if (args[0] === 'push') {
      if (options.pushError) throw Error(options.pushError)
      return out('1 file pushed')
    }
    if (command.includes('stat -c')) {
      const name = /'([^']+)'$/u.exec(command)?.[1] ?? ''
      return out(`${options.sizes?.get(name.split('/').pop()!) ?? 0}\n`)
    }
    if (command.includes('pm list packages')) return out(options.packages ?? '')
    if (command.includes('pm path'))
      return out(options.installed === false ? '' : 'package:/data/app/base.apk\n')
    if (command.includes('getprop ro.build.version.sdk')) return out('33\n')
    if (command.includes('content call')) return out('Result: Bundle[{}]\n')
    if (command.includes('dumpsys power')) return out('mWakefulness=Awake\n')
    if (command.includes('dumpsys window policy'))
      return out(`KeyguardServiceDelegate\n  showing=${options.locked ? 'true' : 'false'}\n`)
    if (command.includes('monkey')) return out('Events injected: 1\n')
    if (command.includes('dumpsys activity activities'))
      return out(
        `  mResumedActivity: ActivityRecord{1a2b u0 ${options.foreground ?? CSDN}/.Main t9}\n`,
      )
    return out('')
  })
}

describe('registerAndroidIpc', () => {
  let workspacePath = ''

  beforeEach(async () => {
    mockIpcMain.handlers.clear()
    mockIpcMain.listeners.clear()
    workspacePath = await realpath(await mkdtemp(join(tmpdir(), 'phone-ipc-')))
  })

  afterEach(async () => {
    await rm(workspacePath, { recursive: true, force: true })
  })

  async function phoneAffair(nodes: string[] = ['ready', 'blocked', 'blocked', 'blocked']) {
    const sizes = new Map<string, number>()
    const materials = await Promise.all(
      ['draft.md', 'card.png'].map(async (name, index) => {
        const path = join(workspacePath, name)
        await writeFile(path, name.repeat(index + 1))
        const info = await stat(path)
        sizes.set(`${String(index).padStart(2, '0')}-${name}`, info.size)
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
      id: randomUUID(),
      phoneDelivery: { serial: SERIAL, packageName: CSDN, platform: 'csdn' },
      accountIds: [ACCOUNT],
      materials,
      status: 'active',
      updatedAt: '2026-12-25T00:00:00.000Z',
      flow: { nodes: nodes.map((status, index) => ({ id: `n${index}`, status })) },
    } as unknown as WebAffair
    return { affair, sizes }
  }

  function setup(adb: ReturnType<typeof fakeAdb>, affair?: WebAffair) {
    const runtime = createRuntime()
    const sender = { id: 12 }
    const bindings = new PhoneBindingStore(join(workspacePath, 'bindings.json'))
    const record = vi.fn<PhoneDeliveryHost['record']>(async () => ({ ok: true }))
    const host: PhoneDeliveryHost = {
      bindings,
      resolveWorkspaceId: async () => 'ws-1',
      accountPlatform: (id) =>
        id === ACCOUNT
          ? { ok: true, platform: 'csdn' }
          : id === OTHER_ACCOUNT
            ? { ok: true, platform: 'zhihu' }
            : { ok: false, message: '账号不存在或已归档' },
      prepareAffair: vi.fn(async () => {
        if (!affair) throw Error('未找到当前工作空间的手机投递')
        return affair
      }),
      record,
    }
    const canActivateWorkspace = vi.fn(() => true)
    runtime.physicalDeviceManager.listPhysicalDevices.mockResolvedValue([
      { serial: SERIAL, state: 'device', isEmulator: false, model: 'Pixel 8' },
    ])
    registerAndroidIpc(
      { ...runtime.adbBridge, execAdbWithSerial: adb } as never,
      runtime.mainWindow as never,
      runtime.scrcpyBridge as never,
      runtime.activeDeviceManager as never,
      runtime.physicalDeviceManager as never,
      createGuard(sender) as never,
      { canActivateWorkspace } as never,
      host,
    )
    const call = (channel: string, input: unknown) =>
      mockIpcMain.handlers.get(`android:${channel}`)!({ sender }, input)
    return { runtime, sender, bindings, record, host, canActivateWorkspace, call }
  }

  it('transfers only to the bound phone, verifies sizes and records the real outcome', async () => {
    const { affair, sizes } = await phoneAffair()
    const adb = fakeAdb({ sizes })
    const { runtime, bindings, record, canActivateWorkspace, call, sender } = setup(adb, affair)
    const input = { workspacePath, serial: SERIAL, affairId: affair.id }
    const push = mockIpcMain.handlers.get('android:pushPhoneDelivery')!

    expect(() => push({ sender: 'other' }, input)).toThrow('untrusted')
    canActivateWorkspace.mockReturnValueOnce(false)
    await expect(push({ sender }, input)).rejects.toThrow('工作空间')
    await expect(push({ sender }, { ...input, remotePath: '/etc' })).rejects.toThrow()
    await expect(call('pushPhoneDelivery', { ...input, serial: 'phone-B' })).rejects.toThrow(
      '原手机',
    )

    // 未绑定：不碰设备，记录原因。
    await expect(call('pushPhoneDelivery', input)).resolves.toMatchObject({
      ok: false,
      code: 'not-bound',
    })
    expect(adb).not.toHaveBeenCalled()
    await bindings.upsert('ws-1', {
      serial: SERIAL,
      packageName: CSDN,
      platform: 'csdn',
      accountId: ACCOUNT,
    })

    // 设备离线（模拟器不算自有真机）。
    runtime.physicalDeviceManager.listPhysicalDevices.mockResolvedValueOnce([
      { serial: SERIAL, state: 'device', isEmulator: true },
    ])
    await expect(call('pushPhoneDelivery', input)).resolves.toMatchObject({
      code: 'device-offline',
    })
    expect(record).toHaveBeenLastCalledWith(affair, 'ws-1', {
      step: 'transfer',
      outcome: 'failed',
      note: expect.stringContaining('未在线'),
    })

    // 远端大小不符：传送失败，不记完成。
    sizes.set('01-card.png', 1)
    await expect(call('pushPhoneDelivery', input)).resolves.toMatchObject({
      ok: false,
      code: 'size-mismatch',
    })
    sizes.set('01-card.png', (await stat(join(workspacePath, 'card.png'))).size)

    const first = call('pushPhoneDelivery', input)
    await expect(call('pushPhoneDelivery', input)).rejects.toThrow('正在处理')
    await expect(first).resolves.toMatchObject({
      ok: true,
      files: [{ name: '00-draft.md' }, { name: '01-card.png' }],
      mediaScan: { requested: 1, failed: [] },
    })
    expect(adb.mock.calls.every(([serial]) => serial === SERIAL)).toBe(true)
    expect(record).toHaveBeenLastCalledWith(affair, 'ws-1', {
      step: 'transfer',
      outcome: 'completed',
      count: 2,
      note: expect.stringContaining('大小已核对'),
    })
  })

  it('reports a disconnected phone during push as a retryable device failure', async () => {
    const { affair, sizes } = await phoneAffair()
    const adb = fakeAdb({ sizes, pushError: "adb push failed: device 'phone-A' not found" })
    const { bindings, record, call } = setup(adb, affair)
    await bindings.upsert('ws-1', {
      serial: SERIAL,
      packageName: CSDN,
      platform: 'csdn',
      accountId: ACCOUNT,
    })
    await expect(
      call('pushPhoneDelivery', { workspacePath, serial: SERIAL, affairId: affair.id }),
    ).resolves.toMatchObject({ ok: false, code: 'device-offline' })
    expect(record).toHaveBeenCalledExactlyOnceWith(affair, 'ws-1', {
      step: 'transfer',
      outcome: 'failed',
      note: expect.stringContaining('断开'),
    })
  })

  it('opens the bound App and only completes the step when it is in the foreground', async () => {
    const { affair } = await phoneAffair(['completed', 'ready', 'blocked', 'blocked'])
    const input = { workspacePath, serial: SERIAL, affairId: affair.id }
    const binding = {
      serial: SERIAL,
      packageName: CSDN,
      platform: 'csdn',
      accountId: ACCOUNT,
    } as const

    const locked = setup(fakeAdb({ locked: true }), affair)
    await locked.bindings.upsert('ws-1', binding)
    await expect(locked.call('openPhoneDeliveryApp', input)).resolves.toMatchObject({
      ok: false,
      code: 'device-locked',
    })
    expect(locked.record).toHaveBeenLastCalledWith(affair, 'ws-1', {
      step: 'open-app',
      outcome: 'failed',
      note: expect.stringContaining('锁屏'),
    })

    mockIpcMain.handlers.clear()
    const missing = setup(fakeAdb({ installed: false }), affair)
    await missing.bindings.upsert('ws-1', binding)
    await expect(missing.call('openPhoneDeliveryApp', input)).resolves.toMatchObject({
      code: 'app-not-installed',
    })

    mockIpcMain.handlers.clear()
    const adb = fakeAdb({})
    const ok = setup(adb, affair)
    await ok.bindings.upsert('ws-1', binding)
    const opened = ok.call('openPhoneDeliveryApp', input)
    await expect(opened).resolves.toMatchObject({ ok: true, packageName: CSDN })
    expect(ok.record).toHaveBeenLastCalledWith(affair, 'ws-1', {
      step: 'open-app',
      outcome: 'completed',
      packageName: CSDN,
      note: expect.stringContaining('前台是CSDN'),
    })
    expect(adb.mock.calls.every(([serial]) => serial === SERIAL)).toBe(true)
  })

  it('refuses to open an App for legacy deliveries or out-of-order steps', async () => {
    const { affair } = await phoneAffair(['ready', 'blocked', 'blocked', 'blocked'])
    const { call } = setup(fakeAdb({}), affair)
    const input = { workspacePath, serial: SERIAL, affairId: affair.id }
    await expect(call('openPhoneDeliveryApp', input)).rejects.toThrow('不能执行')
    ;(affair as { phoneDelivery: object }).phoneDelivery = { serial: SERIAL }
    await expect(call('openPhoneDeliveryApp', input)).rejects.toThrow('旧版本')
  })

  it('binds only installed supported Apps to an account of the same platform', async () => {
    const adb = fakeAdb({
      packages: `package:${CSDN}\npackage:com.xingin.xhs\npackage:com.android.chrome\n`,
    })
    const { runtime, call, bindings } = setup(adb)
    await expect(call('listPhoneApps', { workspacePath, serial: SERIAL })).resolves.toEqual([
      { platform: 'csdn', packageName: CSDN, label: 'CSDN', manualOnly: false },
      { platform: 'xiaohongshu', packageName: 'com.xingin.xhs', label: '小红书', manualOnly: true },
    ])
    const bind = { workspacePath, serial: SERIAL, packageName: CSDN, accountId: ACCOUNT }
    await expect(
      call('bindPhoneApp', { ...bind, packageName: 'com.android.chrome' }),
    ).rejects.toThrow()
    await expect(call('bindPhoneApp', { ...bind, accountId: OTHER_ACCOUNT })).rejects.toThrow(
      '不是CSDN账号',
    )
    runtime.physicalDeviceManager.listPhysicalDevices.mockResolvedValueOnce([])
    await expect(call('bindPhoneApp', bind)).rejects.toThrow('未在线')
    await expect(call('bindPhoneApp', bind)).resolves.toMatchObject({
      bindings: [{ serial: SERIAL, packageName: CSDN, accountId: ACCOUNT, deviceLabel: 'Pixel 8' }],
    })
    await expect(bindings.list('ws-other')).resolves.toEqual({ bindings: [] })
    await expect(
      call('unbindPhoneApp', { workspacePath, serial: SERIAL, packageName: CSDN }),
    ).resolves.toEqual({ bindings: [] })
  })

  it('rejects binding an App that is not installed on the phone', async () => {
    const { call } = setup(fakeAdb({ installed: false }))
    await expect(
      call('bindPhoneApp', {
        workspacePath,
        serial: SERIAL,
        packageName: CSDN,
        accountId: ACCOUNT,
      }),
    ).rejects.toThrow('没有安装CSDN')
  })

  it('migrates legacy bindings only on exact App names and returns the rest for reselection', async () => {
    const { call } = setup(fakeAdb({}))
    const result = await call('migrateLegacyPhoneBindings', {
      workspacePath,
      bindings: [
        { serial: SERIAL, accountId: ACCOUNT, appName: ' CSDN ', deviceLabel: 'Pixel' },
        { serial: SERIAL, accountId: ACCOUNT, appName: 'CSDN 客户端' },
        { serial: SERIAL, accountId: OTHER_ACCOUNT, appName: 'CSDN' },
        { serial: SERIAL, accountId: 'missing', appName: '知乎' },
      ],
    })
    expect(result.migrated).toBe(1)
    expect(result.bindings).toMatchObject([{ packageName: CSDN, accountId: ACCOUNT }])
    expect(result.unresolved.map((item: { reason: string }) => item.reason)).toEqual([
      expect.stringContaining('无法识别'),
      expect.stringContaining('不是CSDN账号'),
      expect.stringContaining('不存在'),
    ])
    // 重复迁移不会重复添加。
    const again = await call('migrateLegacyPhoneBindings', {
      workspacePath,
      bindings: [{ serial: SERIAL, accountId: ACCOUNT, appName: 'CSDN' }],
    })
    expect(again).toMatchObject({ migrated: 1, unresolved: [] })
    expect(again.bindings).toHaveLength(1)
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

  it('只接受绑定真机与有效租约，释放仅限视图自己的命名空间', async () => {
    const runtime = createRuntime()
    runtime.adbBridge.getDeviceId.mockReturnValue('usb')
    runtime.activeDeviceManager.getSerial.mockReturnValue('usb')
    register(runtime)
    const event = { sender: 'trusted' }
    const connect = mockIpcMain.handlers.get('scrcpy:connect')!
    const disconnect = mockIpcMain.handlers.get('scrcpy:disconnect')!
    const id = crypto.randomUUID()
    await expect(connect(event, 'other', id)).rejects.toThrow('切换')
    await expect(disconnect(event, 'agent:foo')).rejects.toThrow()
    await connect(event, 'usb', id)
    await disconnect(event, id)
    expect(runtime.scrcpyBridge.leases.acquire).toHaveBeenCalledWith('usb', 'view:' + id)
    expect(runtime.scrcpyBridge.leases.release).toHaveBeenCalledWith('view:' + id)
    expect(runtime.scrcpyBridge.disconnect).not.toHaveBeenCalled()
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
  it('returns silent degraded snapshot when adb is missing and persists known Wi-Fi devices on connectWifi', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'android-ipc-known-'))
    try {
      const store = new KnownAndroidStore(join(dir, 'known-devices.json'))
      await store.upsert({
        name: 'OnePlus 12 · 展厅机',
        address: '192.168.31.156:38412',
        note: '离线记忆',
      })
      const runtime = createRuntime()
      runtime.activeDeviceManager.getSerial.mockReturnValue(null)
      runtime.physicalDeviceManager.isAdbAvailable.mockResolvedValue(false)
      registerAndroidIpc(
        runtime.adbBridge as never,
        runtime.mainWindow as never,
        runtime.scrcpyBridge as never,
        runtime.activeDeviceManager as never,
        runtime.physicalDeviceManager as never,
        createGuard('trusted') as never,
        null,
        undefined,
        store,
      )

      const snapshotHandler = mockIpcMain.handlers.get('android:getHostsSnapshot')!
      const degraded = (await snapshotHandler({ sender: 'trusted' })) as {
        adbAvailable: boolean
        devices: unknown[]
        knownDevices: Array<{ name: string; address: string }>
      }
      expect(degraded.adbAvailable).toBe(false)
      expect(degraded.devices).toEqual([])
      expect(degraded.knownDevices).toHaveLength(1)
      expect(degraded.knownDevices[0]?.name).toBe('OnePlus 12 · 展厅机')

      runtime.physicalDeviceManager.isAdbAvailable.mockResolvedValue(true)
      runtime.physicalDeviceManager.connectWifi.mockResolvedValue({
        ok: true,
        message: '已连接 192.168.31.88:43195',
      })
      runtime.physicalDeviceManager.listPhysicalDevices.mockResolvedValue([
        {
          serial: '192.168.31.88:43195',
          state: 'device',
          isEmulator: false,
          model: 'Pixel 8',
          androidVersion: '15',
          transport: 'wifi',
        },
      ])

      const connectHandler = mockIpcMain.handlers.get('android:connectWifi')!
      const connected = (await connectHandler(
        { sender: 'trusted' },
        { address: '192.168.31.88:43195', name: 'Pixel 8 · 测试主力', note: '回归' },
      )) as { success: boolean; knownDevice?: { name: string; address: string; model?: string } }
      expect(connected.success).toBe(true)
      expect(connected.knownDevice).toMatchObject({
        name: 'Pixel 8 · 测试主力',
        address: '192.168.31.88:43195',
        model: 'Pixel 8',
      })

      const pairHandler = mockIpcMain.handlers.get('android:pairWifi')!
      await expect(
        pairHandler({ sender: 'trusted' }, { address: '-s evil:5555', pairingCode: '123456' }),
      ).rejects.toThrow()
      await expect(
        pairHandler({ sender: 'trusted' }, { address: '192.168.31.88:37129', pairingCode: 'abc' }),
      ).rejects.toThrow()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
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
      leases: { acquire: vi.fn(), release: vi.fn() },
      injectTouch: vi.fn(async () => undefined),
      connect: vi.fn(),
      disconnect: vi.fn(),
    },
    activeDeviceManager: { getSerial: vi.fn() },
    physicalDeviceManager: {
      listPhysicalDevices: vi.fn(),
      isAdbAvailable: vi.fn(async () => true),
      connect: vi.fn(),
      disconnect: vi.fn(),
      pairWifi: vi.fn(),
      connectWifi: vi.fn(),
      disconnectWifi: vi.fn(),
      enableTcpip: vi.fn(),
    },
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
