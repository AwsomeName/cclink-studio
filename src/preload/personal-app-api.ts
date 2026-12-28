import { ipcRenderer } from 'electron'
import { personalAppEvents, personalAppIpc, type PersonalAppApi } from '../shared/ipc/personal-app'
import { invokeIpcContract } from './ipc-contract-client'

export const personalAppApi: PersonalAppApi = {
  onMemoryChanged: (listener) => {
    const refresh = () => listener()
    ipcRenderer.on(personalAppEvents.memoryChanged, refresh)
    return () => ipcRenderer.removeListener(personalAppEvents.memoryChanged, refresh)
  },
  memory: (input) => invokeIpcContract(personalAppIpc.memory, input),
  frontend: (input) => invokeIpcContract(personalAppIpc.frontend, input),
  workspace: (input) => invokeIpcContract(personalAppIpc.workspace, input),
  control: (input) => invokeIpcContract(personalAppIpc.control, input),
}
