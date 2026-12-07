import { voiceInputIpc, type VoiceInputApi } from '../shared/voice-input'
import { invokeIpcContract } from './ipc-contract-client'

export const voiceInputApi: VoiceInputApi = {
  status: () => invokeIpcContract(voiceInputIpc.status),
  install: () => invokeIpcContract(voiceInputIpc.install),
  start: () => invokeIpcContract(voiceInputIpc.start),
  push: (sessionId, seq, pcm) => invokeIpcContract(voiceInputIpc.push, sessionId, seq, pcm),
  finish: (sessionId) => invokeIpcContract(voiceInputIpc.finish, sessionId),
  cancel: (sessionId) => invokeIpcContract(voiceInputIpc.cancel, sessionId),
  openMicrophoneSettings: () => invokeIpcContract(voiceInputIpc.openMicrophoneSettings),
}
