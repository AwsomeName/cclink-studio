import { ipcRenderer } from 'electron'
import {
  androidIpc,
  androidIpcEvents,
  parseAndroidEventMessage,
  parseScrcpyVideoFrame,
  type AndroidApiContract,
} from '../shared/ipc/android'
import { invokeIpcContract } from './ipc-contract-client'

export const androidApi: AndroidApiContract = {
  reconnect: (leaseId) => invokeIpcContract(androidIpc.reconnect, leaseId),
  listPhysicalDevices: () => invokeIpcContract(androidIpc.listPhysicalDevices),
  getHostsSnapshot: () => invokeIpcContract(androidIpc.getHostsSnapshot),
  getDiagnostics: () => invokeIpcContract(androidIpc.getDiagnostics),
  connectPhysical: (serial) => invokeIpcContract(androidIpc.connectPhysical, serial),
  disconnectPhysical: () => invokeIpcContract(androidIpc.disconnectPhysical),
  pairWifi: (input) => invokeIpcContract(androidIpc.pairWifi, input),
  connectWifi: (input) => invokeIpcContract(androidIpc.connectWifi, input),
  disconnectWifi: (address) => invokeIpcContract(androidIpc.disconnectWifi, address),
  enableTcpip: (input) => invokeIpcContract(androidIpc.enableTcpip, input),
  upsertKnownDevice: (input) => invokeIpcContract(androidIpc.upsertKnownDevice, input),
  removeKnownDevice: (id) => invokeIpcContract(androidIpc.removeKnownDevice, id),
  getDeviceScreenState: (serial) => invokeIpcContract(androidIpc.getDeviceScreenState, serial),
  onStoreInstallProgress: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const message = parseAndroidEventMessage(value)
      if (message !== null) callback(message)
    }
    ipcRenderer.on(androidIpcEvents.storeInstallProgress, handler)
    return () => ipcRenderer.removeListener(androidIpcEvents.storeInstallProgress, handler)
  },
  retryStoreInstall: () => invokeIpcContract(androidIpc.retryStoreInstall),
  tap: (x, y) => invokeIpcContract(androidIpc.tap, x, y),
  swipe: (x1, y1, x2, y2, duration) =>
    invokeIpcContract(androidIpc.swipe, x1, y1, x2, y2, duration),
  pressKey: (key) => invokeIpcContract(androidIpc.pressKey, key),
  typeText: (text) => invokeIpcContract(androidIpc.typeText, text),
  screenshot: () => invokeIpcContract(androidIpc.screenshot),
  getDeviceInfo: () => invokeIpcContract(androidIpc.getDeviceInfo),
  listPackages: (filter) => invokeIpcContract(androidIpc.listPackages, filter),
  getDeviceId: () => invokeIpcContract(androidIpc.getDeviceId),
  dumpUi: () => invokeIpcContract(androidIpc.dumpUi),
  installApk: (path) => invokeIpcContract(androidIpc.installApk, path),
  pushPhoneDelivery: (input) => invokeIpcContract(androidIpc.pushPhoneDelivery, input),
  openPhoneDeliveryApp: (input) => invokeIpcContract(androidIpc.openPhoneDeliveryApp, input),
  listPhoneApps: (input) => invokeIpcContract(androidIpc.listPhoneApps, input),
  getPhoneBindings: (input) => invokeIpcContract(androidIpc.getPhoneBindings, input),
  bindPhoneApp: (input) => invokeIpcContract(androidIpc.bindPhoneApp, input),
  unbindPhoneApp: (input) => invokeIpcContract(androidIpc.unbindPhoneApp, input),
  migrateLegacyPhoneBindings: (input) =>
    invokeIpcContract(androidIpc.migrateLegacyPhoneBindings, input),
  connectMirror: (deviceId, leaseId) =>
    invokeIpcContract(androidIpc.connectMirror, deviceId, leaseId),
  disconnectMirror: (leaseId) => invokeIpcContract(androidIpc.disconnectMirror, leaseId),
  sendTouch: (data) => ipcRenderer.send(androidIpcEvents.touch, data),
  onVideoFrame: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const frame = parseScrcpyVideoFrame(value)
      if (frame) callback(frame)
    }
    ipcRenderer.on(androidIpcEvents.videoFrame, handler)
    return () => ipcRenderer.removeListener(androidIpcEvents.videoFrame, handler)
  },
  onMirrorError: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const error = parseAndroidEventMessage(value)
      if (error !== null) callback(error)
    }
    ipcRenderer.on(androidIpcEvents.mirrorError, handler)
    return () => ipcRenderer.removeListener(androidIpcEvents.mirrorError, handler)
  },
  onMirrorDisconnected: (callback) => {
    const handler = (): void => callback()
    ipcRenderer.on(androidIpcEvents.mirrorDisconnected, handler)
    return () => ipcRenderer.removeListener(androidIpcEvents.mirrorDisconnected, handler)
  },
}
