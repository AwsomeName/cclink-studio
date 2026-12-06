import { ipcRenderer } from 'electron'
import {
  computeSlotsIpc,
  computeSlotsIpcEvents,
  parseComputeSlotsChangedEvent,
  type ComputeSlotsApiContract,
} from '../shared/ipc/compute-slots'
import { invokeIpcContract } from './ipc-contract-client'

export const computeSlotsApi: ComputeSlotsApiContract = {
  getBoard: () => invokeIpcContract(computeSlotsIpc.getBoard),
  refresh: (input) => invokeIpcContract(computeSlotsIpc.refresh, input),
  cancel: (input) => invokeIpcContract(computeSlotsIpc.cancel, input),
  addCodexHost: (input) => invokeIpcContract(computeSlotsIpc.addCodexHost, input),
  renameNode: (input) => invokeIpcContract(computeSlotsIpc.renameNode, input),
  updateNodeToken: (input) => invokeIpcContract(computeSlotsIpc.updateNodeToken, input),
  removeNode: (input) => invokeIpcContract(computeSlotsIpc.removeNode, input),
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
