/**
 * PhysicalDeviceManager —— 物理真机的发现与连接管理（USB + Wi-Fi ADB）
 *
 * 本类管理通过 USB / Wi-Fi ADB 连接的自有物理真机。不持有进程，只负责：
 * 发现设备（附带型号/系统版本缓存，避免轮询反复唤醒手机）、
 * Wi-Fi ADB 配对/连接/断开、把真机 serial 注入 AdbBridge + 注册为活跃设备、断开。
 */
import type { AdbBridge, DeviceInfo } from './adb-bridge'
import type { ActiveDeviceManager } from './active-device-manager'
import type { AndroidTransport, PhysicalDevice } from '../../shared/ipc/android'

export type { PhysicalDevice } from '../../shared/ipc/android'

export function inferAndroidTransport(serial: string): AndroidTransport {
  if (serial.includes('._adb-tls-connect._tcp')) return 'wifi'
  if (/^(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9._-]+):\d{1,5}$/u.test(serial)) return 'wifi'
  return 'usb'
}

interface CachedDeviceMeta {
  model?: string
  androidVersion?: string
}

export class PhysicalDeviceManager {
  private generation = 0
  private readonly metaCache = new Map<string, CachedDeviceMeta>()

  constructor(
    private adbBridge: AdbBridge,
    private activeDeviceManager: ActiveDeviceManager,
  ) {}

  async isAdbAvailable(): Promise<boolean> {
    return this.adbBridge.isAdbAvailable()
  }

  /**
   * 发现所有物理真机（非 emulator-*，含 unauthorized 便于 UI 引导授权）
   *
   * 仅对 state==='device' 且尚未缓存的设备查询型号与 Android 版本，避免高频轮询反复唤醒手机。
   */
  async listPhysicalDevices(): Promise<PhysicalDevice[]> {
    const devices = await this.adbBridge.listAllDevices()
    const physical = devices.filter((d) => !d.isEmulator)
    const onlineSerials = new Set(physical.filter((d) => d.state === 'device').map((d) => d.serial))
    for (const cachedSerial of this.metaCache.keys()) {
      if (!onlineSerials.has(cachedSerial)) this.metaCache.delete(cachedSerial)
    }

    const result: PhysicalDevice[] = []
    for (const d of physical) {
      let meta = this.metaCache.get(d.serial)
      if (d.state === 'device' && !meta) {
        meta = await this.readDeviceMeta(d.serial)
        this.metaCache.set(d.serial, meta)
      }
      result.push({
        serial: d.serial,
        state: d.state,
        isEmulator: false,
        transport: inferAndroidTransport(d.serial),
        ...(meta?.model ? { model: meta.model } : {}),
        ...(meta?.androidVersion ? { androidVersion: meta.androidVersion } : {}),
      })
    }
    return result
  }

  private async readDeviceMeta(serial: string): Promise<CachedDeviceMeta> {
    let model: string | undefined
    let androidVersion: string | undefined
    try {
      const out = (
        await this.adbBridge.execAdbWithSerial(serial, ['shell', 'getprop', 'ro.product.model'])
      ).stdout.trim()
      if (out) model = out
    } catch {
      // 取型号失败不影响发现
    }
    try {
      const ver = (
        await this.adbBridge.execAdbWithSerial(serial, [
          'shell',
          'getprop',
          'ro.build.version.release',
        ])
      ).stdout.trim()
      if (ver) androidVersion = ver
    } catch {
      // 取系统版本失败不影响发现
    }
    return {
      ...(model ? { model } : {}),
      ...(androidVersion ? { androidVersion } : {}),
    }
  }

  async pairWifi(address: string, pairingCode: string): Promise<{ ok: boolean; message: string }> {
    return this.adbBridge.pairWifi(address, pairingCode)
  }

  async connectWifi(address: string): Promise<{ ok: boolean; message: string }> {
    this.metaCache.delete(address)
    return this.adbBridge.connectWifi(address)
  }

  async disconnectWifi(address: string): Promise<{ ok: boolean; message: string }> {
    this.metaCache.delete(address)
    if (this.activeDeviceManager.getActive()?.serial === address) {
      await this.disconnect()
    }
    return this.adbBridge.disconnectWifi(address)
  }

  async enableTcpip(
    serial: string,
    port?: number,
  ): Promise<{ ok: boolean; port: number; ip?: string; address?: string; message: string }> {
    return this.adbBridge.enableTcpip(serial, port)
  }

  /**
   * 连接指定真机：注入 serial + 注册为活跃设备
   *
   * 注册到 ActiveDeviceManager 会触发下游联动（AgentDeviceManager 记录 serial、
   * scrcpy 由调用方按需 connect）。
   */
  async connect(serial: string): Promise<{ deviceInfo: DeviceInfo }> {
    // Read against the requested serial without retargeting existing tools mid-switch.
    const generation = ++this.generation
    if (serial.startsWith('emulator-')) throw Error('请选择物理真机')
    const deviceInfo = await this.adbBridge.getDeviceInfo(serial)
    if (generation !== this.generation) throw Error('真机选择已变化')
    this.adbBridge.setSerial(serial)
    this.activeDeviceManager.set(serial, 'physical')
    this.metaCache.set(serial, {
      model: deviceInfo.model,
      androidVersion: deviceInfo.androidVersion,
    })
    return { deviceInfo }
  }

  /** 断开真机：清除活跃设备（联动 unbind session + scrcpy disconnect）+ 解绑 serial */
  async disconnect(): Promise<void> {
    this.generation++
    this.activeDeviceManager.clear()
    this.adbBridge.clearSerial()
  }

  /** 检查指定真机是否在线（状态 device） */
  async isOnline(serial: string): Promise<boolean> {
    return this.adbBridge.isSerialOnline(serial)
  }
}
