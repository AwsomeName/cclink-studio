import { ipcRenderer } from 'electron'
import { kaggleIpc, kaggleIpcEvents, type KaggleApi } from '../shared/ipc/kaggle-compute'
import { invokeIpcContract } from './ipc-contract-client'

export const kaggleApi: KaggleApi = {
  request: (input) => invokeIpcContract(kaggleIpc.request, input),
  onChanged(callback) {
    const notify = () => callback()
    ipcRenderer.on(kaggleIpcEvents.changed, notify)
    return () => ipcRenderer.removeListener(kaggleIpcEvents.changed, notify)
  },
}
