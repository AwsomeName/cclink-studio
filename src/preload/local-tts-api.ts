import { ipcRenderer } from 'electron'
import { localTtsIpc, localTtsIpcEvents, type LocalTtsApi } from '../shared/local-tts'
import { invokeIpcContract } from './ipc-contract-client'

export const localTtsApi: LocalTtsApi = {
  onChanged: (callback) => {
    const notify = () => callback()
    ipcRenderer.on(localTtsIpcEvents.changed, notify)
    return () => ipcRenderer.removeListener(localTtsIpcEvents.changed, notify)
  },
  getSnapshot: () => invokeIpcContract(localTtsIpc.getSnapshot),
  start: (input) => invokeIpcContract(localTtsIpc.start, input),
  control: (input) => invokeIpcContract(localTtsIpc.control, input),
  audio: (key) => invokeIpcContract(localTtsIpc.audio, key),
  report: (input) => invokeIpcContract(localTtsIpc.report, input),
  install: () => invokeIpcContract(localTtsIpc.install),
}
