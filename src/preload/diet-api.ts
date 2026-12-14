import { dietIpc, type DietApiContract } from '../shared/ipc/diet'
import { invokeIpcContract } from './ipc-contract-client'

export const dietApi: DietApiContract = {
  getToday: (input) => invokeIpcContract(dietIpc.getToday, input),
  recommend: (input) => invokeIpcContract(dietIpc.recommend, input),
}
