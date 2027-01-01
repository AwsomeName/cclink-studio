import { ipcRenderer } from 'electron'
import {
  cloudStorageIpc,
  cloudStorageIpcEvents,
  type CloudStorageApi,
} from '../shared/ipc/cloud-storage'
import { invokeIpcContract } from './ipc-contract-client'
export const cloudStorageApi: CloudStorageApi = {
  connection: (input) => invokeIpcContract(cloudStorageIpc.connection, input),
  command: (input) => invokeIpcContract(cloudStorageIpc.command, input),
  query: (input) => invokeIpcContract(cloudStorageIpc.query, input),
  onChanged(callback) {
    const notify = () => callback()
    ipcRenderer.on(cloudStorageIpcEvents.changed, notify)
    return () => ipcRenderer.removeListener(cloudStorageIpcEvents.changed, notify)
  },
}
