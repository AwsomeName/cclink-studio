import { ipcRenderer } from 'electron'
import {
  botSupervisorIpc,
  botSupervisorChangedSchema,
  botSupervisorIpcEvents,
  type BotSupervisorApiContract,
} from '../shared/ipc/bot-supervisor'
import { invokeIpcContract } from './ipc-contract-client'
export const botSupervisorApi: BotSupervisorApiContract = {
  snapshot: (input) => invokeIpcContract(botSupervisorIpc.snapshot, input),
  setEnabled: (input) => invokeIpcContract(botSupervisorIpc.setEnabled, input),
  setSlots: (input) => invokeIpcContract(botSupervisorIpc.setSlots, input),
  exclude: (input) => invokeIpcContract(botSupervisorIpc.exclude, input),
  create: (input) => invokeIpcContract(botSupervisorIpc.create, input),
  confirmTask: (input) => invokeIpcContract(botSupervisorIpc.confirmTask, input),
  save: (input) => invokeIpcContract(botSupervisorIpc.save, input),
  command: (input) => invokeIpcContract(botSupervisorIpc.command, input),
  diff: (input) => invokeIpcContract(botSupervisorIpc.diff, input),
  merge: (input) => invokeIpcContract(botSupervisorIpc.merge, input),
  onChanged: (callback) => {
    const listener = (_: Electron.IpcRendererEvent, payload: unknown) => {
      const result = botSupervisorChangedSchema.safeParse(payload)
      if (result.success) callback(result.data)
    }
    ipcRenderer.on(botSupervisorIpcEvents.changed, listener)
    return () => {
      ipcRenderer.removeListener(botSupervisorIpcEvents.changed, listener)
    }
  },
}
