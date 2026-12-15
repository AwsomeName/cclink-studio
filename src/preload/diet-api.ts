import { dietIpc, type DietApiContract } from '../shared/ipc/diet'
import { invokeIpcContract } from './ipc-contract-client'

export const dietApi: DietApiContract = {
  getToday: (input) => invokeIpcContract(dietIpc.getToday, input),
  recommend: (input) => invokeIpcContract(dietIpc.recommend, input),
  extractDiaries: (input) => invokeIpcContract(dietIpc.extractDiaries, input),
  listPurchases: (input) => invokeIpcContract(dietIpc.listPurchases, input),
  addPurchase: (input) => invokeIpcContract(dietIpc.addPurchase, input),
  updatePurchase: (input) => invokeIpcContract(dietIpc.updatePurchase, input),
  deletePurchase: (input) => invokeIpcContract(dietIpc.deletePurchase, input),
  ensurePurchaseFile: (input) => invokeIpcContract(dietIpc.ensurePurchaseFile, input),
}
