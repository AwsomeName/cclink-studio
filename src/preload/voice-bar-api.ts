import { ipcRenderer } from 'electron'
import {
  voiceBarIpc,
  voiceBarIpcEvents,
  type VoiceBarApi,
  type VoiceBarHostApi,
} from '../shared/voice-bar'
import { invokeIpcContract } from './ipc-contract-client'

export const voiceBarApi: VoiceBarApi = {
  getSnapshot: () => invokeIpcContract(voiceBarIpc.getSnapshot),
  command: (cmd) => invokeIpcContract(voiceBarIpc.command, cmd),
  onChanged(callback) {
    const notify = () => callback()
    ipcRenderer.on(voiceBarIpcEvents.changed, notify)
    return () => ipcRenderer.removeListener(voiceBarIpcEvents.changed, notify)
  },
}
export const voiceBarHostApi: VoiceBarHostApi = {
  ...voiceBarApi,
  layout: (report) => invokeIpcContract(voiceBarIpc.layout, report),
}
