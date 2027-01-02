import { ipcRenderer } from 'electron'
import { hostsIpc, hostsIpcEvents, type HostsApi } from '../shared/ipc/hosts'
import { invokeIpcContract } from './ipc-contract-client'

export const hostsApi: HostsApi = {
  transfer: (request) => invokeIpcContract(hostsIpc.transfer, request),
  revokeUsage: (grantId) => invokeIpcContract(hostsIpc.revokeUsage, grantId),
  onUsageChanged: (callback) => {
    const notify = () => callback()
    ipcRenderer.on(hostsIpcEvents.usageChanged, notify)
    return () => {
      ipcRenderer.removeListener(hostsIpcEvents.usageChanged, notify)
    }
  },
  list: () => invokeIpcContract(hostsIpc.list),
  create: (input) => invokeIpcContract(hostsIpc.create, input),
  update: (input) => invokeIpcContract(hostsIpc.update, input),
  remove: (id) => invokeIpcContract(hostsIpc.remove, id),
  setFlag: (input) => invokeIpcContract(hostsIpc.setFlag, input),
  setCodexHostFlag: (input) => invokeIpcContract(hostsIpc.setCodexHostFlag, input),
  probe: (input) => invokeIpcContract(hostsIpc.probe, input),
  setupPasswordless: (input) => invokeIpcContract(hostsIpc.setupPasswordless, input),
  scanSshConfig: () => invokeIpcContract(hostsIpc.scanSshConfig),
  importSshConfig: (aliases) => invokeIpcContract(hostsIpc.importSshConfig, aliases),
  focus: (input) => invokeIpcContract(hostsIpc.focus, input),
}
