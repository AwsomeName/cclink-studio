import { parseTaskChangedEvent } from '../shared/ipc/task-common'
import {
  projectAffairIpc,
  projectAffairIpcEvents,
  type ProjectAffairApiContract,
} from '../shared/ipc/project-affair'
import { ipcRenderer } from 'electron'
import { invokeIpcContract } from './ipc-contract-client'

export const projectAffairApi: ProjectAffairApiContract = {
  listProjectAffairs: (...args) => invokeIpcContract(projectAffairIpc.listProjectAffairs, ...args),
  readProjectAffair: (input) => invokeIpcContract(projectAffairIpc.readProjectAffair, input),
  createProjectAffair: (input) => invokeIpcContract(projectAffairIpc.createProjectAffair, input),
  advanceProjectAffair: (input) => invokeIpcContract(projectAffairIpc.advanceProjectAffair, input),
  saveProjectPlan: (input) => invokeIpcContract(projectAffairIpc.saveProjectPlan, input),
  getSession: (input) => invokeIpcContract(projectAffairIpc.getSession, input),
  bindSession: (input) => invokeIpcContract(projectAffairIpc.bindSession, input),
  onChanged: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const root = parseTaskChangedEvent(value)
      if (root) callback(root)
    }
    ipcRenderer.on(projectAffairIpcEvents.changed, handler)
    return () => ipcRenderer.removeListener(projectAffairIpcEvents.changed, handler)
  },
}
