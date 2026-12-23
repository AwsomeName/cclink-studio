import { ipcRenderer } from 'electron'
import {
  computeSlotsIpc,
  computeSlotsIpcEvents,
  parseComputeSlotsChangedEvent,
  type ComputeSlotsApiContract,
} from '../shared/ipc/compute-slots'
import { invokeIpcContract } from './ipc-contract-client'

export const computeSlotsApi: ComputeSlotsApiContract = {
  editRoutes: (input) => invokeIpcContract(computeSlotsIpc.editRoutes, input),
  getBoard: () => invokeIpcContract(computeSlotsIpc.getBoard),
  refresh: (input) => invokeIpcContract(computeSlotsIpc.refresh, input),
  cancel: (input) => invokeIpcContract(computeSlotsIpc.cancel, input),
  previewCodexHostInput: (input) => invokeIpcContract(computeSlotsIpc.previewCodexHostInput, input),
  verifyCodexHostInput: (input) => invokeIpcContract(computeSlotsIpc.verifyCodexHostInput, input),
  clearCodexHostDraft: (input) => invokeIpcContract(computeSlotsIpc.clearCodexHostDraft, input),
  addCodexHost: (input) => invokeIpcContract(computeSlotsIpc.addCodexHost, input),
  renameNode: (input) => invokeIpcContract(computeSlotsIpc.renameNode, input),
  updateCodexHostConnection: (input) =>
    invokeIpcContract(computeSlotsIpc.updateCodexHostConnection, input),
  removeNode: (input) => invokeIpcContract(computeSlotsIpc.removeNode, input),
  loginStartup: (input) => invokeIpcContract(computeSlotsIpc.loginStartup, input),
  localAccess: (input) => invokeIpcContract(computeSlotsIpc.localAccess, input),
  localDesktop: (action) => invokeIpcContract(computeSlotsIpc.localDesktop, action),
  discoverLocalCodexHost: () => invokeIpcContract(computeSlotsIpc.discoverLocalCodexHost),
  importLocalCodexHost: (input) => invokeIpcContract(computeSlotsIpc.importLocalCodexHost, input),
  onChanged: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const revision = parseComputeSlotsChangedEvent(value)
      if (revision !== null) callback(revision)
    }
    ipcRenderer.on(computeSlotsIpcEvents.changed, handler)
    return () => ipcRenderer.removeListener(computeSlotsIpcEvents.changed, handler)
  },
}
