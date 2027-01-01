import { ipcRenderer } from 'electron'
import { colabIpc, colabIpcEvents, type ColabApi } from '../shared/ipc/colab-compute'
import { invokeIpcContract } from './ipc-contract-client'

export const colabApi: ColabApi = {
  request: (input) => invokeIpcContract(colabIpc.request, input),
  onChanged(callback) {
    const notify = () => callback()
    ipcRenderer.on(colabIpcEvents.changed, notify)
    return () => ipcRenderer.removeListener(colabIpcEvents.changed, notify)
  },
}
