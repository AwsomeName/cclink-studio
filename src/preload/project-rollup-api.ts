import { ipcRenderer } from 'electron'
import {
  projectRollupIpc,
  projectRollupIpcEvents,
  type ProjectRollupApiContract,
} from '../shared/ipc/project-rollup'
import { invokeIpcContract } from './ipc-contract-client'
export const projectRollupApi: ProjectRollupApiContract = {
  onRollupChanged: (callback) => {
    const listener = (_event: unknown, input: unknown) => {
      if (!input || typeof input !== 'object') return
      const { source, revision } = input as Record<string, unknown>
      if (
        typeof source === 'string' &&
        source.length <= 4096 &&
        typeof revision === 'number' &&
        Number.isSafeInteger(revision)
      )
        callback({ source, revision })
    }
    ipcRenderer.on(projectRollupIpcEvents.changed, listener)
    return () => {
      ipcRenderer.removeListener(projectRollupIpcEvents.changed, listener)
    }
  },
  getView: (input) => invokeIpcContract(projectRollupIpc.getView, input),
  run: (input) => invokeIpcContract(projectRollupIpc.run, input),
  cancel: (input) => invokeIpcContract(projectRollupIpc.cancel, input),
  apply: (input) => invokeIpcContract(projectRollupIpc.apply, input),
  discard: (input) => invokeIpcContract(projectRollupIpc.discard, input),
  undo: (input) => invokeIpcContract(projectRollupIpc.undo, input),
  adoptPlan: (input) => invokeIpcContract(projectRollupIpc.adoptPlan, input),
  place: (input) => invokeIpcContract(projectRollupIpc.place, input),
  retryArchive: (input) => invokeIpcContract(projectRollupIpc.retryArchive, input),
  saveSettings: (input) => invokeIpcContract(projectRollupIpc.saveSettings, input),
}
