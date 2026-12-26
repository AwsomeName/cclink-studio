import {
  parseWorkTaskChangedEvent,
  workTaskIpc,
  workTaskIpcEvents,
  type WorkTaskApiContract,
} from '../shared/ipc/work-task'
import { ipcRenderer } from 'electron'
import { invokeIpcContract } from './ipc-contract-client'

export const workTaskApi: WorkTaskApiContract = {
  migrateProjectAffair: (input) => invokeIpcContract(workTaskIpc.migrateProjectAffair, input),
  listProjectAffairs: () => invokeIpcContract(workTaskIpc.listProjectAffairs),
  readProjectAffair: (input) => invokeIpcContract(workTaskIpc.readProjectAffair, input),
  createProjectAffair: (input) => invokeIpcContract(workTaskIpc.createProjectAffair, input),
  advanceProjectAffair: (input) => invokeIpcContract(workTaskIpc.advanceProjectAffair, input),
  saveProjectPlan: (input) => invokeIpcContract(workTaskIpc.saveProjectPlan, input),
  review: (input) => invokeIpcContract(workTaskIpc.review, input),
  reviewChat: (input) => invokeIpcContract(workTaskIpc.reviewChat, input),
  list: () => invokeIpcContract(workTaskIpc.list),
  read: (input) => invokeIpcContract(workTaskIpc.read, input),
  create: (input) => invokeIpcContract(workTaskIpc.create, input),
  updateGoal: (input) => invokeIpcContract(workTaskIpc.updateGoal, input),
  updateProperties: (input) => invokeIpcContract(workTaskIpc.updateProperties, input),
  transition: (input) => invokeIpcContract(workTaskIpc.transition, input),
  complete: (input) => invokeIpcContract(workTaskIpc.complete, input),
  getAffair: (input) => invokeIpcContract(workTaskIpc.getAffair, input),
  bindAffair: (input) => invokeIpcContract(workTaskIpc.bindAffair, input),
  designStep: (input) => invokeIpcContract(workTaskIpc.designStep, input),
  partBaseline: (input) => invokeIpcContract(workTaskIpc.partBaseline, input),
  getSession: (input) => invokeIpcContract(workTaskIpc.getSession, input),
  bindSession: (input) => invokeIpcContract(workTaskIpc.bindSession, input),
  listLongterm: () => invokeIpcContract(workTaskIpc.listLongterm),
  readLongterm: (input) => invokeIpcContract(workTaskIpc.readLongterm, input),
  createLongterm: (input) => invokeIpcContract(workTaskIpc.createLongterm, input),
  updateLongterm: (input) => invokeIpcContract(workTaskIpc.updateLongterm, input),
  onChanged: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const root = parseWorkTaskChangedEvent(value)
      if (root) callback(root)
    }
    ipcRenderer.on(workTaskIpcEvents.changed, handler)
    return () => ipcRenderer.removeListener(workTaskIpcEvents.changed, handler)
  },
}
