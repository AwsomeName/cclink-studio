import { localCaptureIpc, type LocalCaptureApi } from '../shared/ipc/local-capture'
import { invokeIpcContract } from './ipc-contract-client'
export const localCaptureApi: LocalCaptureApi = {
  access: () => invokeIpcContract(localCaptureIpc.access),
  openSettings: () => invokeIpcContract(localCaptureIpc.openSettings),
  listSources: () => invokeIpcContract(localCaptureIpc.listSources),
  prepare: (id) => invokeIpcContract(localCaptureIpc.prepare, id),
  cancel: (id) => invokeIpcContract(localCaptureIpc.cancel, id),
  sourceVisible: (id) => invokeIpcContract(localCaptureIpc.sourceVisible, id),
  focusWindow: (id) => invokeIpcContract(localCaptureIpc.focusWindow, id),
}
