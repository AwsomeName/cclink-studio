import { ipcRenderer } from 'electron'
import { modalIpc, modalIpcEvents, type ModalApi } from '../shared/ipc/modal-compute'
import { invokeIpcContract } from './ipc-contract-client'

export const modalApi: ModalApi = {
  request: (input) => invokeIpcContract(modalIpc.request, input),
  onChanged(callback) {
    const notify = () => callback()
    ipcRenderer.on(modalIpcEvents.changed, notify)
    return () => ipcRenderer.removeListener(modalIpcEvents.changed, notify)
  },
}
