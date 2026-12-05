import { computeSlotsIpc, type ComputeSlotsApiContract } from '../shared/ipc/compute-slots'
import { invokeIpcContract } from './ipc-contract-client'

export const computeSlotsApi: ComputeSlotsApiContract = {
  getBoard: () => invokeIpcContract(computeSlotsIpc.getBoard),
  refresh: (input) => invokeIpcContract(computeSlotsIpc.refresh, input),
  cancel: (input) => invokeIpcContract(computeSlotsIpc.cancel, input),
  addCodexHost: (input) => invokeIpcContract(computeSlotsIpc.addCodexHost, input),
  renameNode: (input) => invokeIpcContract(computeSlotsIpc.renameNode, input),
  updateNodeToken: (input) => invokeIpcContract(computeSlotsIpc.updateNodeToken, input),
  removeNode: (input) => invokeIpcContract(computeSlotsIpc.removeNode, input),
}
