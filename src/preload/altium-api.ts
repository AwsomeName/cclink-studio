import { altiumIpc, type AltiumApiContract } from '../shared/ipc/altium'
import { invokeIpcContract } from './ipc-contract-client'

export const altiumApi: AltiumApiContract = {
  indexParts: (input) => invokeIpcContract(altiumIpc.indexParts, input),
}
