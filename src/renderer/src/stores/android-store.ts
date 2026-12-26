import { create } from 'zustand'
import type {
  AndroidDeviceInfo,
  AndroidHostsSnapshot,
  KnownAndroidDevice,
  PhysicalDevice,
} from '@shared/ipc/android'

/** 应用商店引导安装阶段 */
export type StoreInstallPhase = 'idle' | 'installing' | 'done' | 'failed'

/** 当前活跃设备类型（当前主流程只主动连接 physical 真机） */
export type DeviceMode = 'physical' | null

/** 发现的物理真机（adb，含 unauthorized 便于 UI 引导授权） */
export type PhysicalDeviceInfo = PhysicalDevice

/**
 * Android Store
 *
 * 管理 Android 设备状态（「主机管理」与「我的公司」共用同一状态源）。
 */
interface AndroidState {
  /** 设备信息 */
  deviceInfo: AndroidDeviceInfo | null
  /** scrcpy 是否已连接（画面流） */
  mirrorConnected: boolean
  /** 设备屏幕分辨率 */
  screenSize: { width: number; height: number } | null
  /** 应用商店引导安装状态（提升到 store 层，避免 Tab 未挂载时漏事件） */
  storeInstall: {
    phase: StoreInstallPhase
    message?: string
  }
  /** 当前活跃设备类型（physical / null） */
  deviceMode: DeviceMode
  /** 当前全局活跃真机 serial（与主进程 ActiveDeviceManager 保持同步） */
  activeSerial: string | null
  /** 本机是否检测到 adb（null 表示尚未检测） */
  adbAvailable: boolean | null
  /** 发现的物理真机列表 */
  physicalDevices: PhysicalDeviceInfo[]
  /** 已知 Wi-Fi 设备备注与上次地址 */
  knownDevices: KnownAndroidDevice[]
  /** 已知设备文件损坏恢复提示 */
  knownDevicesNotice?: string

  // Actions
  setDeviceInfo: (info: AndroidState['deviceInfo']) => void
  setMirrorConnected: (connected: boolean) => void
  setScreenSize: (size: { width: number; height: number } | null) => void
  setStoreInstall: (state: { phase: StoreInstallPhase; message?: string }) => void
  setDeviceMode: (mode: DeviceMode) => void
  setActiveSerial: (serial: string | null) => void
  setPhysicalDevices: (devices: PhysicalDeviceInfo[]) => void
  applyHostsSnapshot: (snapshot: AndroidHostsSnapshot) => void
  reset: () => void
}

const initialState = {
  deviceInfo: null,
  mirrorConnected: false,
  screenSize: null,
  storeInstall: { phase: 'idle' as StoreInstallPhase },
  deviceMode: null as DeviceMode,
  activeSerial: null as string | null,
  adbAvailable: null as boolean | null,
  physicalDevices: [],
  knownDevices: [],
  knownDevicesNotice: undefined as string | undefined,
}

export const useAndroidStore = create<AndroidState>((set) => ({
  ...initialState,

  setDeviceInfo: (info) => set({ deviceInfo: info }),
  setMirrorConnected: (connected) => set({ mirrorConnected: connected }),
  setScreenSize: (size) => set({ screenSize: size }),
  setStoreInstall: (storeInstall) => set({ storeInstall }),
  setDeviceMode: (mode) => set({ deviceMode: mode }),
  setActiveSerial: (activeSerial) => set({ activeSerial }),
  setPhysicalDevices: (physicalDevices) => set({ physicalDevices }),
  applyHostsSnapshot: (snapshot) =>
    set((current) => ({
      adbAvailable: snapshot.adbAvailable,
      physicalDevices: snapshot.devices.filter((item) => !item.isEmulator),
      knownDevices: snapshot.knownDevices,
      knownDevicesNotice: snapshot.knownDevicesNotice,
      activeSerial: snapshot.activeSerial,
      deviceMode: snapshot.activeSerial
        ? 'physical'
        : current.mirrorConnected
          ? current.deviceMode
          : null,
    })),
  reset: () => set(initialState),
}))
