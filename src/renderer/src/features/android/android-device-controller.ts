import type { AndroidDeviceInfo, AndroidHostsSnapshot } from '@shared/ipc/android'
import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import { useAndroidStore } from '../../stores/android-store'
import { useTabStore } from '../../stores/tab-store'
import { captureWorkbenchIntent } from '../../utils/workbench-intent'

/**
 * 刷新 Android 主机快照（adb 可用性 + 实时设备 + 已记忆 Wi-Fi 备注记录 + 当前活跃 serial）。
 * 无 adb 时主进程静默返回 adbAvailable: false，不阻断主机页或其他页面。
 */
export async function refreshAndroidHostsSnapshot(): Promise<AndroidHostsSnapshot | null> {
  const api = window.cclinkStudio?.android
  if (!api?.getHostsSnapshot) return null
  const snapshot = await api.getHostsSnapshot()
  useAndroidStore.getState().applyHostsSnapshot(snapshot)
  return snapshot
}

/** 核验指定真机当前在线且已授权。 */
export async function assertAndroidDeviceOnline(serial: string): Promise<void> {
  const devices = await window.cclinkStudio.android.listPhysicalDevices()
  useAndroidStore.getState().setPhysicalDevices(devices.filter((item) => !item.isEmulator))
  if (!devices.some((d) => d.serial === serial && d.state === 'device' && !d.isEmulator)) {
    throw new Error(`手机 ${serial} 未在线或未授权，请先确认设备在线并允许 USB/无线调试`)
  }
}

/**
 * 将指定真机设为全局活跃设备（与「我的公司」和「主机管理」共用同一连接与状态核验流程）。
 */
export async function activateAndroidPhysicalDevice(
  serial: string,
  options?: { workspaceRef?: LocalWorkspaceRef },
): Promise<{ serial: string; deviceInfo: AndroidDeviceInfo }> {
  const intent = options?.workspaceRef ? captureWorkbenchIntent(options.workspaceRef) : null
  await assertAndroidDeviceOnline(serial)
  intent?.assertCurrent()

  const previousSerial = useAndroidStore.getState().activeSerial
  if (previousSerial && previousSerial !== serial && useAndroidStore.getState().mirrorConnected) {
    await window.cclinkStudio.android.disconnectMirror().catch(() => undefined)
    useAndroidStore.getState().setMirrorConnected(false)
  }

  const connection = await window.cclinkStudio.android.connectPhysical(serial)
  const diagnostics = await window.cclinkStudio.android.getDiagnostics()
  if (
    !connection.success ||
    connection.serial !== serial ||
    diagnostics.activeSerial !== serial ||
    diagnostics.boundSerial !== serial
  ) {
    throw new Error('当前真机与所选设备不一致，请重新连接')
  }
  const android = useAndroidStore.getState()
  android.setDeviceInfo(connection.deviceInfo)
  android.setDeviceMode('physical')
  android.setActiveSerial(serial)
  intent?.assertCurrent()
  return { serial, deviceInfo: connection.deviceInfo }
}

/**
 * 取消当前全局活跃设备（断开投屏流并解绑活跃设备；不影响后台保活的 ADB Shell 终端）。
 */
export async function deactivateAndroidPhysicalDevice(): Promise<void> {
  await window.cclinkStudio.android.disconnectMirror().catch(() => undefined)
  await window.cclinkStudio.android.disconnectPhysical()
  const android = useAndroidStore.getState()
  android.setMirrorConnected(false)
  android.setDeviceMode(null)
  android.setActiveSerial(null)
  android.setDeviceInfo(null)
}

/**
 * 激活真机并在指定工作空间（及可选 tabScope）打开投屏 Tab。
 * 「我的公司」与「主机管理」共用此入口，确保单活跃设备状态一致。
 */
export async function openAndroidMirrorTab(
  serial: string,
  workspaceRef: LocalWorkspaceRef,
  options?: { title?: string; tabScope?: string },
): Promise<{ serial: string; deviceInfo: AndroidDeviceInfo }> {
  const result = await activateAndroidPhysicalDevice(serial, { workspaceRef })
  const title = options?.title ?? `手机 · ${result.deviceInfo.model}`
  const tabStore = useTabStore.getState()
  // 切换活跃设备时，关闭其他 host scope 下残留的旧投屏 Tab，避免误导用户以为多路投屏同时存活。
  if (options?.tabScope) {
    for (const tab of tabStore.tabs) {
      if (tab.type === 'android' && tab.tabScope && tab.tabScope !== options.tabScope) {
        tabStore.closeTab(tab.id)
      }
    }
  }
  tabStore.openTab({
    type: 'android',
    title,
    icon: '📱',
    workspaceRef,
    ...(options?.tabScope ? { tabScope: options.tabScope } : {}),
  })
  return result
}
