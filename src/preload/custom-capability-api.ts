import { ipcRenderer } from 'electron'
import { invokeIpcContract } from './ipc-contract-client'
import {
  customCapabilityIpc,
  customCapabilityIpcEvents,
  capabilityEvents,
  type CustomCapabilityApiContract,
} from '../shared/ipc/custom-capability'
// Keep the entire workspaceRef on calls and validate it on every returned event.
export const customCapabilityApi: CustomCapabilityApiContract = {
  preview: (input) => invokeIpcContract(customCapabilityIpc.preview, input),
  home: (input) => invokeIpcContract(customCapabilityIpc.home, input),
  list: (input) => invokeIpcContract(customCapabilityIpc.list, input),
  open: (input) => invokeIpcContract(customCapabilityIpc.open, input),
  create: (input) => invokeIpcContract(customCapabilityIpc.create, input),
  rename: (input) => invokeIpcContract(customCapabilityIpc.rename, input),
  setSidebar: (input) => invokeIpcContract(customCapabilityIpc.setSidebar, input),
  remove: (input) => invokeIpcContract(customCapabilityIpc.remove, input),
  trust: (input) => invokeIpcContract(customCapabilityIpc.trust, input),
  snapshots: (input) => invokeIpcContract(customCapabilityIpc.snapshots, input),
  restore: (input) => invokeIpcContract(customCapabilityIpc.restore, input),
  mount: (input) => invokeIpcContract(customCapabilityIpc.mount, input),
  bounds: (input) => invokeIpcContract(customCapabilityIpc.bounds, input),
  unmount: (input) => invokeIpcContract(customCapabilityIpc.unmount, input),
  setState: (input) => invokeIpcContract(customCapabilityIpc.setState, input),
  dataFiles: (input) => invokeIpcContract(customCapabilityIpc.dataFiles, input),
  session: (input) => invokeIpcContract(customCapabilityIpc.session, input),
  bindSession: (input) => invokeIpcContract(customCapabilityIpc.bindSession, input),
  ackAgentRequest: (input) => invokeIpcContract(customCapabilityIpc.ackAgentRequest, input),
  onChanged: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown) => {
      const parsed = capabilityEvents.changed.safeParse(value)
      if (parsed.success) callback(parsed.data)
    }
    ipcRenderer.on(customCapabilityIpcEvents.changed, handler)
    return () => ipcRenderer.removeListener(customCapabilityIpcEvents.changed, handler)
  },
  onViewChanged: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown) => {
      const parsed = capabilityEvents.viewChanged.safeParse(value)
      if (parsed.success) callback(parsed.data)
    }
    ipcRenderer.on(customCapabilityIpcEvents.viewChanged, handler)
    return () => ipcRenderer.removeListener(customCapabilityIpcEvents.viewChanged, handler)
  },
  onOpenFile: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown) => {
      const parsed = capabilityEvents.openFile.safeParse(value)
      if (parsed.success) callback(parsed.data)
    }
    ipcRenderer.on(customCapabilityIpcEvents.openFile, handler)
    return () => ipcRenderer.removeListener(customCapabilityIpcEvents.openFile, handler)
  },
  onAgentRequest: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown) => {
      const parsed = capabilityEvents.agentRequest.safeParse(value)
      if (parsed.success) callback(parsed.data)
    }
    ipcRenderer.on(customCapabilityIpcEvents.agentRequest, handler)
    return () => ipcRenderer.removeListener(customCapabilityIpcEvents.agentRequest, handler)
  },
  onDesignFinished: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown) => {
      const parsed = capabilityEvents.designFinished.safeParse(value)
      if (parsed.success) callback(parsed.data)
    }
    ipcRenderer.on(customCapabilityIpcEvents.designFinished, handler)
    return () => ipcRenderer.removeListener(customCapabilityIpcEvents.designFinished, handler)
  },
}
