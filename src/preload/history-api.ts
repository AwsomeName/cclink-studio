import { parseTaskChangedEvent } from '../shared/ipc/task-common'
import { historyIpc, historyIpcEvents, type HistoryApiContract } from '../shared/ipc/history'
import { ipcRenderer } from 'electron'
import { invokeIpcContract } from './ipc-contract-client'

export const historyFilesApi: HistoryApiContract = {
  list: () => invokeIpcContract(historyIpc.list),
  read: (input) => invokeIpcContract(historyIpc.read, input),
  getAffair: (input) => invokeIpcContract(historyIpc.getAffair, input),
  getSession: (input) => invokeIpcContract(historyIpc.getSession, input),
  onChanged: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const root = parseTaskChangedEvent(value)
      if (root) callback(root)
    }
    ipcRenderer.on(historyIpcEvents.changed, handler)
    return () => ipcRenderer.removeListener(historyIpcEvents.changed, handler)
  },
}
